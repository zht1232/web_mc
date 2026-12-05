// Jungle temples (net/minecraft/world/level/levelgen/structure/structures/JungleTempleStructure +
// JungleTemplePiece). Procedural 12x15 cobblestone temple with a mossy/cobble selector,
// tripwire + dispenser traps, a hidden chest room with sticky pistons/levers and two chests.
// The block layout below follows JungleTemplePiece.postProcess line by line.

import { MinecraftData } from '../../block/state/BlockState.js';
import type { LevelChunk } from '../../chunk/LevelChunk.js';
import type { ChunkBlockAccess } from '../ChunkBlockAccess.js';
import { rotateProps } from './StructureTemplate.js';
import { RandomSpreadPlacement, StructureRandom } from './RandomSpreadPlacement.js';
import type { StructureJson, StructureSetJson, StructureWorldgenJson } from './jigsaw/JigsawPools.js';

const TEMPLE_REACH = 2;
const WIDTH = 12;
const DEPTH = 15;

type Orientation = 0 | 1 | 2 | 3; // N, E, S, W

export interface JungleTempleLayout {
  originChunkX: number;
  originChunkZ: number;
  minX: number;
  minZ: number;
  y: number;
  orientation: Orientation;
  stoneSeed: number;
}

/** BlockState.mirror(LEFT_RIGHT) for the states the temple uses. */
function mirrorProps(props: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { ...props };
  if (out.facing === 'east') out.facing = 'west';
  else if (out.facing === 'west') out.facing = 'east';
  if (out.east !== undefined || out.west !== undefined) {
    const east = out.east;
    out.east = out.west;
    out.west = east;
  }
  if (out.shape === 'inner_left') out.shape = 'inner_right';
  else if (out.shape === 'inner_right') out.shape = 'inner_left';
  else if (out.shape === 'outer_left') out.shape = 'outer_right';
  else if (out.shape === 'outer_right') out.shape = 'outer_left';
  return out;
}

export class JungleTempleStructureGenerator {
  private readonly set: StructureSetJson | null;
  private readonly structure: StructureJson | null;
  private readonly placement: RandomSpreadPlacement;
  private readonly layouts = new Map<number, JungleTempleLayout | null>();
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
    this.set = worldgen.structureSets?.['minecraft:jungle_temples'] ?? null;
    this.structure = worldgen.structures?.['minecraft:jungle_pyramid'] ?? null;
    const p = this.set?.placement;
    this.placement = new RandomSpreadPlacement(
      Number(p?.spacing ?? 32), Number(p?.separation ?? 8), Number(p?.salt ?? 14357619),
    );
  }

  get enabled(): boolean {
    return !!this.set && !!this.structure;
  }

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

  layoutFor(cx: number, cz: number): JungleTempleLayout | null {
    const key = (cx + 32768) * 65536 + (cz + 32768);
    const cached = this.layouts.get(key);
    if (cached !== undefined) return cached;
    let layout: JungleTempleLayout | null = null;
    if (this.enabled) {
      const random = new StructureRandom();
      const cells = this.placement.candidateCells(this.seed, cx, cz, TEMPLE_REACH, random);
      if (cells.some((cell) => cell.x === cx && cell.z === cz)) layout = this.buildLayout(cx, cz);
    }
    if (this.layouts.size > 512) this.layouts.clear();
    this.layouts.set(key, layout);
    return layout;
  }

  private buildLayout(cx: number, cz: number): JungleTempleLayout | null {
    const minX = cx * 16, minZ = cz * 16;
    let lowest = this.maxY;
    for (const [x, z] of [[minX, minZ], [minX + WIDTH - 1, minZ], [minX, minZ + DEPTH - 1], [minX + WIDTH - 1, minZ + DEPTH - 1]]) {
      lowest = Math.min(lowest, this.surfaceHeight(x, z));
    }
    if (lowest < this.seaLevel) return null;
    const centerX = minX + 8, centerZ = minZ + 8;
    if (!this.biomeAllowed({ x: centerX, y: this.surfaceHeight(centerX, centerZ), z: centerZ })) return null;

    const random = new StructureRandom();
    random.setLargeFeatureSeed(this.seed, cx, cz);
    const orientation = [0, 1, 2, 3][random.nextInt(4)] as Orientation;
    // updateAverageGroundHeight over the footprint (vanilla samples the chunk being placed;
    // a whole-footprint average keeps the temple level across chunk borders).
    let total = 0;
    for (let z = minZ; z < minZ + DEPTH; z++) {
      for (let x = minX; x < minX + WIDTH; x++) total += this.surfaceHeight(x, z);
    }
    const y = Math.floor(total / (WIDTH * DEPTH));
    return {
      originChunkX: cx, originChunkZ: cz, minX, minZ, y, orientation,
      stoneSeed: (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663) ^ 0x7e391) | 0,
    };
  }

  private layoutsReaching(cx: number, cz: number): JungleTempleLayout[] {
    const out: JungleTempleLayout[] = [];
    const random = new StructureRandom();
    const cells = this.placement.candidateCells(this.seed, cx, cz, TEMPLE_REACH, random);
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
      if (layout.minX > chunk.x * 16 + 15 || layout.minX + WIDTH - 1 < chunk.x * 16
        || layout.minZ > chunk.z * 16 + 15 || layout.minZ + DEPTH - 1 < chunk.z * 16) continue;
      if (this.placeTemple(layout, chunk, access)) wrote = true;
    }
    return wrote;
  }

  private worldPos(layout: JungleTempleLayout, lx: number, ly: number, lz: number): [number, number, number] {
    switch (layout.orientation) {
      case 0: return [layout.minX + lx, layout.y + ly, layout.minZ + DEPTH - 1 - lz];
      case 1: return [layout.minX + lz, layout.y + ly, layout.minZ + lx];
      case 2: return [layout.minX + lx, layout.y + ly, layout.minZ + lz];
      default: return [layout.minX + DEPTH - 1 - lz, layout.y + ly, layout.minZ + lx];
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

  private placeTemple(layout: JungleTempleLayout, chunk: LevelChunk, access: ChunkBlockAccess): boolean {
    const minX = chunk.x * 16, maxX = minX + 15, minZ = chunk.z * 16, maxZ = minZ + 15;
    const mc = this.mc;
    const S = (name: string, props?: Record<string, string>): number => {
      try { return mc.stateOf(name, props); } catch { return 0; }
    };
    const stoneRandom = new StructureRandom();
    stoneRandom.setSeed(BigInt(layout.stoneSeed));
    const cobble = S('cobblestone');
    const mossy = S('mossy_cobblestone');
    const stone = (): number => stoneRandom.nextFloat() < 0.4 ? cobble : mossy;
    const stairs = (facing: string): number => S('cobblestone_stairs', {
      facing, half: 'bottom', shape: 'straight', waterlogged: 'false',
    });
    const northStairs = stairs('north'), southStairs = stairs('south');
    const eastStairs = stairs('east'), westStairs = stairs('west');
    const redNS = S('redstone_wire', { north: 'side', south: 'side', east: 'none', west: 'none', power: '0' });
    const air = 0;
    let wrote = false;
    // Highest solid block per rotated footprint column, used to uncover the temple afterwards.
    const tops = new Map<number, number>();

    const place = (state: number, lx: number, ly: number, lz: number): void => {
      const [x, y, z] = this.worldPos(layout, lx, ly, lz);
      if (x < minX || x > maxX || z < minZ || z > maxZ || y < this.minY || y >= this.maxY) return;
      access.set(x, y, z, this.orientedState(state, layout.orientation));
      if (state !== air) {
        const key = lz * WIDTH + lx;
        const top = tops.get(key);
        if (top === undefined || y > top) tops.set(key, y);
      }
      wrote = true;
    };
    /** JungleTemplePiece.createChest: the main and hidden chests share chests/jungle_temple. */
    const chest = (state: number, lx: number, ly: number, lz: number): void => {
      place(state, lx, ly, lz);
      const [x, y, z] = this.worldPos(layout, lx, ly, lz);
      if (x < minX || x > maxX || z < minZ || z > maxZ || y < this.minY || y >= this.maxY) return;
      chunk.addBlockEntity(x & 15, y, z & 15, {
        type: 'minecraft:chest', data: { lootTable: 'minecraft:chests/jungle_temple', items: [] },
      });
    };
    const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, state: number): void => {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          for (let z = z0; z <= z1; z++) place(state, x, y, z);
        }
      }
    };
    const stoneBox = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void => {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          for (let z = z0; z <= z1; z++) place(stone(), x, y, z);
        }
      }
    };

    stoneBox(0, -4, 0, WIDTH - 1, 0, DEPTH - 1);
    stoneBox(2, 1, 2, 9, 2, 2);
    stoneBox(2, 1, 12, 9, 2, 12);
    stoneBox(2, 1, 3, 2, 2, 11);
    stoneBox(9, 1, 3, 9, 2, 11);
    stoneBox(1, 3, 1, 10, 6, 1);
    stoneBox(1, 3, 13, 10, 6, 13);
    stoneBox(1, 3, 2, 1, 6, 12);
    stoneBox(10, 3, 2, 10, 6, 12);
    stoneBox(2, 3, 2, 9, 3, 12);
    stoneBox(2, 6, 2, 9, 6, 12);
    stoneBox(3, 7, 3, 8, 7, 11);
    stoneBox(4, 8, 4, 7, 8, 10);
    box(3, 1, 3, 8, 2, 11, air);
    box(4, 3, 6, 7, 3, 9, air);
    box(2, 4, 2, 9, 5, 12, air);
    box(4, 6, 5, 7, 6, 9, air);
    box(5, 7, 6, 6, 7, 8, air);
    box(5, 1, 2, 6, 2, 2, air);
    box(5, 2, 12, 6, 2, 12, air);
    box(5, 5, 1, 6, 5, 1, air);
    box(5, 5, 13, 6, 5, 13, air);
    place(air, 1, 5, 5); place(air, 10, 5, 5); place(air, 1, 5, 9); place(air, 10, 5, 9);

    for (const z of [0, 14]) {
      stoneBox(2, 4, z, 2, 5, z); stoneBox(4, 4, z, 4, 5, z);
      stoneBox(7, 4, z, 7, 5, z); stoneBox(9, 4, z, 9, 5, z);
    }
    stoneBox(5, 6, 0, 6, 6, 0);
    for (const x of [0, 11]) {
      for (let z = 2; z <= 12; z += 2) stoneBox(x, 4, z, x, 5, z);
      stoneBox(x, 6, 5, x, 6, 5); stoneBox(x, 6, 9, x, 6, 9);
    }
    stoneBox(2, 7, 2, 2, 9, 2); stoneBox(9, 7, 2, 9, 9, 2);
    stoneBox(2, 7, 12, 2, 9, 12); stoneBox(9, 7, 12, 9, 9, 12);
    stoneBox(4, 9, 4, 4, 9, 4); stoneBox(7, 9, 4, 7, 9, 4);
    stoneBox(4, 9, 10, 4, 9, 10); stoneBox(7, 9, 10, 7, 9, 10);
    stoneBox(5, 9, 7, 6, 9, 7);
    place(northStairs, 5, 9, 6); place(northStairs, 6, 9, 6);
    place(southStairs, 5, 9, 8); place(southStairs, 6, 9, 8);
    for (const x of [4, 5, 6, 7]) place(northStairs, x, 0, 0);
    place(northStairs, 4, 1, 8); place(northStairs, 4, 2, 9); place(northStairs, 4, 3, 10);
    place(northStairs, 7, 1, 8); place(northStairs, 7, 2, 9); place(northStairs, 7, 3, 10);
    stoneBox(4, 1, 9, 4, 1, 9); stoneBox(7, 1, 9, 7, 1, 9);
    stoneBox(4, 1, 10, 7, 2, 10);
    stoneBox(5, 4, 5, 6, 4, 5);
    place(eastStairs, 4, 4, 5); place(westStairs, 7, 4, 5);
    for (let i = 0; i < 4; i++) {
      place(southStairs, 5, -i, 6 + i);
      place(southStairs, 6, -i, 6 + i);
      box(5, -i, 7 + i, 6, -i, 9 + i, air);
    }
    box(1, -3, 12, 10, -1, 13, air);
    box(1, -3, 1, 3, -1, 13, air);
    box(1, -3, 1, 9, -1, 5, air);
    for (let z = 1; z <= 13; z += 2) stoneBox(1, -3, z, 1, -2, z);
    for (let z = 2; z <= 12; z += 2) stoneBox(1, -1, z, 3, -1, z);
    stoneBox(2, -2, 1, 5, -2, 1);
    stoneBox(7, -2, 1, 9, -2, 1);
    stoneBox(6, -3, 1, 6, -3, 1);
    stoneBox(6, -1, 1, 6, -1, 1);
    place(S('tripwire_hook', { facing: 'east', attached: 'true' }), 1, -3, 8);
    place(S('tripwire_hook', { facing: 'west', attached: 'true' }), 4, -3, 8);
    place(S('tripwire', { east: 'true', west: 'true', north: 'false', south: 'false', attached: 'true' }), 2, -3, 8);
    place(S('tripwire', { east: 'true', west: 'true', north: 'false', south: 'false', attached: 'true' }), 3, -3, 8);
    for (const z of [7, 6, 5, 4, 3, 2]) place(redNS, 5, -3, z);
    place(S('redstone_wire', { north: 'side', west: 'side', east: 'none', south: 'none', power: '0' }), 5, -3, 1);
    place(S('redstone_wire', { east: 'side', west: 'side', north: 'none', south: 'none', power: '0' }), 4, -3, 1);
    place(mossy, 3, -3, 1);
    place(S('dispenser', { facing: 'north' }), 3, -2, 1);
    place(S('vine', { south: 'true', east: 'false', north: 'false', west: 'false', up: 'false' }), 3, -2, 2);
    place(S('tripwire_hook', { facing: 'north', attached: 'true' }), 7, -3, 1);
    place(S('tripwire_hook', { facing: 'south', attached: 'true' }), 7, -3, 5);
    for (const z of [2, 3, 4]) {
      place(S('tripwire', { north: 'true', south: 'true', east: 'false', west: 'false', attached: 'true' }), 7, -3, z);
    }
    place(S('redstone_wire', { east: 'side', west: 'side', north: 'none', south: 'none', power: '0' }), 8, -3, 6);
    place(S('redstone_wire', { west: 'side', south: 'side', north: 'none', east: 'none', power: '0' }), 9, -3, 6);
    place(S('redstone_wire', { north: 'side', south: 'up', east: 'none', west: 'none', power: '0' }), 9, -3, 5);
    place(mossy, 9, -3, 4); place(redNS, 9, -2, 4);
    place(S('dispenser', { facing: 'west' }), 9, -2, 3);
    place(S('vine', { east: 'true', south: 'false', north: 'false', west: 'false', up: 'false' }), 8, -1, 3);
    place(S('vine', { east: 'true', south: 'false', north: 'false', west: 'false', up: 'false' }), 8, -2, 3);
    chest(S('chest', { facing: 'north', type: 'single', waterlogged: 'false' }), 8, -3, 3);
    place(mossy, 9, -3, 2); place(mossy, 8, -3, 1);
    place(mossy, 4, -3, 5); place(mossy, 5, -2, 5); place(mossy, 5, -1, 5);
    place(mossy, 6, -3, 5); place(mossy, 7, -2, 5); place(mossy, 7, -1, 5);
    place(mossy, 8, -3, 5);
    stoneBox(9, -1, 1, 9, -1, 5);
    box(8, -3, 8, 10, -1, 10, air);
    place(S('chiseled_stone_bricks'), 8, -2, 11);
    place(S('chiseled_stone_bricks'), 9, -2, 11);
    place(S('chiseled_stone_bricks'), 10, -2, 11);
    const lever = S('lever', { facing: 'north', face: 'wall', powered: 'false' });
    place(lever, 8, -2, 12); place(lever, 9, -2, 12); place(lever, 10, -2, 12);
    stoneBox(8, -3, 8, 8, -3, 10);
    stoneBox(10, -3, 8, 10, -3, 10);
    place(mossy, 10, -2, 9);
    place(redNS, 8, -2, 9); place(redNS, 8, -2, 10);
    place(S('redstone_wire', { north: 'side', south: 'side', east: 'side', west: 'side', power: '0' }), 10, -1, 9);
    place(S('sticky_piston', { facing: 'up' }), 9, -2, 8);
    place(S('sticky_piston', { facing: 'west' }), 10, -2, 8);
    place(S('sticky_piston', { facing: 'west' }), 10, -1, 8);
    place(S('repeater', { facing: 'north', delay: '1', locked: 'false', powered: 'false' }), 10, -2, 10);
    chest(S('chest', { facing: 'north', type: 'single', waterlogged: 'false' }), 9, -3, 10);

    // Uncover: trim terrain that rises above the temple (average-height anchoring puts the
    // uphill side of a slope over the walls/roof).
    for (const [key, top] of tops) {
      const lx = key % WIDTH, lz = Math.floor(key / WIDTH);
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
