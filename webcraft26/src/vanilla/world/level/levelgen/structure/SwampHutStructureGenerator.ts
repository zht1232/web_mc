// Swamp huts (net/minecraft/world/level/levelgen/structure/structures/SwampHutStructure +
// SwampHutPiece). This structure has no template NBT: the piece places its spruce shell
// procedurally, so the port mirrors the block calls of SwampHutPiece.postProcess with the
// vanilla orientation -> world transform (N/S/E/W), mirror (LEFT_RIGHT for S/W) and rotation
// (CLOCKWISE_90 for E/W). The floor is shifted to the average WORLD_SURFACE height of the
// 7x9 footprint, and a witch + cat are recorded as chunk entities.

import { MinecraftData } from '../../block/state/BlockState.js';
import type { LevelChunk } from '../../chunk/LevelChunk.js';
import type { ChunkBlockAccess } from '../ChunkBlockAccess.js';
import type { SavedChunkEntity } from '../../storage/SavedChunkEntity.js';
import { rotateProps, type BoundingBox } from './StructureTemplate.js';
import { RandomSpreadPlacement, StructureRandom } from './RandomSpreadPlacement.js';
import type { StructureJson, StructureSetJson, StructureWorldgenJson } from './jigsaw/JigsawPools.js';

const SWAMP_HUT_REACH = 2;
const WIDTH = 7;
const HEIGHT = 7;
const DEPTH = 9;

type Orientation = 0 | 1 | 2 | 3; // N, E, S, W (vanilla Plane.HORIZONTAL order)

export interface SwampHutLayout {
  originChunkX: number;
  originChunkZ: number;
  minX: number;
  minZ: number;
  y: number;
  orientation: Orientation;
  box: BoundingBox;
}

/** Direction.Plane.HORIZONTAL.getRandomDirection order: NORTH, EAST, SOUTH, WEST. */
const ORIENTATIONS: Orientation[] = [0, 1, 2, 3];

function mirrorProps(props: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { ...props };
  if (out.facing === 'east') out.facing = 'west';
  else if (out.facing === 'west') out.facing = 'east';
  if (out.shape === 'inner_left') out.shape = 'inner_right';
  else if (out.shape === 'inner_right') out.shape = 'inner_left';
  else if (out.shape === 'outer_left') out.shape = 'outer_right';
  else if (out.shape === 'outer_right') out.shape = 'outer_left';
  if (out.rotation !== undefined && /^\d+$/.test(out.rotation)) {
    out.rotation = String((16 - Number(out.rotation)) % 16);
  }
  return out;
}

export class SwampHutStructureGenerator {
  private readonly placement: RandomSpreadPlacement;
  private readonly set: StructureSetJson | null;
  private readonly structure: StructureJson | null;
  private readonly layouts = new Map<number, SwampHutLayout | null>();
  private readonly stateCache: Map<number, number>[] = [new Map(), new Map(), new Map(), new Map()];

  constructor(
    private readonly mc: MinecraftData,
    worldgen: StructureWorldgenJson,
    private readonly biomeTags: Record<string, string[]>,
    private readonly seed: bigint,
    private readonly minY: number,
    private readonly maxY: number,
    private readonly seaLevel: number,
    /** first free (WORLD_SURFACE_WG) height at x,z */
    private readonly firstFreeHeight: (x: number, z: number) => number,
    private readonly biomeAt: (x: number, y: number, z: number) => string,
  ) {
    this.set = worldgen.structureSets?.['minecraft:swamp_huts'] ?? null;
    this.structure = worldgen.structures?.['minecraft:swamp_hut'] ?? null;
    const p = this.set?.placement;
    this.placement = new RandomSpreadPlacement(
      Number(p?.spacing ?? 32), Number(p?.separation ?? 8), Number(p?.salt ?? 14357620),
    );
  }

  get enabled(): boolean {
    return !!this.set && !!this.structure;
  }

  private biomeAllowed(position: { x: number; y: number; z: number }): boolean {
    const tag = this.structure?.biomes ?? '';
    if (!tag) return true;
    const biome = this.biomeAt(position.x, position.y, position.z);
    if (tag.startsWith('#')) {
      const allowed = this.biomeTags[tag];
      return !allowed || allowed.includes(biome);
    }
    return tag === biome;
  }

  layoutFor(cx: number, cz: number): SwampHutLayout | null {
    const key = (cx + 32768) * 65536 + (cz + 32768);
    const cached = this.layouts.get(key);
    if (cached !== undefined) return cached;
    let layout: SwampHutLayout | null = null;
    if (this.enabled) {
      const random = new StructureRandom();
      const cells = this.placement.candidateCells(this.seed, cx, cz, SWAMP_HUT_REACH, random);
      if (cells.some((cell) => cell.x === cx && cell.z === cz)) layout = this.buildLayout(cx, cz);
    }
    if (this.layouts.size > 512) this.layouts.clear();
    this.layouts.set(key, layout);
    return layout;
  }

  private buildLayout(cx: number, cz: number): SwampHutLayout | null {
    const centerX = cx * 16 + 8;
    const centerZ = cz * 16 + 8;
    if (!this.biomeAllowed({ x: centerX, y: this.firstFreeHeight(centerX, centerZ), z: centerZ })) {
      return null;
    }
    const random = new StructureRandom();
    random.setLargeFeatureSeed(this.seed, cx, cz);
    const orientation = ORIENTATIONS[random.nextInt(4)];

    const minX = cx * 16;
    const minZ = cz * 16;
    const xSpan = orientation === 1 || orientation === 3 ? DEPTH : WIDTH;
    const zSpan = orientation === 1 || orientation === 3 ? WIDTH : DEPTH;
    const box: BoundingBox = {
      minX, minY: 64, minZ,
      maxX: minX + xSpan - 1, maxY: 64 + HEIGHT - 1, maxZ: minZ + zSpan - 1,
    };

    // ScatteredFeaturePiece.updateAverageGroundHeight over the footprint. WORLD_SURFACE treats
    // swamp water as a surface, so a column below sea level contributes seaLevel.
    let total = 0;
    let count = 0;
    for (let z = box.minZ; z <= box.maxZ; z++) {
      for (let x = box.minX; x <= box.maxX; x++) {
        total += Math.max(this.firstFreeHeight(x, z), this.seaLevel);
        count++;
      }
    }
    if (count === 0) return null;
    const y = Math.floor(total / count);
    box.minY = y;
    box.maxY = y + HEIGHT - 1;
    return { originChunkX: cx, originChunkZ: cz, minX, minZ, y, orientation, box };
  }

  private layoutsReaching(cx: number, cz: number): SwampHutLayout[] {
    const out: SwampHutLayout[] = [];
    const random = new StructureRandom();
    const cells = this.placement.candidateCells(this.seed, cx, cz, SWAMP_HUT_REACH, random);
    const seen = new Set<number>();
    for (const cell of cells) {
      const key = (cell.x + 32768) * 65536 + (cell.z + 32768);
      if (seen.has(key)) continue;
      seen.add(key);
      const layout = this.layoutFor(cell.x, cell.z);
      if (layout) out.push(layout);
    }
    return out;
  }

  generateInto(chunk: LevelChunk, access: ChunkBlockAccess): boolean {
    let wrote = false;
    const minChunkX = chunk.x * 16, maxChunkX = minChunkX + 15;
    const minChunkZ = chunk.z * 16, maxChunkZ = minChunkZ + 15;
    for (const layout of this.layoutsReaching(chunk.x, chunk.z)) {
      if (layout.box.maxX < minChunkX || layout.box.minX > maxChunkX
        || layout.box.maxZ < minChunkZ || layout.box.minZ > maxChunkZ
        || layout.box.maxY < this.minY || layout.box.minY >= this.maxY) continue;
      if (this.placeHut(layout, chunk, access)) wrote = true;
    }
    return wrote;
  }

  /** StructurePiece.getWorldX/getWorldZ for the four horizontal orientations. */
  private worldPos(layout: SwampHutLayout, lx: number, ly: number, lz: number): [number, number, number] {
    switch (layout.orientation) {
      case 0: return [layout.minX + lx, layout.y + ly, layout.minZ + DEPTH - 1 - lz]; // north
      case 1: return [layout.minX + lz, layout.y + ly, layout.minZ + lx]; // east
      case 2: return [layout.minX + lx, layout.y + ly, layout.minZ + lz]; // south
      default: return [layout.minX + DEPTH - 1 - lz, layout.y + ly, layout.minZ + lx]; // west
    }
  }

  private stateFor(base: number, orientation: Orientation): number {
    const cache = this.stateCache[orientation];
    const cached = cache.get(base);
    if (cached !== undefined) return cached;
    const name = this.mc.blockOf(base).name;
    const props: Record<string, string> = {};
    const meta = this.mc.blocks[this.mc.blockIdOf(base)];
    for (let i = 0; i < meta.props.length; i++) props[meta.props[i].name] = meta.props[i].values[this.mc.getPropIndex(base, i)];
    let rotated = base;
    try {
      const mirrored = orientation === 2 || orientation === 3 ? mirrorProps(props) : props;
      const finalProps = orientation === 1 || orientation === 3 ? rotateProps(mirrored, 1) : mirrored;
      rotated = this.mc.stateOf(name, finalProps);
    } catch {
      rotated = base;
    }
    cache.set(base, rotated);
    return rotated;
  }

  private placeHut(layout: SwampHutLayout, chunk: LevelChunk, access: ChunkBlockAccess): boolean {
    const minX = chunk.x * 16, maxX = minX + 15, minZ = chunk.z * 16, maxZ = minZ + 15;
    const states = {
      planks: this.mc.stateOf('spruce_planks'),
      log: this.mc.stateOf('oak_log'),
      fence: this.mc.stateOf('oak_fence'),
      air: 0,
      potted: this.mc.stateOf('potted_red_mushroom'),
      table: this.mc.stateOf('crafting_table'),
      cauldron: this.mc.stateOf('cauldron'),
      stairsN: this.mc.stateOf('spruce_stairs', { facing: 'north', half: 'bottom', shape: 'straight', waterlogged: 'false' }),
      stairsE: this.mc.stateOf('spruce_stairs', { facing: 'east', half: 'bottom', shape: 'straight', waterlogged: 'false' }),
      stairsW: this.mc.stateOf('spruce_stairs', { facing: 'west', half: 'bottom', shape: 'straight', waterlogged: 'false' }),
      stairsS: this.mc.stateOf('spruce_stairs', { facing: 'south', half: 'bottom', shape: 'straight', waterlogged: 'false' }),
      stairsNOuterRight: this.mc.stateOf('spruce_stairs', { facing: 'north', half: 'bottom', shape: 'outer_right', waterlogged: 'false' }),
      stairsNOuterLeft: this.mc.stateOf('spruce_stairs', { facing: 'north', half: 'bottom', shape: 'outer_left', waterlogged: 'false' }),
      stairsSOuterLeft: this.mc.stateOf('spruce_stairs', { facing: 'south', half: 'bottom', shape: 'outer_left', waterlogged: 'false' }),
      stairsSOuterRight: this.mc.stateOf('spruce_stairs', { facing: 'south', half: 'bottom', shape: 'outer_right', waterlogged: 'false' }),
    };
    let wrote = false;
    // Highest solid block per rotated footprint column, used to uncover the hut afterwards.
    const tops = new Map<number, number>();
    const place = (base: number, lx: number, ly: number, lz: number): void => {
      const [x, y, z] = this.worldPos(layout, lx, ly, lz);
      if (x < minX || x > maxX || z < minZ || z > maxZ || y < this.minY || y >= this.maxY) return;
      access.set(x, y, z, this.stateFor(base, layout.orientation));
      if (base !== states.air) {
        const key = lz * 16 + lx;
        const top = tops.get(key);
        if (top === undefined || y > top) tops.set(key, y);
      }
      wrote = true;
    };
    const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, base: number): void => {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          for (let z = z0; z <= z1; z++) place(base, x, y, z);
        }
      }
    };

    box(1, 1, 1, 5, 1, 7, states.planks);
    box(1, 4, 2, 5, 4, 7, states.planks);
    box(2, 1, 0, 4, 1, 0, states.planks);
    box(2, 2, 2, 3, 3, 2, states.planks);
    box(1, 2, 3, 1, 3, 6, states.planks);
    box(5, 2, 3, 5, 3, 6, states.planks);
    box(2, 2, 7, 4, 3, 7, states.planks);
    box(1, 0, 2, 1, 3, 2, states.log);
    box(5, 0, 2, 5, 3, 2, states.log);
    box(1, 0, 7, 1, 3, 7, states.log);
    box(5, 0, 7, 5, 3, 7, states.log);
    place(states.fence, 2, 3, 2);
    place(states.fence, 3, 3, 7);
    place(states.air, 1, 3, 4);
    place(states.air, 5, 3, 4);
    place(states.air, 5, 3, 5);
    place(states.potted, 1, 3, 5);
    place(states.table, 3, 2, 6);
    place(states.cauldron, 4, 2, 6);
    place(states.fence, 1, 2, 1);
    place(states.fence, 5, 2, 1);
    box(0, 4, 1, 6, 4, 1, states.stairsN);
    box(0, 4, 2, 0, 4, 7, states.stairsE);
    box(6, 4, 2, 6, 4, 7, states.stairsW);
    box(0, 4, 8, 6, 4, 8, states.stairsS);
    place(states.stairsNOuterRight, 0, 4, 1);
    place(states.stairsNOuterLeft, 6, 4, 1);
    place(states.stairsSOuterLeft, 0, 4, 8);
    place(states.stairsSOuterRight, 6, 4, 8);
    // Support columns down to the ground.
    for (const lz of [2, 7]) {
      for (const lx of [1, 5]) {
        let ly = -1;
        for (;;) {
          const [x, y, z] = this.worldPos(layout, lx, ly, lz);
          if (x < minX || x > maxX || z < minZ || z > maxZ || y <= this.minY + 1) break;
          const state = access.get(x, y, z);
          const name = this.mc.blocks[this.mc.stateBlock[state]].name;
          if (name !== 'air' && name !== 'water' && name !== 'cave_air') break;
          access.set(x, y, z, this.stateFor(states.log, layout.orientation));
          wrote = true;
          ly--;
        }
      }
    }

    // SwampHutPiece spawns a witch and a black cat at local (2,2,5).
    this.recordEntity(layout, chunk, 2, 2, 5, 'witch', 0);
    this.recordEntity(layout, chunk, 2, 2, 5, 'cat', 0);

    // Uncover: trim terrain that rises above the roof (average-height anchoring on a slope).
    for (const [key, top] of tops) {
      const lx = key % 16, lz = Math.floor(key / 16);
      const [x, , z] = this.worldPos(layout, lx, 0, lz);
      if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
      const terrainTop = this.firstFreeHeight(x, z) - 1;
      for (let y = top + 1; y <= terrainTop && y < this.maxY; y++) {
        if (access.get(x, y, z) !== 0) access.set(x, y, z, 0);
      }
    }
    return wrote;
  }

  private recordEntity(
    layout: SwampHutLayout, chunk: LevelChunk,
    lx: number, ly: number, lz: number, type: string, yaw: number,
  ): void {
    const [x, y, z] = this.worldPos(layout, lx, ly, lz);
    if (Math.floor(x) >> 4 !== chunk.x || Math.floor(z) >> 4 !== chunk.z) return;
    const record: SavedChunkEntity = {
      type, x: x + 0.5, y, z: z + 0.5, yaw, pitch: 0, vx: 0, vy: 0, vz: 0,
    };
    chunk.entities.push(record);
  }
}
