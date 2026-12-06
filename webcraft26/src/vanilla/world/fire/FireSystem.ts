// Source: net.minecraft.world.level.block.FireBlock / BaseFireBlock / SoulFireBlock
//         (26.2 decompiled: D:/G-Archive/ck-web26/src-vanilla/net/minecraft/world/level/block/).
//
// FireBlock is a scheduled-tick block: onPlace schedules 30 + nextInt(10) ticks ahead and
// tick() re-schedules itself every round. Each round it can grow age, be extinguished by
// rain, burn out its six neighbours (checking the setFlammable burn odds) and spread into
// the 3x6x3 cube above (checking the ignite odds of each empty cell's neighbours).
// The port mirrors FireBlock.tick / checkBurnOut / getStateForPlacement / canSurvive /
// updateShape on top of the client's event-driven edit loop: "setBlock flag 3" neighbour
// updates arrive through onNeighborChanged() from Game.updateNeighbors.
//
// ServerLevel.canSpreadFireAround (ServerLevel.java#L1819) gates every round on the
// FIRE_SPREAD_RADIUS_AROUND_PLAYER gamerule, whose default is -1 (unlimited) — always
// true here. infiniBurn is the per-dimension #infiniburn tag (overworld = netherrack +
// magma_block, nether includes the same tag); fire standing on one never extinguishes.

import type { ClientLevel } from '../level/ClientLevel.js';
import type { MinecraftData } from '../level/block/state/BlockState.js';

export interface FireHooks {
  /** Level edit + neighbour updates (setBlock flag 3): Game routes to updateNeighbors. */
  setBlock(x: number, y: number, z: number, state: number): void;
  /** TntBlock.prime: Game removes the block and spawns a PrimedTnt entity. */
  primeTnt(x: number, y: number, z: number): void;
  /** Level.precipitationAt (Level.java#L952): isRaining && canSeeSky && heightmap below.
   *  Biome precipitation (deserts never rain) is not tracked by this port; the project's
   *  weather rains wherever the sky is visible. */
  isRainingAt(x: number, y: number, z: number): boolean;
  /** GameRules.FIRE_SPREAD_RADIUS_AROUND_PLAYER default -1 = unlimited: always true. */
  canSpreadFireAround(): boolean;
  /** Difficulty.getId() (0 peaceful .. 3 hard) for the spread odds formula. */
  difficultyId(): number;
  /** dimensionType().infiniburn() tag members (netherrack / magma_block in this port). */
  isInfiniburn(state: number): boolean;
  /** Vanilla RandomSource stand-in so tests can pin a seed. */
  random: { nextInt(n: number): number; nextFloat(): number };
}

/** FireBlock.bootStrap setFlammable table (FireBlock.java#L309-488, 26.2).
 *  The Blocks.WOOL loop is 30/60 and Blocks.CARPET 60/20 (16 colours each); every other
 *  row is one setFlammable call. ignite odds drive canBurn/spread, burn odds burnout. */
interface FlammableGroup { ignite: number; burn: number; names: string[] }

const FLAMMABLE: readonly FlammableGroup[] = [
   { ignite: 5, burn: 20, names: ["acacia_fence","acacia_fence_gate","acacia_planks","acacia_slab","acacia_stairs","bamboo_fence","bamboo_fence_gate","bamboo_mosaic","bamboo_mosaic_slab","bamboo_mosaic_stairs","bamboo_planks","bamboo_slab","bamboo_stairs","beehive","birch_fence","birch_fence_gate","birch_planks","birch_slab","birch_stairs","cherry_fence","cherry_fence_gate","cherry_planks","cherry_slab","cherry_stairs","composter","dark_oak_fence","dark_oak_fence_gate","dark_oak_planks","dark_oak_slab","dark_oak_stairs","jungle_fence","jungle_fence_gate","jungle_planks","jungle_slab","jungle_stairs","mangrove_fence","mangrove_fence_gate","mangrove_planks","mangrove_roots","mangrove_slab","mangrove_stairs","oak_fence","oak_fence_gate","oak_planks","oak_slab","oak_stairs","pale_oak_fence","pale_oak_fence_gate","pale_oak_planks","pale_oak_slab","pale_oak_stairs","spruce_fence","spruce_fence_gate","spruce_planks","spruce_slab","spruce_stairs"] },
   { ignite: 60, burn: 100, names: ["allium","azure_bluet","big_dripleaf","big_dripleaf_stem","blue_orchid","bush","cactus_flower","closed_eyeblossom","cornflower","dandelion","dead_bush","fern","firefly_bush","golden_dandelion","large_fern","leaf_litter","lilac","lily_of_the_valley","open_eyeblossom","orange_tulip","oxeye_daisy","peony","pink_petals","pink_tulip","pitcher_plant","poppy","red_tulip","rose_bush","short_dry_grass","short_grass","small_dripleaf","spore_blossom","sunflower","sweet_berry_bush","tall_dry_grass","tall_grass","torchflower","white_tulip","wildflowers","wither_rose"] },
   { ignite: 5, burn: 5, names: ["acacia_log","acacia_wood","bamboo_block","birch_log","birch_wood","cherry_log","cherry_wood","coal_block","dark_oak_log","dark_oak_wood","jungle_log","jungle_wood","mangrove_log","mangrove_wood","oak_log","oak_wood","pale_oak_log","pale_oak_wood","spruce_log","spruce_wood","stripped_acacia_log","stripped_acacia_wood","stripped_bamboo_block","stripped_birch_log","stripped_birch_wood","stripped_cherry_log","stripped_cherry_wood","stripped_dark_oak_log","stripped_dark_oak_wood","stripped_jungle_log","stripped_jungle_wood","stripped_mangrove_log","stripped_mangrove_wood","stripped_oak_log","stripped_oak_wood","stripped_pale_oak_log","stripped_pale_oak_wood","stripped_spruce_log","stripped_spruce_wood"] },
   { ignite: 30, burn: 60, names: ["acacia_leaves","azalea","azalea_leaves","birch_leaves","black_wool","blue_wool","brown_wool","cherry_leaves","cyan_wool","dark_oak_leaves","dried_kelp_block","flowering_azalea","flowering_azalea_leaves","gray_wool","green_wool","hanging_roots","jungle_leaves","light_blue_wool","light_gray_wool","lime_wool","magenta_wool","mangrove_leaves","oak_leaves","orange_wool","pale_oak_leaves","pink_wool","purple_wool","red_wool","spruce_leaves","white_wool","yellow_wool"] },
   { ignite: 60, burn: 20, names: ["black_carpet","blue_carpet","brown_carpet","cyan_carpet","gray_carpet","green_carpet","hay_block","light_blue_carpet","light_gray_carpet","lime_carpet","magenta_carpet","orange_carpet","pink_carpet","purple_carpet","red_carpet","white_carpet","yellow_carpet"] },
   { ignite: 30, burn: 20, names: ["acacia_shelf","bamboo_shelf","bee_nest","birch_shelf","bookshelf","cherry_shelf","dark_oak_shelf","jungle_shelf","lectern","mangrove_shelf","oak_shelf","pale_oak_shelf","spruce_shelf"] },
   { ignite: 15, burn: 100, names: ["glow_lichen","tnt","vine"] },
   { ignite: 5, burn: 100, names: ["pale_hanging_moss","pale_moss_block","pale_moss_carpet"] },
   { ignite: 60, burn: 60, names: ["bamboo","scaffolding"] },
   { ignite: 15, burn: 60, names: ["cave_vines","cave_vines_plant"] },
   { ignite: 15, burn: 20, names: ["target"] },
];

const IGNITE_ODDS = new Map<string, number>();
const BURN_ODDS = new Map<string, number>();
for (const group of FLAMMABLE) {
  for (const name of group.names) {
    IGNITE_ODDS.set(name, group.ignite);
    BURN_ODDS.set(name, group.burn);
  }
}

/** FireBlock.PROPERTY_BY_DIRECTION (no DOWN) with the offsets of each direction. */
const SIDE_PROPS: readonly (readonly [prop: string, dx: number, dy: number, dz: number])[] = [
  ['north', 0, 0, -1], ['east', 1, 0, 0], ['south', 0, 0, 1], ['west', -1, 0, 0], ['up', 0, 1, 0],
];
const SIX_DIRS: readonly (readonly [dx: number, dy: number, dz: number])[] = [
  [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0],
];
const SOUL_FIRE_BASE = new Set(['soul_sand', 'soul_soil']); // BlockTags.SOUL_FIRE_BASE_BLOCKS

export class FireSystem {
  private now = 0;
  /** FireBlock scheduled ticks, keyed "x,y,z" -> due time (vanilla: one per pos). */
  private readonly scheduled = new Map<string, { x: number; y: number; z: number; at: number }>();

  constructor(
    private level: ClientLevel,
    private readonly mc: MinecraftData,
    private readonly hooks: FireHooks,
  ) {}

  /** Dimension switch: the same wiring drives whichever level is currently active. */
  setLevel(level: ClientLevel): void {
    this.level = level;
    this.now = 0;
    this.scheduled.clear();
  }

  // ---------------------------------------------------------------- entry points

  /**
   * BaseFireBlock.getState (BaseFireBlock.java#L45-49): soul fire on soul sand/soil,
   * otherwise FireBlock.getStateForPlacement. Used by Game.igniteBlock (flint & steel).
   */
  igniteState(x: number, y: number, z: number): number {
    const soulFire = this.mc.stateOf('soul_fire');
    if (soulFire && this.isSoulFireBase(this.state(x, y - 1, z))) return soulFire;
    return this.placementState(x, y, z);
  }

  /** FireBlock.onPlace (FireBlock.java#L290-293): scheduleTick(pos, 30 + nextInt(10)). */
  onFirePlaced(x: number, y: number, z: number): void {
    this.schedule(x, y, z);
  }

  /**
   * BaseFireBlock.canBePlacedAt survival half (BaseFireBlock.java#L188-191): the placement
   * state must survive at pos — fire: below sturdy up or a flammable neighbour; soul fire:
   * below a soul fire base. The portal-frame half is handled by Game (findEmptyPortalShape).
   */
  igniteCanSurvive(x: number, y: number, z: number, state: number): boolean {
    if (this.mc.blockOf(state).name === 'soul_fire') {
      return this.isSoulFireBase(this.state(x, y - 1, z));
    }
    return this.canSurvive(x, y, z);
  }

  /**
   * Neighbour update (vanilla setBlock flag 3 -> updateNeighbourShapes). FireBlock.updateShape
   * (FireBlock.java#L92-103) re-evaluates canSurvive and recomputes the side properties;
   * SoulFireBlock.updateShape (SoulFireBlock.java#L26-37) only checks canSurvive.
   */
  onNeighborChanged(x: number, y: number, z: number): void {
    for (const [dx, dy, dz] of SIX_DIRS) {
      const nx = x + dx, ny = y + dy, nz = z + dz;
      const state = this.state(nx, ny, nz);
      if (state === 0) continue;
      const name = this.mc.blockOf(state).name;
      if (name === 'fire') this.updateFireShape(nx, ny, nz, state);
      else if (name === 'soul_fire') this.updateSoulFireShape(nx, ny, nz);
    }
  }

  /** One 20 Hz step: run due fire ticks (advanced alongside redstone.tick()). */
  tick(): void {
    this.now++;
    if (this.scheduled.size === 0) return;
    const due: { x: number; y: number; z: number }[] = [];
    for (const [key, entry] of this.scheduled) {
      if (entry.at <= this.now) {
        due.push(entry);
        this.scheduled.delete(key);
      }
    }
    for (const { x, y, z } of due) {
      const state = this.state(x, y, z);
      if (state === 0 || this.mc.blockOf(state).name !== 'fire') continue;
      this.runFireTick(x, y, z, state);
    }
  }

  // ---------------------------------------------------------------- FireBlock.tick

  /** FireBlock.tick (FireBlock.java#L141-214), one scheduled round. */
  private runFireTick(x: number, y: number, z: number, state: number): void {
    this.schedule(x, y, z); // level.scheduleTick(pos, this, getFireTickDelay) first of all
    if (!this.hooks.canSpreadFireAround()) return; // gamerule radius; default -1 = always
    if (!this.canSurvive(x, y, z)) this.hooks.setBlock(x, y, z, 0);
    // vanilla continues after removing an unsupported fire (no early return)
    const below = this.state(x, y - 1, z);
    const infiniBurn = this.hooks.isInfiniburn(below); // dimensionType().infiniburn()
    const age = Number(this.mc.getProp(state, 'age') ?? '0');
    if (!infiniBurn && this.level.isRaining() && this.isNearRain(x, y, z)
      && this.hooks.random.nextFloat() < 0.2 + age * 0.03) {
      this.hooks.setBlock(x, y, z, 0);
    } else {
      const newAge = Math.min(15, age + Math.floor(this.hooks.random.nextInt(3) / 2));
      if (newAge !== age) {
        this.hooks.setBlock(x, y, z, this.mc.withProp(state, 'age', String(newAge)));
      }
      if (!infiniBurn) {
        if (!this.isValidFireLocation(x, y, z)) {
          if (!this.mc.isFaceSturdy(below, 1) || age > 3) this.hooks.setBlock(x, y, z, 0);
          return;
        }
        if (age === 15 && this.hooks.random.nextInt(4) === 0 && !this.canBurn(below)) {
          this.hooks.setBlock(x, y, z, 0);
          return;
        }
      }
      // checkBurnOut of the six neighbours; sides 300, up/down 250 (extra = 0 base game)
      this.checkBurnOut(x + 1, y, z, 300, age);
      this.checkBurnOut(x - 1, y, z, 300, age);
      this.checkBurnOut(x, y - 1, z, 250, age);
      this.checkBurnOut(x, y + 1, z, 250, age);
      this.checkBurnOut(x, y, z - 1, 300, age);
      this.checkBurnOut(x, y, z + 1, 300, age);
      // 3x6x3 spread cube (yy -1..4)
      for (let xx = -1; xx <= 1; xx++) {
        for (let zz = -1; zz <= 1; zz++) {
          for (let yy = -1; yy <= 4; yy++) {
            if (xx === 0 && yy === 0 && zz === 0) continue;
            let rate = 100;
            if (yy > 1) rate += (yy - 1) * 100;
            const tx = x + xx, ty = y + yy, tz = z + zz;
            const igniteOdds = this.getIgniteOddsAt(tx, ty, tz);
            if (igniteOdds <= 0) continue;
            // (igniteOdds + 40 + difficultyId * 7) / (age + 30): Java integer division
            let odds = Math.trunc((igniteOdds + 40 + this.hooks.difficultyId() * 7) / (age + 30));
            if (odds <= 0) continue;
            if (this.hooks.random.nextInt(rate) <= odds
              && (!this.level.isRaining() || !this.isNearRain(tx, ty, tz))) {
              const spreadAge = Math.min(15, age + Math.floor(this.hooks.random.nextInt(5) / 4));
              this.hooks.setBlock(tx, ty, tz, this.getStateWithAge(tx, ty, tz, spreadAge));
            }
          }
        }
      }
    }
  }

  /** FireBlock.checkBurnOut (FireBlock.java#L236-252). */
  private checkBurnOut(x: number, y: number, z: number, chance: number, age: number): void {
    const state = this.state(x, y, z);
    const odds = this.getBurnOdds(state);
    if (this.hooks.random.nextInt(chance) < odds) {
      const oldName = state === 0 ? '' : this.mc.blockOf(state).name;
      if (this.hooks.random.nextInt(age + 10) < 5 && !this.hooks.isRainingAt(x, y, z)) {
        const newAge = Math.min(age + Math.floor(this.hooks.random.nextInt(5) / 4), 15);
        this.hooks.setBlock(x, y, z, this.getStateWithAge(x, y, z, newAge));
      } else {
        this.hooks.setBlock(x, y, z, 0); // level.removeBlock(pos, false)
      }
      if (oldName === 'tnt') this.hooks.primeTnt(x, y, z); // TntBlock.prime
    }
  }

  // ---------------------------------------------------------------- placement / survival

  /** FireBlock.getStateForPlacement (FireBlock.java#L115-132). */
  private placementState(x: number, y: number, z: number): number {
    const fire = this.mc.stateOf('fire');
    if (!fire) return 0;
    const below = this.state(x, y - 1, z);
    if (!this.canBurn(below) && !this.mc.isFaceSturdy(below, 1)) {
      let result = fire;
      for (const [prop, dx, dy, dz] of SIDE_PROPS) {
        if (this.canBurn(this.state(x + dx, y + dy, z + dz))) {
          result = this.mc.withProp(result, prop, 'true');
        }
      }
      return result;
    }
    return fire;
  }

  /** FireBlock.getStateWithAge (FireBlock.java#L254-257): placement state with age override. */
  private getStateWithAge(x: number, y: number, z: number, age: number): number {
    const state = this.placementState(x, y, z);
    return state !== 0 && this.mc.blockOf(state).name === 'fire'
      ? this.mc.withProp(state, 'age', String(age))
      : state;
  }

  /** FireBlock.updateShape target state: re-evaluate survival + side props. */
  private updateFireShape(x: number, y: number, z: number, state: number): void {
    if (!this.canSurvive(x, y, z)) {
      this.hooks.setBlock(x, y, z, 0);
      return;
    }
    const age = Number(this.mc.getProp(state, 'age') ?? '0');
    const next = this.getStateWithAge(x, y, z, age);
    if (next !== state) this.hooks.setBlock(x, y, z, next);
  }

  /** SoulFireBlock.updateShape: keep only while the block below is a soul fire base. */
  private updateSoulFireShape(x: number, y: number, z: number): void {
    if (!this.isSoulFireBase(this.state(x, y - 1, z))) this.hooks.setBlock(x, y, z, 0);
  }

  /** FireBlock.canSurvive (FireBlock.java#L135-138). */
  private canSurvive(x: number, y: number, z: number): boolean {
    return this.mc.isFaceSturdy(this.state(x, y - 1, z), 1) || this.isValidFireLocation(x, y, z);
  }

  /** FireBlock.isValidFireLocation (FireBlock.java#L259-267): any neighbour canBurn. */
  private isValidFireLocation(x: number, y: number, z: number): boolean {
    for (const [dx, dy, dz] of SIX_DIRS) {
      if (this.canBurn(this.state(x + dx, y + dy, z + dz))) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- odds queries

  /** FireBlock.getIgniteOdds(LevelReader, pos) (FireBlock.java#L269-282): empty cell
   *  spreads from the highest ignite odds among its six neighbours. */
  private getIgniteOddsAt(x: number, y: number, z: number): number {
    if (!this.mc.isAir(this.state(x, y, z))) return 0;
    let odds = 0;
    for (const [dx, dy, dz] of SIX_DIRS) {
      odds = Math.max(this.getIgniteOdds(this.state(x + dx, y + dy, z + dz)), odds);
    }
    return odds;
  }

  /** FireBlock.canBurn (FireBlock.java#L285-287): ignite odds > 0 (waterlogged = 0). */
  private canBurn(state: number): boolean {
    return this.getIgniteOdds(state) > 0;
  }

  /** FireBlock.getIgniteOdds(BlockState) (FireBlock.java#L230-234). */
  private getIgniteOdds(state: number): number {
    if (this.waterlogged(state)) return 0;
    const odds = IGNITE_ODDS.get(this.mc.blockOf(state).name);
    return odds ?? 0;
  }

  /** FireBlock.getBurnOdds (FireBlock.java#L224-228). */
  private getBurnOdds(state: number): number {
    if (this.waterlogged(state)) return 0;
    const odds = BURN_ODDS.get(this.mc.blockOf(state).name);
    return odds ?? 0;
  }

  private waterlogged(state: number): boolean {
    return this.mc.getProp(state, 'waterlogged') === 'true';
  }

  private isSoulFireBase(state: number): boolean {
    return SOUL_FIRE_BASE.has(this.mc.blockOf(state).name);
  }

  // ---------------------------------------------------------------- rain

  /** FireBlock.isNearRain (FireBlock.java#L216-222): the pos or its four horizontal
   *  neighbours see rain. */
  private isNearRain(x: number, y: number, z: number): boolean {
    return this.hooks.isRainingAt(x, y, z)
      || this.hooks.isRainingAt(x - 1, y, z)
      || this.hooks.isRainingAt(x + 1, y, z)
      || this.hooks.isRainingAt(x, y, z - 1)
      || this.hooks.isRainingAt(x, y, z + 1);
  }

  // ---------------------------------------------------------------- plumbing

  private schedule(x: number, y: number, z: number): void {
    // FireBlock.getFireTickDelay (FireBlock.java#L295-297): 30 + nextInt(10)
    const key = `${x},${y},${z}`;
    const at = this.now + 30 + this.hooks.random.nextInt(10);
    const existing = this.scheduled.get(key);
    if (existing) existing.at = at;
    else this.scheduled.set(key, { x, y, z, at });
  }

  private state(x: number, y: number, z: number): number {
    return this.level.getBlockState(x, y, z);
  }
}
