// Desert pyramids (net/minecraft/world/level/levelgen/structure/structures/DesertPyramidStructure
// + DesertPyramidPiece). Single procedural piece: 21x21 sandstone pyramid with a treasure room,
// TNT trap and a cellar reached by stairs. The block layout below follows
// DesertPyramidPiece.postProcess line by line (orientation N/E/S/W with the vanilla mirror/
// rotation transform), the piece is anchored to the lowest ground height of its footprint and
// the cellar sand is partially replaced by suspicious sand (archaeology loot is not ported).

import { MinecraftData } from '../../block/state/BlockState.js';
import type { LevelChunk } from '../../chunk/LevelChunk.js';
import type { ChunkBlockAccess } from '../ChunkBlockAccess.js';
import { rotateProps, rotateState, type BoundingBox } from './StructureTemplate.js';
import { RandomSpreadPlacement, StructureRandom } from './RandomSpreadPlacement.js';
import type { StructureJson, StructureSetJson, StructureWorldgenJson } from './jigsaw/JigsawPools.js';

const PYRAMID_REACH = 2;
const SIDE = 21;

type Orientation = 0 | 1 | 2 | 3; // N, E, S, W

export interface DesertPyramidLayout {
  originChunkX: number;
  originChunkZ: number;
  minX: number;
  minZ: number;
  y: number;
  orientation: Orientation;
  box: BoundingBox;
  roofSeed: number;
  sandSeed: number;
}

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

export class DesertPyramidStructureGenerator {
  private readonly set: StructureSetJson | null;
  private readonly structure: StructureJson | null;
  private readonly placement: RandomSpreadPlacement;
  private readonly layouts = new Map<number, DesertPyramidLayout | null>();
  private readonly stateCache = new Map<number, Int32Array>();
  private readonly orientationCache: Map<number, number>[] = [new Map(), new Map(), new Map(), new Map()];
  private readonly heightMemo = new Map<number, number>();

  constructor(
    private readonly mc: MinecraftData,
    worldgen: StructureWorldgenJson,
    private readonly biomeTags: Record<string, string[]>,
    private readonly seed: bigint,
    private readonly minY: number,
    private readonly maxY: number,
    private readonly seaLevel: number,
    private readonly firstFreeHeight: (x: number, z: number) => number,
    private readonly biomeAt: (x: number, y: number, z: number) => string,
  ) {
    this.set = worldgen.structureSets?.['minecraft:desert_pyramids'] ?? null;
    this.structure = worldgen.structures?.['minecraft:desert_pyramid'] ?? null;
    const p = this.set?.placement;
    this.placement = new RandomSpreadPlacement(
      Number(p?.spacing ?? 32), Number(p?.separation ?? 8), Number(p?.salt ?? 14357617),
    );
  }

  get enabled(): boolean {
    return !!this.set && !!this.structure;
  }

  /** Memoised WORLD_SURFACE query: one village/pyramid attempts many overlapping columns. */
  private surfaceHeight(x: number, z: number): number {
    const key = (x + 33554432) * 67108864 + (z + 33554432);
    let value = this.heightMemo.get(key);
    if (value === undefined) {
      value = this.firstFreeHeight(x, z);
      this.heightMemo.set(key, value);
      if (this.heightMemo.size > 65536) this.heightMemo.clear();
    }
    return value;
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

  layoutFor(cx: number, cz: number): DesertPyramidLayout | null {
    const key = (cx + 32768) * 65536 + (cz + 32768);
    const cached = this.layouts.get(key);
    if (cached !== undefined) return cached;
    let layout: DesertPyramidLayout | null = null;
    if (this.enabled) {
      const random = new StructureRandom();
      const cells = this.placement.candidateCells(this.seed, cx, cz, PYRAMID_REACH, random);
      if (cells.some((cell) => cell.x === cx && cell.z === cz)) layout = this.buildLayout(cx, cz);
    }
    if (this.layouts.size > 512) this.layouts.clear();
    this.layouts.set(key, layout);
    return layout;
  }

  private buildLayout(cx: number, cz: number): DesertPyramidLayout | null {
    const minX = cx * 16, minZ = cz * 16;
    // SinglePieceStructure: the four corners of the 21x21 footprint must be at/above sea level.
    let lowest = this.maxY;
    for (const [x, z] of [[minX, minZ], [minX + SIDE - 1, minZ], [minX, minZ + SIDE - 1], [minX + SIDE - 1, minZ + SIDE - 1]]) {
      lowest = Math.min(lowest, this.surfaceHeight(x, z));
    }
    if (lowest < this.seaLevel) return null;
    const centerX = minX + 8, centerZ = minZ + 8;
    if (!this.biomeAllowed({ x: centerX, y: this.surfaceHeight(centerX, centerZ), z: centerZ })) return null;

    const random = new StructureRandom();
    random.setLargeFeatureSeed(this.seed, cx, cz);
    const orientation = [0, 1, 2, 3][random.nextInt(4)] as Orientation;
    // updateHeightPositionToLowestGroundHeight: min MOTION_BLOCKING height over the footprint,
    // offset by -nextInt(3).
    let y = this.maxY;
    for (let z = minZ; z < minZ + SIDE; z++) {
      for (let x = minX; x < minX + SIDE; x++) y = Math.min(y, this.surfaceHeight(x, z));
    }
    y -= random.nextInt(3);
    const box: BoundingBox = {
      minX, minY: y, minZ, maxX: minX + SIDE - 1, maxY: y + 14, maxZ: minZ + SIDE - 1,
    };
    const roofSeed = (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663) ^ 0x5eed) | 0;
    return {
      originChunkX: cx, originChunkZ: cz, minX, minZ, y, orientation, box,
      roofSeed, sandSeed: (Math.imul(cx, 83492791) ^ Math.imul(cz, 524287)) | 0,
    };
  }

  private layoutsReaching(cx: number, cz: number): DesertPyramidLayout[] {
    const out: DesertPyramidLayout[] = [];
    const random = new StructureRandom();
    const cells = this.placement.candidateCells(this.seed, cx, cz, PYRAMID_REACH, random);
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
    for (const layout of this.layoutsReaching(chunk.x, chunk.z)) {
      if (layout.box.maxX < chunk.x * 16 || layout.box.minX > chunk.x * 16 + 15
        || layout.box.maxZ < chunk.z * 16 || layout.box.minZ > chunk.z * 16 + 15) continue;
      if (this.placePyramid(layout, chunk, access)) wrote = true;
    }
    return wrote;
  }

  private worldPos(layout: DesertPyramidLayout, lx: number, ly: number, lz: number): [number, number, number] {
    switch (layout.orientation) {
      case 0: return [layout.minX + lx, layout.y + ly, layout.minZ + SIDE - 1 - lz];
      case 1: return [layout.minX + lz, layout.y + ly, layout.minZ + lx];
      case 2: return [layout.minX + lx, layout.y + ly, layout.minZ + lz];
      default: return [layout.minX + SIDE - 1 - lz, layout.y + ly, layout.minZ + lx];
    }
  }

  private orientedState(base: number, orientation: Orientation): number {
    const cache = this.orientationCache[orientation];
    const cached = cache.get(base);
    if (cached !== undefined) return cached;
    let out = base;
    try {
      const name = this.mc.blockOf(base).name;
      const meta = this.mc.blocks[this.mc.blockIdOf(base)];
      const props: Record<string, string> = {};
      for (let i = 0; i < meta.props.length; i++) {
        props[meta.props[i].name] = meta.props[i].values[this.mc.getPropIndex(base, i)];
      }
      const mirrored = orientation === 2 || orientation === 3 ? mirrorProps(props) : props;
      const finalProps = orientation === 1 || orientation === 3 ? rotateProps(mirrored, 1) : mirrored;
      out = this.mc.stateOf(name, finalProps);
    } catch { out = base; }
    cache.set(base, out);
    return out;
  }

  private placePyramid(layout: DesertPyramidLayout, chunk: LevelChunk, access: ChunkBlockAccess): boolean {
    const minX = chunk.x * 16, maxX = minX + 15, minZ = chunk.z * 16, maxZ = minZ + 15;
    const mc = this.mc;
    const S = (name: string, props?: Record<string, string>): number => {
      try { return mc.stateOf(name, props); } catch { return 0; }
    };
    const sandstone = S('sandstone');
    const cut = S('cut_sandstone');
    const chiseled = S('chiseled_sandstone');
    const sand = S('sand');
    const air = 0;
    const sandstoneSlab = S('sandstone_slab');
    const pressurePlate = S('stone_pressure_plate');
    const tnt = S('tnt');
    const orange = S('orange_terracotta');
    const blue = S('blue_terracotta');
    const stair = (facing: string): number => S('sandstone_stairs', {
      facing, half: 'bottom', shape: 'straight', waterlogged: 'false',
    });
    const northStairs = stair('north');
    const southStairs = stair('south');
    const eastStairs = stair('east');
    const westStairs = stair('west');
    const ccwStairs = rotateState(mc, this.stateCache, northStairs, 3); // stairs.rotate(CCW90)
    const roofRandom = new StructureRandom();
    roofRandom.setSeed(BigInt(layout.roofSeed));
    const sandRandom = new StructureRandom();
    sandRandom.setSeed(BigInt(layout.sandSeed));
    let suspicious = 0;
    let wrote = false;
    // Highest solid block per rotated footprint column, used to uncover the pyramid afterwards.
    const tops = new Map<number, number>();

    const place = (state: number, lx: number, ly: number, lz: number): void => {
      const [x, y, z] = this.worldPos(layout, lx, ly, lz);
      if (x < minX || x > maxX || z < minZ || z > maxZ || y < this.minY || y >= this.maxY) return;
      access.set(x, y, z, this.orientedState(state, layout.orientation));
      if (state !== air) {
        const key = lz * SIDE + lx;
        const top = tops.get(key);
        if (top === undefined || y > top) tops.set(key, y);
      }
      wrote = true;
    };
    /** DesertPyramidPiece.createChest: all four treasure-room chests use chests/desert_pyramid. */
    const chest = (state: number, lx: number, ly: number, lz: number): void => {
      place(state, lx, ly, lz);
      const [x, y, z] = this.worldPos(layout, lx, ly, lz);
      if (x < minX || x > maxX || z < minZ || z > maxZ || y < this.minY || y >= this.maxY) return;
      chunk.addBlockEntity(x & 15, y, z & 15, {
        type: 'minecraft:chest', data: { lootTable: 'minecraft:chests/desert_pyramid', items: [] },
      });
    };
    const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, state: number, skipAir = false): void => {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          for (let z = z0; z <= z1; z++) {
            if (skipAir) {
              const [wx, wy, wz] = this.worldPos(layout, x, y, z);
              if (wx < minX || wx > maxX || wz < minZ || wz > maxZ) continue;
              if (access.get(wx, wy, wz) === 0) continue;
            }
            place(state, x, y, z);
          }
        }
      }
    };
    const placeSand = (lx: number, ly: number, lz: number): void => {
      // DesertPyramidStructure.afterPlace turns 5..8 of these into suspicious sand; use a
      // deterministic sampling here (archaeology loot is not ported).
      const state = (suspicious++ % 7 === 3) ? S('suspicious_sand') : sand;
      place(state, lx, ly, lz);
    };
    const collapsedRoof = (x0: number, y: number, z0: number, x1: number, z1: number): void => {
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          place(roofRandom.nextFloat() < 0.33 ? sandstone : sand, x, y, z);
        }
      }
    };

    // Main pyramid body.
    box(0, -4, 0, SIDE - 1, 0, SIDE - 1, sandstone);
    for (let pos = 1; pos <= 9; pos++) {
      box(pos, pos, pos, SIDE - 1 - pos, pos, SIDE - 1 - pos, sandstone);
      box(pos + 1, pos, pos + 1, SIDE - 2 - pos, pos, SIDE - 2 - pos, air);
    }
    for (let x = 0; x < SIDE; x++) {
      for (let z = 0; z < SIDE; z++) {
        let ly = -5;
        for (;;) {
          const [wx, wy, wz] = this.worldPos(layout, x, ly, z);
          if (wx < minX || wx > maxX || wz < minZ || wz > maxZ || wy <= this.minY + 1) break;
          if (access.get(wx, wy, wz) !== 0) break;
          place(sandstone, x, ly, z);
          ly--;
        }
      }
    }

    box(0, 0, 0, 4, 9, 4, air);
    box(1, 10, 1, 3, 10, 3, sandstone);
    place(northStairs, 2, 10, 0);
    place(southStairs, 2, 10, 4);
    place(eastStairs, 0, 10, 2);
    place(westStairs, 4, 10, 2);
    box(SIDE - 5, 0, 0, SIDE - 1, 9, 4, air);
    box(SIDE - 4, 10, 1, SIDE - 2, 10, 3, sandstone);
    place(northStairs, SIDE - 3, 10, 0);
    place(southStairs, SIDE - 3, 10, 4);
    place(eastStairs, SIDE - 5, 10, 2);
    place(westStairs, SIDE - 1, 10, 2);
    box(8, 0, 0, 12, 4, 4, air);
    box(9, 1, 0, 11, 3, 4, air);
    place(cut, 9, 1, 1); place(cut, 9, 2, 1); place(cut, 9, 3, 1);
    place(cut, 10, 3, 1); place(cut, 11, 3, 1); place(cut, 11, 2, 1); place(cut, 11, 1, 1);
    box(4, 1, 1, 8, 3, 3, air);
    box(4, 1, 2, 8, 2, 2, air);
    box(12, 1, 1, 16, 3, 3, air);
    box(12, 1, 2, 16, 2, 2, air);
    box(5, 4, 5, SIDE - 6, 4, SIDE - 6, sandstone);
    box(9, 4, 9, 11, 4, 11, air);
    box(8, 1, 8, 8, 3, 8, cut);
    box(12, 1, 8, 12, 3, 8, cut);
    box(8, 1, 12, 8, 3, 12, cut);
    box(12, 1, 12, 12, 3, 12, cut);
    box(1, 1, 5, 4, 4, 11, sandstone);
    box(SIDE - 5, 1, 5, SIDE - 2, 4, 11, sandstone);
    box(6, 7, 9, 6, 7, 11, sandstone);
    box(SIDE - 7, 7, 9, SIDE - 7, 7, 11, sandstone);
    box(5, 5, 9, 5, 7, 11, cut);
    box(SIDE - 6, 5, 9, SIDE - 6, 7, 11, cut);
    place(air, 5, 5, 10); place(air, 5, 6, 10); place(air, 6, 6, 10);
    place(air, SIDE - 6, 5, 10); place(air, SIDE - 6, 6, 10); place(air, SIDE - 7, 6, 10);
    box(2, 4, 4, 2, 6, 4, air);
    box(SIDE - 3, 4, 4, SIDE - 3, 6, 4, air);
    place(northStairs, 2, 4, 5); place(northStairs, 2, 3, 4);
    place(northStairs, SIDE - 3, 4, 5); place(northStairs, SIDE - 3, 3, 4);
    box(1, 1, 3, 2, 2, 3, sandstone);
    box(SIDE - 3, 1, 3, SIDE - 2, 2, 3, sandstone);
    place(sandstone, 1, 1, 2); place(sandstone, SIDE - 2, 1, 2);
    place(sandstoneSlab, 1, 2, 2); place(sandstoneSlab, SIDE - 2, 2, 2);
    place(westStairs, 2, 1, 2); place(eastStairs, SIDE - 3, 1, 2);
    box(4, 3, 5, 4, 3, 17, sandstone);
    box(SIDE - 5, 3, 5, SIDE - 5, 3, 17, sandstone);
    box(3, 1, 5, 4, 2, 16, air);
    box(SIDE - 6, 1, 5, SIDE - 5, 2, 16, air);
    for (let z = 5; z <= 17; z += 2) {
      place(cut, 4, 1, z); place(chiseled, 4, 2, z);
      place(cut, SIDE - 5, 1, z); place(chiseled, SIDE - 5, 2, z);
    }

    // Orange/blue terracotta decoration and parapets.
    for (const [x, z] of [[10, 7], [10, 8], [9, 9], [11, 9], [8, 10], [12, 10], [7, 10], [13, 10],
      [9, 11], [11, 11], [10, 12], [10, 13]]) place(orange, x, 0, z);
    place(blue, 10, 0, 10);
    for (let x = 0; x <= SIDE - 1; x += SIDE - 1) {
      for (const [y, z, s] of [[2, 1, cut], [2, 2, orange], [2, 3, cut], [3, 1, cut], [3, 2, orange],
        [3, 3, cut], [4, 1, orange], [4, 2, chiseled], [4, 3, orange], [5, 1, cut], [5, 2, orange],
        [5, 3, cut], [6, 1, orange], [6, 2, chiseled], [6, 3, orange], [7, 1, orange], [7, 2, orange],
        [7, 3, orange], [8, 1, cut], [8, 2, cut], [8, 3, cut]] as [number, number, number][]) {
        place(s, x, y, z);
      }
    }
    for (let x = 2; x <= SIDE - 3; x += SIDE - 3 - 2) {
      for (const [dx, y, s] of [[-1, 2, cut], [0, 2, orange], [1, 2, cut], [-1, 3, cut], [0, 3, orange],
        [1, 3, cut], [-1, 4, orange], [0, 4, chiseled], [1, 4, orange], [-1, 5, cut], [0, 5, orange],
        [1, 5, cut], [-1, 6, orange], [0, 6, chiseled], [1, 6, orange], [-1, 7, orange], [0, 7, orange],
        [1, 7, orange], [-1, 8, cut], [0, 8, cut], [1, 8, cut]] as [number, number, number][]) {
        place(s, x + dx, y, 0);
      }
    }
    box(8, 4, 0, 12, 6, 0, cut);
    place(air, 8, 6, 0); place(air, 12, 6, 0);
    place(orange, 9, 5, 0); place(chiseled, 10, 5, 0); place(orange, 11, 5, 0);

    // Treasure room (below the pyramid).
    box(8, -14, 8, 12, -11, 12, cut);
    box(8, -10, 8, 12, -10, 12, chiseled);
    box(8, -9, 8, 12, -9, 12, cut);
    box(8, -8, 8, 12, -1, 12, sandstone);
    box(9, -11, 9, 11, -1, 11, air);
    place(pressurePlate, 10, -11, 10);
    for (let x = 9; x <= 11; x++) {
      for (let z = 9; z <= 11; z++) {
        if (x === 10 && z === 10) continue;
        place(tnt, x, -13, z);
      }
    }
    for (const [x, z, wall] of [[8, 10, 'west'], [12, 10, 'east'], [10, 8, 'north'], [10, 12, 'south']] as [number, number, string][]) {
      place(air, x, -11, z); place(air, x, -10, z);
      const wx = wall === 'west' ? 7 : wall === 'east' ? 13 : x;
      const wz = wall === 'north' ? 7 : wall === 'south' ? 13 : z;
      place(chiseled, wx, -10, wz); place(cut, wx, -11, wz);
    }
    // Four treasure chests.
    for (const [dx, dz, facing] of [[0, -2, 'south'], [2, 0, 'west'], [0, 2, 'north'], [-2, 0, 'east']] as [number, number, string][]) {
      chest(S('chest', { facing, type: 'single', waterlogged: 'false' }), 10 + dx, -11, 10 + dz);
    }

    // Cellar (stairs + sand-filled room with a collapsed roof).
    const roomX = 16, roomY = -4, roomZ = 13;
    place(ccwStairs, 13, -1, 17); place(ccwStairs, 14, -2, 17); place(ccwStairs, 15, -3, 17);
    const variant = sandRandom.nextBoolean();
    for (let i = 0; i < 5; i++) place(sand, roomX - 4 + i, roomY + 4, roomZ + 4);
    place(sand, roomX - 2, roomY + 3, roomZ + 4);
    place(variant ? sand : sandstone, roomX - 1, roomY + 3, roomZ + 4);
    place(!variant ? sand : sandstone, roomX, roomY + 3, roomZ + 4);
    place(sand, roomX - 1, roomY + 2, roomZ + 4);
    place(sandstone, roomX, roomY + 2, roomZ + 4);
    place(sand, roomX, roomY + 1, roomZ + 4);
    box(roomX - 3, roomY + 1, roomZ - 3, roomX - 3, roomY + 1, roomZ + 2, cut, true);
    box(roomX + 3, roomY + 1, roomZ - 3, roomX + 3, roomY + 1, roomZ + 2, cut, true);
    box(roomX - 3, roomY + 1, roomZ - 3, roomX + 3, roomY + 1, roomZ - 2, cut, true);
    box(roomX - 3, roomY + 1, roomZ + 3, roomX + 3, roomY + 1, roomZ + 3, cut, true);
    box(roomX - 3, roomY + 2, roomZ - 3, roomX - 3, roomY + 2, roomZ + 2, chiseled, true);
    box(roomX + 3, roomY + 2, roomZ - 3, roomX + 3, roomY + 2, roomZ + 2, chiseled, true);
    box(roomX - 3, roomY + 2, roomZ - 3, roomX + 3, roomY + 2, roomZ - 2, chiseled, true);
    box(roomX - 3, roomY + 2, roomZ + 3, roomX + 3, roomY + 2, roomZ + 3, chiseled, true);
    box(roomX - 3, -1, roomZ - 3, roomX - 3, -1, roomZ + 2, cut, true);
    box(roomX + 3, -1, roomZ - 3, roomX + 3, -1, roomZ + 2, cut, true);
    box(roomX - 3, -1, roomZ - 3, roomX + 3, -1, roomZ - 2, cut, true);
    box(roomX - 3, -1, roomZ + 3, roomX + 3, -1, roomZ + 3, cut, true);
    for (let y = roomY + 1; y <= roomY + 3; y++) {
      for (let x = roomX - 2; x <= roomX + 2; x++) {
        for (let z = roomZ - 2; z <= roomZ + 2; z++) placeSand(x, y, z);
      }
    }
    collapsedRoof(roomX - 2, roomY + 4, roomZ - 2, roomX + 2, roomZ + 2);
    place(blue, roomX, roomY, roomZ);
    for (const [dx, dz] of [[1, -1], [1, 1], [-1, -1], [-1, 1], [2, 0], [-2, 0], [0, 2], [0, -2], [3, 0], [-3, 0]]) {
      place(orange, roomX + dx, roomY, roomZ + dz);
    }
    placeSand(roomX + 3, roomY + 1, roomZ); placeSand(roomX + 3, roomY + 2, roomZ);
    place(cut, roomX + 4, roomY + 1, roomZ); place(chiseled, roomX + 4, roomY + 2, roomZ);
    placeSand(roomX - 3, roomY + 1, roomZ); placeSand(roomX - 3, roomY + 2, roomZ);
    place(cut, roomX - 4, roomY + 1, roomZ); place(chiseled, roomX - 4, roomY + 2, roomZ);
    placeSand(roomX, roomY + 1, roomZ + 3); placeSand(roomX, roomY + 2, roomZ + 3);
    placeSand(roomX, roomY + 1, roomZ - 3); placeSand(roomX, roomY + 2, roomZ - 3);
    place(cut, roomX, roomY + 1, roomZ - 4); place(chiseled, roomX, -2, roomZ - 4);

    // Uncover: the pyramid is anchored to the lowest ground of its footprint, so a dune can
    // bury everything but the apex. Carve the terrain above each column's pyramid top so the
    // whole stepped profile stays visible (the surrounding dune becomes a stepped pit).
    for (const [key, top] of tops) {
      const lx = key % SIDE, lz = Math.floor(key / SIDE);
      const [x, , z] = this.worldPos(layout, lx, 0, lz);
      if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
      const terrainTop = this.firstFreeHeight(x, z) - 1;
      for (let y = top + 1; y <= terrainTop && y < this.maxY; y++) {
        if (access.get(x, y, z) !== 0) access.set(x, y, z, 0);
      }
    }
    return wrote;
  }
}
