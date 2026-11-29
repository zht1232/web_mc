// Overworld jigsaw villages: the vanilla structure-set placement + JigsawPlacement assembly +
// per-chunk block materialisation.
//
// Ordering mirrors ChunkGenerator.createStructures / Structure.generate:
//   * the structure set's random_spread placement picks the candidate chunk (legacy RNG);
//   * a weighted, without-replacement pick chooses village_plains/desert/savanna/snowy/taiga
//     (seed = setLargeFeatureSeed(seed, chunkX, chunkZ));
//   * each attempt assembles the start from a fresh WorldgenRandom with the same chunk seed,
//     projects it to WORLD_SURFACE_WG and only then checks the structure's biome tag;
//   * pieces are materialised per chunk from the same list, clipped to that chunk, with the
//     pool element processors (legacy air ignore, jigsaw final_state, rule, gravity).
//
// Terrain adaptation: vanilla uses the Beardifier. We approximate the visible part (interiors
// carved, foundations filled) from the generated chunk itself, which already contains the
// terrain at this point of the pipeline.

import { MinecraftData } from '../../block/state/BlockState.js';
import type { LevelChunk } from '../../chunk/LevelChunk.js';
import type { ChunkBlockAccess } from '../ChunkBlockAccess.js';
import type { CompoundTag } from '../../../../nbt/CompoundTag.js';
import type { SavedChunkEntity } from '../../storage/SavedChunkEntity.js';
import { wrapDegrees } from '../../../../core/Mth.js';
import {
  RandomSpreadPlacement, StructureRandom,
} from './RandomSpreadPlacement.js';
import {
  rotateState, type BoundingBox, type StructureAssets, type StructureTemplate,
  boxIntersects,
} from './StructureTemplate.js';
import {
  JigsawPools, type StructureJson, type StructureSetJson, type StructureWorldgenJson,
} from './jigsaw/JigsawPools.js';
import { addPieces, type Piece, type JigsawPlacementOptions } from './jigsaw/JigsawPlacement.js';
import { builtinProcessors, gravityProcessor, type ProcessorWorld, type StructureProcessor } from './jigsaw/Processors.js';
import type { FeatureRandom } from '../feature/WorldgenRandom.js';

/** Structures can reach max_distance_from_center (80 blocks) plus a template's own width. */
const VILLAGE_REACH = 6;
/** Beam height approximation from vanilla beard_thin; also the old procedural fill cap. */
const FOUNDATION_DEPTH = 12;
/** Feature pool elements can write this far around their connector (count + random_offset). */
const FEATURE_REACH = 16;

export interface VillageLayout {
  originChunkX: number;
  originChunkZ: number;
  anchorY: number;
  structureId: string;
  terrainAdaptation: string;
  pieces: Piece[];
}

interface SetEntry { structure: string; weight: number }

/** Structure set + structures subset of worldgen.json. */
export interface JigsawData {
  worldgen: StructureWorldgenJson;
  structures: Record<string, StructureJson>;
  set: StructureSetJson | null;
  placement: { spacing: number; separation: number; salt: number; spreadType: string };
}

export class JigsawVillageGenerator {
  private readonly pools: JigsawPools;
  private readonly mc: MinecraftData;
  private readonly layoutCache = new Map<number, VillageLayout | null>();
  private readonly heightMemo = new Map<number, number>();
  private readonly dirt: number;
  private readonly water: number;
  private readonly air = 0;

  constructor(
    mc: MinecraftData,
    data: JigsawData,
    assets: StructureAssets,
    private readonly seed: bigint,
    private readonly minY: number,
    private readonly maxY: number,
    /** exact WORLD_SURFACE_WG helper used by jigsaw assembly (density walk, memoised) */
    private readonly exactFirstFreeHeight: (x: number, z: number) => number,
    private readonly biomeAt: (x: number, y: number, z: number) => string,
  ) {
    this.mc = mc;
    this.pools = new JigsawPools(mc, data.worldgen, assets.templates);
    this.data = data;
    this.assets = assets;
    this.placement = new RandomSpreadPlacement(data.placement.spacing, data.placement.separation, data.placement.salt);
    this.dirt = mc.stateOf('dirt');
    this.water = mc.stateOf('water');
  }

  private readonly data: JigsawData;
  private readonly assets: StructureAssets;
  private readonly placement: RandomSpreadPlacement;

  /**
   * Set by NoiseChunkGenerator: runs a FeaturePoolElement's placed feature (village decor trees,
   * flower patches, hay/ice piles) with writes clipped to the chunk being materialised.
   */
  structureFeaturePlacer:
    ((chunk: LevelChunk, feature: string, random: FeatureRandom, x: number, y: number, z: number) => boolean) | null = null;

  private firstFreeHeight = (x: number, z: number): number => {
    const key = (x + 33554432) * 67108864 + (z + 33554432);
    let value = this.heightMemo.get(key);
    if (value === undefined) {
      value = this.exactFirstFreeHeight(x, z);
      this.heightMemo.set(key, value);
      if (this.heightMemo.size > 65536) this.heightMemo.clear();
    }
    return value;
  };

  /** The village whose pieces reach (cx, cz), or null. Deterministic per origin chunk. */
  layoutFor(cx: number, cz: number): VillageLayout | null {
    const cacheKey = (cx + 32768) * 65536 + (cz + 32768);
    const cached = this.layoutCache.get(cacheKey);
    if (cached !== undefined) return cached;
    let result: VillageLayout | null = null;
    const placement = this.data.set?.placement;
    if (this.data.set && placement && placement.type === 'minecraft:random_spread') {
      const random = new StructureRandom();
      const candidates = this.placement.candidateCells(this.seed, cx, cz, VILLAGE_REACH, random);
      const seen = new Set<number>();
      for (const candidate of candidates) {
        const key = (candidate.x + 32768) * 65536 + (candidate.z + 32768);
        if (seen.has(key)) continue;
        seen.add(key);
        if (Math.max(Math.abs(candidate.x - cx), Math.abs(candidate.z - cz)) > VILLAGE_REACH) continue;
        const layout = this.buildLayout(candidate.x, candidate.z);
        if (layout) { result = layout; break; }
      }
    }
    if (this.layoutCache.size > 128) this.layoutCache.clear();
    this.layoutCache.set(cacheKey, result);
    return result;
  }

  /**
   * ChunkGenerator.createStructures' weighted-without-replacement loop:
   * try a structure variant; on an invalid start remove it and retry with the rest.
   */
  private buildLayout(cx: number, cz: number): VillageLayout | null {
    const entries: SetEntry[] = [...(this.data.set?.structures ?? [])];
    if (!entries.length) return null;
    const selection = new StructureRandom();
    selection.setLargeFeatureSeed(this.seed, cx, cz);
    let total = entries.reduce((sum, e) => sum + e.weight, 0);
    while (entries.length) {
      let choice = selection.nextInt(total);
      let index = 0;
      for (const entry of entries) {
        choice -= entry.weight;
        if (choice < 0) break;
        index++;
      }
      const entry = entries[index];
      const structure = this.data.structures[entry.structure];
      if (structure) {
        const layout = this.tryStructure(cx, cz, entry.structure, structure);
        if (layout) return layout;
      }
      entries.splice(index, 1);
      total -= entry.weight;
    }
    return null;
  }

  private tryStructure(cx: number, cz: number, structureId: string, structure: StructureJson): VillageLayout | null {
    if (structure.type !== 'minecraft:jigsaw') return null;
    const random = new StructureRandom();
    random.setLargeFeatureSeed(this.seed, cx, cz);
    const maxDistance = typeof structure.max_distance_from_center === 'number'
      ? { horizontal: structure.max_distance_from_center, vertical: structure.max_distance_from_center }
      : structure.max_distance_from_center ?? { horizontal: 80, vertical: 80 };
    const options: JigsawPlacementOptions = {
      mc: this.mc,
      pools: this.pools,
      random,
      maxDepth: structure.size ?? 6,
      maxHorizontal: maxDistance.horizontal,
      maxVertical: maxDistance.vertical,
      minY: this.minY,
      maxY: this.maxY,
      firstFreeHeight: this.firstFreeHeight,
      expansionHack: structure.use_expansion_hack === true,
    };
    const startHeight = structure.start_height?.absolute ?? 0;
    const startPos = { x: cx * 16, y: startHeight, z: cz * 16 };
    const start = addPieces(options, structure.start_pool, startPos, !!structure.project_start_to_heightmap);
    if (!start) return null;
    if (!this.biomeAllowed(structure.biomes, start.position)) return null;
    return {
      originChunkX: cx,
      originChunkZ: cz,
      anchorY: start.position.y,
      structureId,
      terrainAdaptation: structure.terrain_adaptation ?? 'none',
      pieces: start.pieces,
    };
  }

  private biomeAllowed(tag: string, position: { x: number; y: number; z: number }): boolean {
    if (!tag) return true;
    const biome = this.biomeAt(position.x, position.y, position.z);
    if (tag.startsWith('#')) {
      const allowed = this.assets.biomeTags[tag];
      return !allowed || allowed.includes(biome);
    }
    return tag === biome;
  }

  /** Materialises every village piece that touches the chunk. */
  generateInto(chunk: LevelChunk, access: ChunkBlockAccess): boolean {
    const cx = chunk.x;
    const cz = chunk.z;
    const candidates = new StructureRandom();
    const cells = this.placement.candidateCells(this.seed, cx, cz, VILLAGE_REACH, candidates);
    let wrote = false;
    const seen = new Set<number>();
    const heightCache = new Map<number, number>();
    for (const cell of cells) {
      const key = (cell.x + 32768) * 65536 + (cell.z + 32768);
      if (seen.has(key)) continue;
      seen.add(key);
      if (Math.max(Math.abs(cell.x - cx), Math.abs(cell.z - cz)) > VILLAGE_REACH) continue;
      const layout = this.layoutFor(cell.x, cell.z);
      if (!layout) continue;
      const chunkBox: BoundingBox = {
        minX: cx * 16, minY: this.minY, minZ: cz * 16,
        maxX: cx * 16 + 15, maxY: this.maxY - 1, maxZ: cz * 16 + 15,
      };
      for (const piece of layout.pieces) {
        // Feature elements are zero-size; also re-run the ones near the chunk so canopies and
        // scattered patches straddling the border are materialised on both sides.
        const reach = piece.element.kind === 'feature' ? FEATURE_REACH : 0;
        const box = reach > 0 ? {
          minX: piece.box.minX - reach, minY: piece.box.minY - reach, minZ: piece.box.minZ - reach,
          maxX: piece.box.maxX + reach, maxY: piece.box.maxY + reach, maxZ: piece.box.maxZ + reach,
        } : piece.box;
        if (!boxIntersects(box, chunkBox)) continue;
        if (this.placePiece(piece, layout, chunk, access, heightCache)) wrote = true;
      }
    }
    return wrote;
  }

  /** First free height inside the chunk being generated (vanilla WORLD_SURFACE heightmap). */
  private columnFirstFree(access: ChunkBlockAccess, x: number, z: number, cache: Map<number, number>): number {
    const key = (x & 15) | ((z & 15) << 4);
    let value = cache.get(key);
    if (value === undefined) {
      value = this.minY;
      for (let y = this.maxY - 1; y >= this.minY; y--) {
        if (access.get(x, y, z) !== 0) { value = y + 1; break; }
      }
      cache.set(key, value);
    }
    return value;
  }

  private placePiece(piece: Piece, layout: VillageLayout, chunk: LevelChunk, access: ChunkBlockAccess, heightCache: Map<number, number>): boolean {
    const { minX, maxX, minZ, maxZ } = {
      minX: chunk.x * 16, maxX: chunk.x * 16 + 15, minZ: chunk.z * 16, maxZ: chunk.z * 16 + 15,
    };
    const world: ProcessorWorld = {
      getBlock: (x, y, z) => (
        x >= minX && x <= maxX && z >= minZ && z <= maxZ ? access.get(x, y, z) : 0
      ),
      heightAt: (x, z) => (
        x >= minX && x <= maxX && z >= minZ && z <= maxZ
          ? this.columnFirstFree(access, x, z, heightCache)
          : this.firstFreeHeight(x, z)
      ),
    };
    let wrote = false;
    for (const part of piece.element.parts) {
      wrote = this.placePart(piece, part, layout, chunk, access, world) || wrote;
    }
    if (piece.element.kind === 'feature' && piece.element.feature && this.structureFeaturePlacer) {
      // Vanilla FeaturePoolElement.place runs the placed feature at the connector position.
      // The per-piece random is derived from the piece position so every chunk that re-runs
      // this feature sees the same tree/patch and only contributes its own clipped slice.
      const pos = piece.position;
      const random = new StructureRandom();
      random.setLargeFeatureWithSalt(this.seed, pos.x, pos.z, pos.y * 31 + hashName(piece.element.feature));
      this.structureFeaturePlacer(chunk, piece.element.feature, random, pos.x, pos.y, pos.z);
      wrote = true;
    }
    return wrote;
  }

  private placePart(
    piece: Piece,
    part: { template: StructureTemplate; processors: StructureProcessor[]; legacy: boolean; projection: 'rigid' | 'terrain_matching' },
    layout: VillageLayout,
    chunk: LevelChunk,
    access: ChunkBlockAccess,
    world: ProcessorWorld,
  ): boolean {
    const { minX, maxX, minZ, maxZ } = {
      minX: chunk.x * 16, maxX: chunk.x * 16 + 15, minZ: chunk.z * 16, maxZ: chunk.z * 16 + 15,
    };
    const rotation = piece.rotation;
    const processors = [
      ...builtinProcessors(this.mc, part.legacy),
      ...part.processors,
      ...(part.projection === 'terrain_matching' ? [gravityProcessor(-1)] : []),
    ];
    const rigid = part.projection === 'rigid';
    const adaptation = layout.terrainAdaptation !== 'none';
    const template = part.template;
    const templateTop = piece.position.y + template.size[1];
    /** per-column: lowest template y and lowest written world y */
    const columns = new Map<number, { localY: number; worldY: number }>();
    let wrote = false;

    // Terrain adaptation: carve the interior above the building's ground columns before any of
    // its blocks are written (the NBT block order is not sorted, so clearing during placement
    // would erase blocks that had already been placed in the same column).
    if (adaptation && rigid) {
      for (const [key, lowest] of template.lowestByColumn(rotation)) {
        if (lowest > 1) continue;
        const comma = key.indexOf(',');
        const dx = Number(key.slice(0, comma));
        const dz = Number(key.slice(comma + 1));
        const x = piece.position.x + dx;
        const z = piece.position.z + dz;
        if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
        for (let clearY = piece.position.y + lowest + 1; clearY < templateTop && clearY < this.maxY; clearY++) {
          this.write(access, x, clearY, z, this.air);
        }
      }
    }

    for (const block of template.blocks) {
      const [dx, dy, dz] = rotateLocal(block.x, block.y, block.z, rotation);
      let state = template.paletteStates[block.palette];
      let x = piece.position.x + dx;
      let y = piece.position.y + dy;
      let z = piece.position.z + dz;
      let nbt = block.nbt ?? null;
      if (x < minX || x > maxX || z < minZ || z > maxZ || y < this.minY || y >= this.maxY) continue;

      let processed: { x: number; y: number; z: number; state: number; nbt: typeof nbt } | null = { x, y, z, state, nbt };
      for (const processor of processors) {
        processed = processor.process(world, { x: processed.x, y: processed.y, z: processed.z, state: processed.state, nbt: processed.nbt }, block.x, block.y, block.z);
        if (!processed) break;
      }
      if (!processed) continue;
      ({ x, y, z, state } = processed);
      nbt = processed.nbt;
      if (x < minX || x > maxX || z < minZ || z > maxZ || y < this.minY || y >= this.maxY) continue;

      let rotated = rotateState(this.mc, this.stateRotationCache, state, rotation);
      if (this.mc.getProp(rotated, 'waterlogged') !== undefined && access.get(x, y, z) === this.water) {
        rotated = this.mc.withProp(rotated, 'waterlogged', 'true');
      }
      this.write(access, x, y, z, rotated);
      wrote = true;

      const key = (x & 15) | ((z & 15) << 4);
      const column = columns.get(key);
      if (!column) columns.set(key, { localY: block.y, worldY: y });
      else {
        if (block.y < column.localY) column.localY = block.y;
        if (y < column.worldY) column.worldY = y;
      }
      void nbt;
    }
    // Structure entities (villagers, cats, animals, golems) stored in the template. Vanilla
    // placeEntities clips by the piece's chunk bounding box, so only the chunk that owns the
    // entity's blockPos records it; the record is spawned when the chunk becomes active.
    for (const info of template.entities) {
      const [bx, , bz] = rotateLocal(info.blockPos[0], info.blockPos[1], info.blockPos[2], rotation);
      const blockWorldX = piece.position.x + bx;
      const blockWorldZ = piece.position.z + bz;
      if (blockWorldX < minX || blockWorldX > maxX || blockWorldZ < minZ || blockWorldZ > maxZ) continue;
      const [px, py, pz] = rotateLocal(info.pos[0], info.pos[1], info.pos[2], rotation);
      const record = structureEntityRecord(
        info.nbt,
        piece.position.x + px, piece.position.y + py, piece.position.z + pz,
        rotation,
      );
      if (!record) continue;
      chunk.entities.push(record);
      wrote = true;
    }
    // Foundation: only under columns the building stands on (lowest template cell within the
    // bottom two layers); roof overhangs keep the terrain below them.
    if (adaptation) {
      for (const [key, column] of columns) {
        if (column.localY > 1) continue;
        const lx = key & 15;
        const lz = key >> 4;
        const x = minX + lx;
        const z = minZ + lz;
        for (let y = column.worldY - 1; y >= Math.max(this.minY, column.worldY - FOUNDATION_DEPTH); y--) {
          const name = this.nameAt(access, x, y, z);
          if (name === 'air' || name === 'water' || name === 'leaves' || name.endsWith('_leaves')) {
            this.write(access, x, y, z, this.dirt);
          } else break;
        }
      }
    }
    return wrote;
  }

  private readonly stateRotationCache = new Map<number, Int32Array>();
  private write(access: ChunkBlockAccess, x: number, y: number, z: number, state: number): void {
    access.set(x, y, z, state);
  }

  private nameAt(access: ChunkBlockAccess, x: number, y: number, z: number): string {
    const state = access.get(x, y, z);
    return this.mc.blocks[this.mc.stateBlock[state]].name;
  }
}

/** The vanilla transform used by placement (pivot 0, mirror NONE). */
function rotateLocal(x: number, y: number, z: number, rotation: number): [number, number, number] {
  switch (rotation & 3) {
    case 1: return [-z, y, x];
    case 2: return [-x, y, -z];
    case 3: return [z, y, -x];
    default: return [x, y, z];
  }
}

/** Entity types this port can create from a structure template. */
const STRUCTURE_ENTITY_TYPES = new Set([
  'villager', 'zombie_villager', 'cat', 'iron_golem', 'cow', 'pig', 'sheep',
]);function listNumber(list: { get(i: number): unknown } | undefined, index: number): number {
  const tag = list?.get(index) as { value?: unknown } | undefined;
  return typeof tag?.value === 'number' ? tag.value : 0;
}

/** Stable per-feature salt (FNV-1a) so each decor connector gets its own deterministic random. */
function hashName(name: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h | 0;
}

/**
 * Converts a template entity NBT compound into the compact chunk record the client spawns.
 * Mirrors StructureTemplate.placeEntities: world yaw = wrap(Rotation[0] + rotation * 90).
 */
export function structureEntityRecord(
  nbt: CompoundTag,
  x: number, y: number, z: number,
  rotation: number,
): SavedChunkEntity | null {
  const type = (nbt.getString('id') ?? '').replace(/^minecraft:/, '');
  if (!STRUCTURE_ENTITY_TYPES.has(type)) return null;
  const rotationList = nbt.getList('Rotation');
  const record: SavedChunkEntity = {
    type, x, y, z,
    yaw: wrapDegrees(listNumber(rotationList, 0) + rotation * 90),
    pitch: listNumber(rotationList, 1),
    vx: 0, vy: 0, vz: 0,
  };
  const health = nbt.getFloat('Health');
  if (health !== undefined && health > 0) record.health = health;

  const data: Record<string, unknown> = {};
  const age = nbt.getInt('Age');
  if (age !== undefined) data.age = age;
  if (type === 'villager') {
    const villagerData = nbt.getCompound('VillagerData');
    if (villagerData) {
      data.villagerType = (villagerData.getString('type') ?? 'minecraft:plains').replace(/^minecraft:/, '');
      data.profession = (villagerData.getString('profession') ?? 'minecraft:none').replace(/^minecraft:/, '');
      data.professionLevel = villagerData.getInt('level') ?? 1;
    }
  } else if (type === 'sheep') {
    const color = nbt.getByte('Color');
    if (color !== undefined) data.woolColor = color;
    const sheared = nbt.getByte('Sheared');
    if (sheared !== undefined) data.sheared = sheared !== 0;
  } else if (type === 'iron_golem') {
    const playerCreated = nbt.getByte('PlayerCreated');
    if (playerCreated !== undefined) data.playerCreated = playerCreated !== 0;
  }
  if (Object.keys(data).length > 0) record.data = data;
  return record;
}

/** Builds the JigsawData view over the full worldgen.json (typed as unknown at the boundary). */
export function extractJigsawData(worldgen: Record<string, unknown>): JigsawData {
  const data = worldgen as unknown as StructureWorldgenJson;
  const set = (data.structureSets ?? {})['minecraft:villages'] ?? null;
  const placementJson = set?.placement;
  const placement = {
    spacing: Number(placementJson?.spacing ?? 34),
    separation: Number(placementJson?.separation ?? 8),
    salt: Number(placementJson?.salt ?? 10387312),
    spreadType: placementJson?.spread_type ?? 'linear',
  };
  return { worldgen: data, structures: data.structures ?? {}, set, placement };
}
