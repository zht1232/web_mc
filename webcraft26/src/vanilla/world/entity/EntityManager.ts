// Source: net.minecraft.world.level.NaturalSpawner
//         net.minecraft.server.level.ServerLevel / ServerChunkCache (spawn pass)
//         net.minecraft.server.level.ChunkMap#collectSpawningChunks (spawn radius)
//         net.minecraft.world.level.LocalMobCapCalculator (per-player mob cap)
//         net.minecraft.world.level.NaturalSpawner#spawnMobsForChunkGeneration
//
// Owns all entities in a ClientLevel:
//  - chunk load/unload (entities in unloaded chunks are removed),
//  - a deterministic 20 Hz tick (call tick() once per game tick),
//  - distance despawning / culling,
//  - natural spawning: per-chunk passes that sample a random position in the
//    column (vanilla getRandomPosWithin), pack spawning (3 groups, up to 4
//    spawns each), the per-category global + per-player caps,
//  - the one-off creature spawn that vanilla runs for every newly generated
//    chunk (NaturalSpawner.spawnMobsForChunkGeneration),
//  - explosion / player-damage hooks for the main game.
//
// All randomness comes from XoroshiroRandomSource (never Math.random), so the
// same seed produces byte-identical tick results.

import { chunkKey } from '../../core/Geometry.js';
import { XoroshiroRandomSource } from '../../core/Random.js';
import type { ClientLevel } from '../level/ClientLevel.js';
import type { Player } from './player/Player.js';
import { Entity, type MobWorld, type Targetable } from './Entity.js';
import { Mob } from './Mob.js';
import { ENTITY_TYPES, type EntityType } from './EntityType.js';
import { createEntity } from './EntityFactory.js';
import { PlayerTarget } from './PlayerTarget.js';
import { MobCategory } from './MobCategory.js';
import { checkSpawnRules, isSpawnPositionOk } from './SpawnPlacements.js';
import type { ItemRegistry } from '../item/Item.js';
import { ItemEntity } from './item/ItemEntity.js';
import { ExperienceOrb } from './ExperienceOrb.js';

export interface SpawnerEntry {
  type: string;       // "minecraft:zombie"
  minCount: number;
  maxCount: number;
  weight: number;
}
export interface BiomeSpawners {
  id: number;
  name: string;
  creatureSpawnProbability: number;
  spawners: Record<string, SpawnerEntry[]>;
}
export interface SpawnConfig { biomes: Record<string, BiomeSpawners>; }

export interface EntityManagerOptions {
  /** chunk radius around the player that stays active (vanilla spawn distance is 8 chunks) */
  spawnRadius?: number;
  despawnDistance?: number;
  /** ticks between natural spawn passes (vanilla runs every tick) */
  spawnInterval?: number;
  /** chunk spawn-attempt budget per pass (vanilla attempts every spawning chunk) */
  chunksPerTick?: number;
  /** Item registry handed to villagers for trade offers. */
  registry?: ItemRegistry;
}

/** Vanilla NaturalSpawner.SPAWN_DISTANCE_CHUNK. */
const SPAWN_DISTANCE_CHUNK = 8;
/** Vanilla NaturalSpawner.SPAWN_DISTANCE (24 blocks, squared 576). */
const PLAYER_MIN_SPAWN_DISTANCE_SQR = 24 * 24;
/** Vanilla MobCategory capacity is defined for this many spawnable chunks. */
const MOB_CAP_CHUNKS = 289; // (2 * SPAWN_DISTANCE_CHUNK + 1) ^ 2
/** Vanilla Mob.getMaxSpawnClusterSize. */
const MAX_SPAWN_CLUSTER_SIZE = 4;

/**
 * Browser-port entity budget. Vanilla lets persistent animals live forever and saves
 * unloaded chunks, so exploring a mushroom island only grows the *saved* population.
 * This port keeps every live entity in one array and iterates it every tick, so an
 * unbounded population turns into an unbounded tick cost. Above the budget, cull the
 * farthest throwaway entities in small batches per tick.
 */
const ENTITY_BUDGET = 1600;
const ENTITY_CULL_TARGET = 1000;
/** No throwaway mob may be added above this; the cull then reduces to the budget. */
const ENTITY_ADD_LIMIT = 2200;
const ITEM_CULL_DISTANCE_SQR = 64 * 64;
/** Never budget-cull animals this close to the player (pets/farms pocket). */
const MIN_KEEP_DISTANCE_SQR = 24 * 24;
const MAX_CULLS_PER_TICK = 512;
/** Named/tamed/utility mobs are never culled by the budget. */
const ENTITY_CULL_KEEP = new Set([
  'villager', 'wandering_trader', 'trader_llama', 'iron_golem', 'snow_golem',
  'cat', 'wolf', 'parrot', 'allay', 'armor_stand', 'item_frame', 'glow_item_frame',
  'painting', 'leash_knot',
]);
/** Vanilla spawns persistent categories (CREATURE, water...) only on this interval. */
const PERSISTENT_SPAWN_INTERVAL = 400;

/** Counters for the acceptance tests / debug overlay. */
export interface SpawnStats {
  passes: number;
  chunkAttempts: number;
  spawned: number;
  /** spawner entries whose entity type has no factory (vanilla log "can't spawn") */
  noType: number;
  /** weighted spawner entries skipped because the type has no factory in the port */
  skippedEntries: number;
  /** placements / light / biome rules rejected the candidate position */
  rulesFail: number;
  chunkGenSpawns: number;
}

export class EntityManager implements MobWorld {
  readonly level: ClientLevel;
  readonly random: XoroshiroRandomSource;
  readonly entities: Entity[] = [];
  readonly playerTarget: PlayerTarget | null;

  private readonly spawnQueue: Entity[] = [];
  private readonly activeChunks = new Set<number>();
  private readonly knownChunks = new Set<number>();
  private readonly biomeById = new Map<number, BiomeSpawners>();
  private readonly biomeNameById = new Map<number, string>();
  private spawnConfigLoaded = false;
  private readonly seedBig: bigint;
  readonly registry: ItemRegistry | null;
  private nextId = 1;
  private tickCounter = 0;
  private readonly despawnDistance: number;
  /**
   * Vanilla ticks entities only inside the simulation distance; this client loads
   * render-distance chunks (25x25 by default), and ticking every persistent animal
   * in that whole area was the dominant cost of the 8000-entity perf reports.
   * Entities beyond this radius stay alive (and keep their chunk record) but are
   * frozen until the player comes back. The renderer already culls at 96 blocks.
   */
  simulationDistance = 128;
  /**
   * Vanilla Options.simulationDistance (in chunks): only chunks within this Chebyshev
   * radius of the player's chunk tick entities and run the natural-spawn pass.
   * Chunk loading / rendering is unaffected. Wired from Game.options.simDistance.
   */
  simDistance = 10;
  private readonly spawnInterval: number;
  private readonly chunksPerTick: number;

  /** Set by Game: forwards explosion damage/block destruction to the world. */
  explosionHandler?: (x: number, y: number, z: number, power: number,
    interaction?: 'mob' | 'tnt', owner?: Targetable | null) => void;
  /** Set by Game: local player game mode, used by targeting conditions. */
  playerGameModeProvider?: () => string;
  /** Set by Game: non-empty main-hand + offhand item names, used by TemptGoal. */
  playerHeldItemsProvider?: () => readonly string[];
  /** Set by Game: drop loot / XP when a living entity dies. */
  mobDeathHandler?: (e: Entity) => void;
  /** Called before an entity is culled because its chunk left the active set. */
  persistentCullHandler?: (e: Entity) => void;
  /** Set by Game: spawn heart particles while an animal is in love. */
  animalLoveHandler?: (e: Entity) => void;
  /** Set by Game: award Stats.ANIMALS_BRED when two animals breed. */
  animalBredHandler?: (e: Entity) => void;
  /** Set by Game: spawn an egg item when a chicken lays one. */
  chickenEggHandler?: (e: Entity) => void;
  /** Set by Game: play the crop break / plant sound for a farmer villager. */
  villagerFarmHandler?: (action: 'break' | 'plant', x: number, y: number, z: number) => void;
  /** Set by Game: apply the splash potion's area effects. */
  potionSplashHandler?: (x: number, y: number, z: number, potionId: string, age: number, lingering: boolean) => void;
  /** Set by Game: detector rail occupancy changes. */
  minecartDetectorHandler?: (x: number, y: number, z: number, occupied: boolean) => void;

  readonly spawnStats: SpawnStats = {
    passes: 0, chunkAttempts: 0, spawned: 0, noType: 0, skippedEntries: 0, rulesFail: 0, chunkGenSpawns: 0,
  };

  // ---- scratch state used by the spawn pass (no per-attempt allocation) ----
  private readonly countByCategory = new Map<MobCategory, number>();
  private readonly localCountByCategory = new Map<MobCategory, number>();

  constructor(level: ClientLevel, player: Player | null, seed: number | bigint = 0, options: EntityManagerOptions = {}) {
    this.level = level;
    this.seedBig = BigInt(seed);
    this.random = new XoroshiroRandomSource(this.seedBig);
    this.playerTarget = new PlayerTarget(level, player);
    this.despawnDistance = options.despawnDistance ?? 128;
    this.spawnInterval = options.spawnInterval ?? 1;
    this.chunksPerTick = options.chunksPerTick ?? 8;
    this.registry = options.registry ?? null;
  }

  // ---- MobWorld -----------------------------------------------------------

  /**
   * Source: MobSensing.hasLineOfSight (ClipContext.Block.COLLIDER, Fluid.NONE).
   * The segment is sampled every 0.25 blocks, which cannot skip a collision shape
   * (the thinnest block collider is a 1/16 slab edge, but pane/fence colliders are
   * >= 0.25 and neighbours are checked on every step).
   */
  hasLineOfSight(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return true;
    const steps = Math.ceil(len / 0.25);
    const level = this.level;
    let px = Math.floor(ax), py = Math.floor(ay), pz = Math.floor(az);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = Math.floor(ax + dx * t);
      const y = Math.floor(ay + dy * t);
      const z = Math.floor(az + dz * t);
      if (x === px && y === py && z === pz) continue;
      px = x; py = y; pz = z;
      const state = level.getBlockState(x, y, z);
      if (state !== 0 && level.mc.collision(state).length > 0) return false;
    }
    return true;
  }

  getPlayer(): Targetable | null { return this.playerTarget; }
  getPlayerGameMode(): string { return this.playerGameModeProvider?.() ?? 'survival'; }
  getPlayerHeldItems(): readonly string[] { return this.playerHeldItemsProvider?.() ?? []; }
  onMobDeath(e: Entity): void { this.mobDeathHandler?.(e); }
  onAnimalLove(e: Entity): void { this.animalLoveHandler?.(e); }
  onAnimalBred(e: Entity): void { this.animalBredHandler?.(e); }
  onChickenLayEgg(e: Entity): void { this.chickenEggHandler?.(e); }
  onVillagerFarm(action: 'break' | 'plant', x: number, y: number, z: number): void {
    this.villagerFarmHandler?.(action, x, y, z);
  }
  onPotionSplash(x: number, y: number, z: number, potionId: string, age: number, lingering: boolean): void {
    this.potionSplashHandler?.(x, y, z, potionId, age, lingering);
  }
  onMinecartDetector(x: number, y: number, z: number, occupied: boolean): void {
    this.minecartDetectorHandler?.(x, y, z, occupied);
  }
  getEntities(): readonly Entity[] { return this.entities; }
  getGameTime(): number { return this.tickCounter; }
  isDay(): boolean { return this.level.isDay(); }
  getBrightness(x: number, y: number, z: number): number {
    return Math.min(1, this.level.getBrightness(x, y, z) / 15);
  }
  getSkyDarken(): number { return this.level.getSkyDarken(); }
  getBiomeName(x: number, y: number, z: number): string {
    return this.biomeNameById.get(this.level.getBiome(x, y, z)) ?? '';
  }
  getRegistry(): ItemRegistry | null { return this.registry; }

  spawnEntity(e: Entity): void { this.spawnQueue.push(e); }
  removeEntity(e: Entity): void { e.remove(); }

  /** Source: Explosion. Game installs this to damage the player + break blocks. */
  explode(x: number, y: number, z: number, power: number, interaction: 'mob' | 'tnt' = 'mob',
    owner: Targetable | null = null): void {
    if (this.explosionHandler) {
      this.explosionHandler(x, y, z, power, interaction, owner);
      return;
    }
    const r2 = power * power;
    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      if (e.isRemoved() || !e.isAlive()) continue;
      if (e.distanceToSqr(x, y, z) < r2) e.hurt(power, null);
    }
  }

  // ---- entity add / query -------------------------------------------------

  addEntity(e: Entity): void {
    // Absolute safety valve: no code path (chunk save restore, structure records, spawners)
    // may push the live throwaway-mob count past the hard limit. The adaptive cull above then
    // walks it back down to the budget. Pets/villagers/named entities are never refused.
    if (this.entities.length >= ENTITY_ADD_LIMIT && e instanceof Mob && !e.tamed) {
      const name = e.getTypeName().replace(/^minecraft:/, '');
      if (!ENTITY_CULL_KEEP.has(name)) {
        const cat = e.getCategory();
        if (cat === MobCategory.CREATURE || cat === MobCategory.AMBIENT
          || cat === MobCategory.WATER_CREATURE || cat === MobCategory.WATER_AMBIENT
          || cat === MobCategory.UNDERGROUND_WATER_CREATURE || cat === MobCategory.AXOLOTLS
          || cat === MobCategory.MONSTER) return;
      }
    }
    e.id = this.nextId++;
    e.world = this;
    e.random = new XoroshiroRandomSource(this.seedBig ^ BigInt(e.id));
    // After the per-entity RNG exists, roll vanilla-style spawn equipment (armor).
    if (e instanceof Mob) e.finalizeSpawn();
    this.entities.push(e);
  }

  /** Convenience spawn by vanilla name (queued + flushed immediately). */
  spawn(name: string, x: number, y: number, z: number): Entity | null {
    const e = createEntity(name, this.level, x, y, z);
    if (!e) return null;
    this.spawnEntity(e);
    this.flushSpawns();
    return e;
  }

  getActiveEntities(): readonly Entity[] { return this.entities; }
  getPlayerTarget(): PlayerTarget | null { return this.playerTarget; }
  /** Re-binds the AI-facing player proxy after a respawn replaced the Player instance. */
  setPlayer(player: Player | null): void {
    this.playerTarget?.setPlayer(player);
  }
  getActiveEntityCount(): number { return this.entities.length; }
  clear(): void {
    this.entities.length = 0;
    this.spawnQueue.length = 0;
    this.activeChunks.clear();
    this.knownChunks.clear();
  }

  // ---- chunks -------------------------------------------------------------

  loadChunk(cx: number, cz: number): void { this.activeChunks.add(chunkKey(cx, cz)); }
  unloadChunk(cx: number, cz: number): void { this.activeChunks.delete(chunkKey(cx, cz)); }

  /**
   * Marks a chunk as already generated/populated without running the chunk-generation
   * creature pass. Used when saved chunks (with their stored entities) are restored.
   */
  markChunkKnown(cx: number, cz: number): void { this.knownChunks.add(chunkKey(cx, cz)); }

  /**
   * Replaces the active chunk set and runs the vanilla chunk-generation creature
   * spawn for chunks seen for the first time (NaturalSpawner.spawnMobsForChunkGeneration).
   */
  syncChunks(chunks: Iterable<readonly [number, number]>): void {
    const p = this.playerTarget;
    const pcx = p ? Math.floor(p.x) >> 4 : 0;
    const pcz = p ? Math.floor(p.z) >> 4 : 0;
    this.activeChunks.clear();
    for (const [cx, cz] of chunks) {
      this.activeChunks.add(chunkKey(cx, cz));
      if (!this.knownChunks.has(chunkKey(cx, cz))) {
        // The chunk-generation creature pass runs only inside the simulation distance;
        // the chunk stays "unknown" so the pass still fires once the player gets close.
        if (Math.max(Math.abs(cx - pcx), Math.abs(cz - pcz)) > this.simDistance) continue;
        this.knownChunks.add(chunkKey(cx, cz));
        if (this.spawnConfigLoaded) this.spawnCreaturesInChunk(cx, cz);
      }
    }
  }

  // ---- spawn config -------------------------------------------------------

  /** Loads /mc/worldgen.json (browser only). Not needed for headless tests. */
  async loadSpawnConfig(base = '/mc'): Promise<void> {
    const res = await fetch(`${base}/worldgen.json`);
    if (!res.ok) return;
    this.setSpawnConfig(await res.json() as SpawnConfig);
  }

  setSpawnConfig(config: SpawnConfig): void {
    this.biomeById.clear();
    this.biomeNameById.clear();
    const biomes = config.biomes ?? {};
    for (const name of Object.keys(biomes)) {
      const b = biomes[name];
      if (b && typeof b.id === 'number') {
        this.biomeById.set(b.id, b);
        this.biomeNameById.set(b.id, name);
      }
    }
    this.spawnConfigLoaded = this.biomeById.size > 0;
  }

  // ---- tick ---------------------------------------------------------------

  /** One deterministic 20 Hz tick. */
  tick(): void {
    this.tickCounter++;
    this.flushSpawns();
    if (this.playerTarget) this.playerTarget.tick();

    const p = this.playerTarget;
    const px = p ? p.x : 0, py = p ? p.y : 0, pz = p ? p.z : 0;
    const despawn2 = this.despawnDistance * this.despawnDistance;
    const sim2 = this.simulationDistance * this.simulationDistance;
    const pcx = p ? Math.floor(p.x) >> 4 : 0;
    const pcz = p ? Math.floor(p.z) >> 4 : 0;
    const cullByChunk = this.activeChunks.size > 0;

    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      if (e.removed) continue;

      if (cullByChunk && !this.activeChunks.has(chunkKey(Math.floor(e.x) >> 4, Math.floor(e.z) >> 4))) {
        this.persistentCullHandler?.(e);
        e.remove(); continue;
      }
      if (p && this.canDespawn(e) && e.distanceToSqr(px, py, pz) > despawn2) {
        this.persistentCullHandler?.(e);
        e.remove(); continue;
      }
      // Outside the simulation distance: no AI/physics/age (vanilla does not tick
      // entities in non-simulated chunks either). Chunk-based radius like vanilla's
      // simulation distance; the legacy block radius stays as an upper bound.
      if (p && (e.distanceToSqr(px, py, pz) > sim2
        || Math.max(Math.abs((Math.floor(e.x) >> 4) - pcx), Math.abs((Math.floor(e.z) >> 4) - pcz)) > this.simDistance)) {
        continue;
      }
      e.tick();
    }

    this.compact();
    this.cullExcess();
    this.flushSpawns(); // arrows / items created during entity ticks
    if (this.tickCounter % this.spawnInterval === 0) this.tryNaturalSpawn();
  }

  private flushSpawns(): void {
    for (let i = 0; i < this.spawnQueue.length; i++) this.addEntity(this.spawnQueue[i]);
    this.spawnQueue.length = 0;
  }

  /** Compacts removed entities in place (no allocation). */
  private compact(): void {
    let w = 0;
    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      if (!e.removed) this.entities[w++] = e;
    }
    this.entities.length = w;
  }

  private canDespawn(e: Entity): boolean {
    // items/xp orbs despawn by age, not by distance; mobs by category rules
    if (e instanceof ItemEntity || e instanceof ExperienceOrb) return false;
    // Minecarts have no despawn rule (they persist until broken).
    if (e.getTypeName().endsWith('minecart')) return false;
    const cat = e.getCategory();
    return !cat.isPersistent() || cat === MobCategory.MONSTER;
  }

  /** Vanilla global MONSTER cap for the currently loaded chunk count. */
  private monsterCap(): number {
    return Math.max(70, Math.floor(
      (MobCategory.MONSTER.getMaxInstancesPerChunk() * Math.max(1, this.activeChunks.size)) / MOB_CAP_CHUNKS,
    ));
  }

  /**
   * Hard live-entity budget (browser port). Persistent animals never despawn in vanilla,
   * so flying across a mushroom island piles up thousands of live mobs; every tick then
   * pays for the array walk and the world save grows without bound. Cull only throwaway
   * entities (far items/orbs and far untamed animals) in small batches so a frame never
   * stalls, and keep villagers/pets/named mobs/utility entities untouched.
   *
   * Hostile mobs are bounded separately by the vanilla global MONSTER cap: distance
   * despawn only removes mobs BEYOND 128 blocks, so a hoard restored from a save inside
   * that radius (pre-cap sessions saved thousands of creepers) would tick forever. The
   * farthest monsters above the cap are removed exactly like vanilla's despawn would.
   */
  private cullExcess(): void {
    const p = this.playerTarget;
    if (!p) return;
    const px = p.x, py = p.y, pz = p.z;
    let monsterCount = 0;
    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      if (e.removed || !(e instanceof Mob)) continue;
      if (e.getCategory() === MobCategory.MONSTER) monsterCount++;
    }
    const monsterSurplus = monsterCount - this.monsterCap();
    const total = this.entities.length;
    if (total <= ENTITY_BUDGET && monsterSurplus <= 0) return;
    const removeBudget = Math.min(MAX_CULLS_PER_TICK,
      Math.max(monsterSurplus, total - ENTITY_CULL_TARGET));
    if (removeBudget <= 0) return;
    // Farthest-first: a runaway population is usually packed around the player (saved chicken
    // farms / repeatedly generated passive mobs), so a fixed radius cannot bound it. Remove
    // the most distant throwaway entities first and never touch the 24-block pocket around
    // the player, where pets/farms live.
    const items: Entity[] = [];
    const mobs: Entity[] = [];
    const dists: number[] = [];
    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      if (e.removed) continue;
      const name = e.getTypeName().replace(/^minecraft:/, '');
      if (ENTITY_CULL_KEEP.has(name)) continue;
      const d2 = e.distanceToSqr(px, py, pz);
      if (e instanceof ItemEntity || e instanceof ExperienceOrb) {
        if (d2 <= ITEM_CULL_DISTANCE_SQR) continue;
        items.push(e); dists.push(d2);
      } else if (e instanceof Mob) {
        if (d2 <= MIN_KEEP_DISTANCE_SQR) continue;
        if (e.tamed) continue;
        const cat = e.getCategory();
        if (cat !== MobCategory.CREATURE && cat !== MobCategory.AMBIENT
          && cat !== MobCategory.WATER_CREATURE && cat !== MobCategory.WATER_AMBIENT
          && cat !== MobCategory.UNDERGROUND_WATER_CREATURE && cat !== MobCategory.AXOLOTLS
          && cat !== MobCategory.MONSTER) continue;
        mobs.push(e); dists.push(d2);
      }
    }
    const all = items.concat(mobs);
    // Index sort by descending distance (keep the nearest).
    const order = Array.from(all.keys()).sort((a, b) => dists[b] - dists[a]);
    const count = Math.min(removeBudget, order.length);
    for (let i = 0; i < count; i++) {
      const e = all[order[i]];
      this.persistentCullHandler?.(e);
      e.remove();
    }
  }

  // ---- natural spawning ---------------------------------------------------

  /**
   * Source: ServerChunkCache#tickChunks -> NaturalSpawner.spawnForChunk.
   * Vanilla walks every spawning chunk each tick; the client keeps a budget
   * (options.chunksPerTick) so the entity tick stays under the frame budget.
   */
  private tryNaturalSpawn(): void {
    if (!this.spawnConfigLoaded || this.activeChunks.size === 0 || !this.playerTarget) return;
    // Only chunks inside the simulation distance run the spawn pass (vanilla
    // ServerChunkCache#tickChunks walks collectSpawningChunks, already sim-limited).
    const pcx = Math.floor(this.playerTarget.x) >> 4;
    const pcz = Math.floor(this.playerTarget.z) >> 4;
    const keys: number[] = [];
    for (const k of this.activeChunks) {
      const cx = Math.floor(k / 65536) - 32768;
      const cz = (k % 65536) - 32768;
      if (Math.max(Math.abs(cx - pcx), Math.abs(cz - pcz)) <= this.simDistance) keys.push(k);
    }
    if (keys.length === 0) return;
    this.spawnStats.passes++;
    const persistent = this.tickCounter % PERSISTENT_SPAWN_INTERVAL === 0;
    const spawnableChunkCount = keys.length;

    // Per-category entity counts: global cap is category cap * chunks / 289,
    // the per-player local cap is the raw category cap (LocalMobCapCalculator).
    this.countByCategory.clear();
    this.localCountByCategory.clear();
    const p = this.playerTarget;
    const localR2 = this.despawnDistance * this.despawnDistance;
    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      if (e.isRemoved()) continue;
      const cat = e.getCategory();
      if (cat === MobCategory.MISC) continue;
      this.countByCategory.set(cat, (this.countByCategory.get(cat) ?? 0) + 1);
      if (e.distanceToSqr(p.x, p.y, p.z) <= localR2) {
        this.localCountByCategory.set(cat, (this.localCountByCategory.get(cat) ?? 0) + 1);
      }
    }

    // A deterministic random subset of the (sim-limited) active chunks, like
    // Util.shuffle(chunkMap.collectSpawningChunks(...)).
    let budget = Math.min(this.chunksPerTick, keys.length);
    while (budget-- > 0) {
      const key = keys[this.random.nextInt(keys.length)];
      const cx = Math.floor(key / 65536) - 32768;
      const cz = (key % 65536) - 32768;
      this.spawnStats.chunkAttempts++;

      for (const cat of MobCategory.ALL) {
        if (cat === MobCategory.MISC) continue;
        // getFilteredSpawningCategories: persistent categories only on the 400-tick pass
        if (cat.isPersistent() && !persistent) continue;
        const cap = cat.getMaxInstancesPerChunk();
        if (cap <= 0) continue;
        const globalCap = Math.floor((cap * spawnableChunkCount) / MOB_CAP_CHUNKS);
        if ((this.countByCategory.get(cat) ?? 0) >= globalCap) continue;
        if ((this.localCountByCategory.get(cat) ?? 0) >= cap) continue;
        this.spawnCategoryForChunk(cat, cx, cz);
      }
    }
  }

  /**
   * Source: NaturalSpawner#spawnCategoryForChunk / #spawnCategoryForPosition.
   * One random column per chunk; 3 groups of pack-spawn attempts around it.
   */
  private spawnCategoryForChunk(cat: MobCategory, cx: number, cz: number): void {
    const r = this.random;
    const wx = cx * 16 + r.nextInt(16);
    const wz = cz * 16 + r.nextInt(16);
    const minY = this.level.minY;
    const topEmptyY = this.level.getHeight(wx, wz) + 1; // Heightmap.WORLD_SURFACE + 1
    if (topEmptyY < minY + 1) return;
    const y = minY + r.nextInt(topEmptyY - minY + 1);

    // NaturalSpawner line: if (!chunk.getBlockState(start).isRedstoneConductor(...))
    const startState = this.level.getBlockState(wx, y, wz);
    if (startState !== 0 && this.level.mc.collision(startState).length > 0) return;

    let clusterSize = 0;
    for (let group = 0; group < 3; group++) {
      let x = wx;
      let z = wz;
      let current: SpawnerEntry | null = null;
      let groupSize = 0;
      let max = Math.ceil(r.nextFloat() * 4.0);
      for (let i = 0; i < max; i++) {
        x += r.nextInt(6) - r.nextInt(6);
        z += r.nextInt(6) - r.nextInt(6);
        const px = x + 0.5;
        const pz = z + 0.5;
        const d2 = this.playerTarget
          ? this.playerTarget.distanceToSqr(px, y, pz)
          : Number.MAX_VALUE;
        // isRightDistanceToPlayerAndSpawnPoint
        if (d2 <= PLAYER_MIN_SPAWN_DISTANCE_SQR) continue;
        if (d2 > cat.getDespawnDistance() * cat.getDespawnDistance()) continue;

        if (!current) {
          current = this.getRandomSpawnMobAt(cat, x, y, z);
          if (!current) break;
          max = current.minCount + r.nextInt(1 + current.maxCount - current.minCount);
        }

        const et = ENTITY_TYPES.get(current.type.replace(/^minecraft:/, ''));
        if (!et || !et.factory) { this.spawnStats.noType++; continue; }
        if (!isSpawnPositionOk(et, this.level, x, y, z)
          || !checkSpawnRules(et, this.level, x, y, z, r)) {
          this.spawnStats.rulesFail++;
          continue;
        }
        const e = et.factory(this.level, px, y, pz);
        if (!e) { this.spawnStats.noType++; return; }
        this.spawnEntity(e);
        this.spawnStats.spawned++;
        // Keep the per-tick cap snapshot accurate: without this a single pass could add
        // chunksPerTick * clusterSize mobs past the category cap.
        this.countByCategory.set(cat, (this.countByCategory.get(cat) ?? 0) + 1);
        this.localCountByCategory.set(cat, (this.localCountByCategory.get(cat) ?? 0) + 1);
        clusterSize++;
        groupSize++;
        if (clusterSize >= MAX_SPAWN_CLUSTER_SIZE) return;
        if (groupSize >= this.getMaxGroupSize(et)) break;
      }
    }
  }

  /** Vanilla Mob.getMaxSpawnClusterSize default is 4; no type overrides it here. */
  private getMaxGroupSize(_type: EntityType): number { return 4; }

  /**
   * Source: NaturalSpawner#getRandomSpawnMobAt. Weighted pick from the biome's
   * spawner list for the category; entries without a factory are skipped (the
   * port reports them as `noType` instead of counting a spawn failure).
   */
  private getRandomSpawnMobAt(cat: MobCategory, x: number, y: number, z: number): SpawnerEntry | null {
    const biomeId = this.level.getBiome(x, y, z);
    const biome = this.biomeById.get(biomeId);
    if (!biome) return null;
    const list = biome.spawners[cat.spawnerKey];
    if (!Array.isArray(list) || list.length === 0) return null;

    let total = 0;
    let skipped = 0;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      if (!entry || entry.weight <= 0) continue;
      const name = entry.type.replace(/^minecraft:/, '');
      const et = ENTITY_TYPES.get(name);
      if (!et || !et.factory) { skipped++; continue; }
      total += entry.weight;
    }
    if (skipped > 0) this.spawnStats.skippedEntries += skipped;
    if (total <= 0) { this.spawnStats.noType++; return null; }

    let roll = this.random.nextFloat() * total;
    let last: SpawnerEntry | null = null;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      if (!entry || entry.weight <= 0) continue;
      const et = ENTITY_TYPES.get(entry.type.replace(/^minecraft:/, ''));
      if (!et || !et.factory) continue;
      last = entry;
      roll -= entry.weight;
      if (roll <= 0) return entry;
    }
    return last;
  }

  /**
   * Source: NaturalSpawner#spawnMobsForChunkGeneration. Runs once for every
   * newly loaded chunk that has not been seen before (vanilla runs it from the
   * SPAWN generation step). This is where the passive animals come from.
   */
  private spawnCreaturesInChunk(cx: number, cz: number): void {
    // Browser-port guard (deliberate deviation): vanilla's chunk-generation pass ignores
    // the category cap and passive animals never despawn, so exploring piles up thousands
    // of persistent animals (3371 -> 7930 in the perf reports). Clamp the total to the
    // vanilla Creature cap for the loaded chunk count.
    let creatures = 0;
    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      if (!e.removed && e.getCategory() === MobCategory.CREATURE) creatures++;
    }
    const creatureCap = Math.max(64, MobCategory.CREATURE.getMaxInstancesPerChunk()
      * Math.max(1, this.activeChunks.size) / MOB_CAP_CHUNKS);
    // Apply the clamp from the start (with a 64-animal floor for small worlds): letting
    // exploration spawn animals until the session holds 500+ is what piled up thousands
    // of mooshrooms on mushroom islands.
    if (creatures >= creatureCap) return;
    const biomeId = this.level.getBiome(cx * 16 + 8, this.level.seaLevel + 8, cz * 16 + 8);
    const biome = this.biomeById.get(biomeId);
    if (!biome) return;
    const list = biome.spawners[MobCategory.CREATURE.spawnerKey];
    if (!Array.isArray(list) || list.length === 0) return;

    const r = this.random;
    let guard = 0;
    while (r.nextFloat() < (biome.creatureSpawnProbability ?? 0.1) && guard++ < 64) {
      const entry = this.weightedCreaturePick(list);
      if (!entry) return;
      const et = ENTITY_TYPES.get(entry.type.replace(/^minecraft:/, ''));
      if (!et || !et.factory) { this.spawnStats.noType++; continue; }
      const count = entry.minCount + r.nextInt(1 + entry.maxCount - entry.minCount);
      let x = cx * 16 + r.nextInt(16);
      let z = cz * 16 + r.nextInt(16);
      for (let i = 0; i < count; i++) {
        // pick up to 4 times around the start column (vanilla attempts loop)
        for (let attempt = 0; attempt < 4; attempt++) {
          const y = this.findTopNonCollidingY(et, x, z);
          if (y === null) break;
          if (!isSpawnPositionOk(et, this.level, x, y, z)
            || !checkSpawnRules(et, this.level, x, y, z, r)) {
            this.spawnStats.rulesFail++;
            x = cx * 16 + r.nextInt(16);
            z = cz * 16 + r.nextInt(16);
            continue;
          }
          this.spawnEntity(et.factory(this.level, x + 0.5, y, z + 0.5));
          this.spawnStats.spawned++;
          this.spawnStats.chunkGenSpawns++;
          // vanilla keeps the group together: next member is placed next to this one
          x += r.nextInt(3) - 1;
          z += r.nextInt(3) - 1;
          break;
        }
      }
    }
  }

  private weightedCreaturePick(list: SpawnerEntry[]): SpawnerEntry | null {
    let total = 0;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      if (!entry || entry.weight <= 0) continue;
      const et = ENTITY_TYPES.get(entry.type.replace(/^minecraft:/, ''));
      if (!et || !et.factory) continue;
      total += entry.weight;
    }
    if (total <= 0) { this.spawnStats.noType++; return null; }
    let roll = this.random.nextFloat() * total;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      if (!entry || entry.weight <= 0) continue;
      const et = ENTITY_TYPES.get(entry.type.replace(/^minecraft:/, ''));
      if (!et || !et.factory) continue;
      roll -= entry.weight;
      if (roll <= 0) return entry;
    }
    return null;
  }

  /** Source: NaturalSpawner#getTopNonCollidingPos (scan down from the surface). */
  private findTopNonCollidingY(type: EntityType, x: number, z: number): number | null {
    const start = this.level.getHeight(x, z) + 1;
    const minY = this.level.minY + 1;
    for (let y = start; y >= minY; y--) {
      const state = this.level.getBlockState(x, y, z);
      if (state !== 0 && this.level.mc.collision(state).length > 0) continue; // not non-colliding
      if (isSpawnPositionOk(type, this.level, x, y, z)) return y;
    }
    return null;
  }

  // ---- pickups ------------------------------------------------------------

  /** Removes and counts every pickable ItemEntity within radius. */
  pickupItems(x: number, y: number, z: number, radius = 1.5): number {
    const r2 = radius * radius;
    let collected = 0;
    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      if (!(e instanceof ItemEntity)) continue;
      if (e.isPickable() && e.distanceToSqr(x, y, z) <= r2) {
        collected += e.getItem().getCount();
        e.remove();
      }
    }
    return collected;
  }

  /** Removes and sums every nearby ExperienceOrb. */
  pickupXp(x: number, y: number, z: number, radius = 1.5): number {
    const r2 = radius * radius;
    let collected = 0;
    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      if (!(e instanceof ExperienceOrb)) continue;
      if (e.distanceToSqr(x, y, z) <= r2) { collected += e.value; e.remove(); }
    }
    return collected;
  }
}
