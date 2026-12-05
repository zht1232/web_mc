// Ocean ruins (net/minecraft/world/level/levelgen/structure/structures/OceanRuinStructure +
// OceanRuinPieces). The structure set picks cold/warm ruins; a large ruin (30%) may spawn a
// 4-8 piece cluster around the main piece. Each piece is a template placed at the OCEAN_FLOOR
// with a per-block BlockRotProcessor integrity check, air/structure blocks ignored.

import { MinecraftData } from '../../block/state/BlockState.js';
import type { LevelChunk } from '../../chunk/LevelChunk.js';
import type { ChunkBlockAccess } from '../ChunkBlockAccess.js';
import { rotateState, StructureTemplate } from './StructureTemplate.js';
import { RandomSpreadPlacement, StructureRandom } from './RandomSpreadPlacement.js';
import { positionSeed } from './jigsaw/Processors.js';
import { LegacyRandomSource } from '../../../../core/Random.js';
import type { StructureJson, StructureSetJson, StructureWorldgenJson } from './jigsaw/JigsawPools.js';

const RUIN_REACH = 3;
const WARM_RUINS = ['warm_1', 'warm_2', 'warm_3', 'warm_4', 'warm_5', 'warm_6', 'warm_7', 'warm_8'];
const BIG_WARM_RUINS = ['big_warm_4', 'big_warm_5', 'big_warm_6', 'big_warm_7'];
const RUINS_BRICK = ['brick_1', 'brick_2', 'brick_3', 'brick_4', 'brick_5', 'brick_6', 'brick_7', 'brick_8'];
const RUINS_CRACKED = ['cracked_1', 'cracked_2', 'cracked_3', 'cracked_4', 'cracked_5', 'cracked_6', 'cracked_7', 'cracked_8'];
const RUINS_MOSSY = ['mossy_1', 'mossy_2', 'mossy_3', 'mossy_4', 'mossy_5', 'mossy_6', 'mossy_7', 'mossy_8'];
const BIG_RUINS_BRICK = ['big_brick_1', 'big_brick_2', 'big_brick_3', 'big_brick_8'];
const BIG_RUINS_CRACKED = ['big_cracked_1', 'big_cracked_2', 'big_cracked_3', 'big_cracked_8'];
const BIG_RUINS_MOSSY = ['big_mossy_1', 'big_mossy_2', 'big_mossy_3', 'big_mossy_8'];
const NAMES = (list: string[]): string[] => list.map((n) => `underwater_ruin/${n}`);

interface RuinPiece {
  template: StructureTemplate;
  position: { x: number; y: number; z: number };
  rotation: number;
  integrity: number;
  /** OceanRuinPiece.isLarge: selects chests/underwater_ruin_big vs _small. */
  large: boolean;
}

export interface OceanRuinLayout {
  originChunkX: number;
  originChunkZ: number;
  pieces: RuinPiece[];
}

export class OceanRuinStructureGenerator {
  private readonly placement: RandomSpreadPlacement;
  private readonly set: StructureSetJson | null;
  private readonly structures: Record<string, StructureJson>;
  private readonly layouts = new Map<number, OceanRuinLayout | null>();
  private readonly heightMemo = new Map<number, number>();
  private readonly stateCache = new Map<number, Int32Array>();
  private readonly warm = NAMES(WARM_RUINS);
  private readonly bigWarm = NAMES(BIG_WARM_RUINS);
  private readonly brick = NAMES(RUINS_BRICK);
  private readonly cracked = NAMES(RUINS_CRACKED);
  private readonly mossy = NAMES(RUINS_MOSSY);
  private readonly bigBrick = NAMES(BIG_RUINS_BRICK);
  private readonly bigCracked = NAMES(BIG_RUINS_CRACKED);
  private readonly bigMossy = NAMES(BIG_RUINS_MOSSY);

  constructor(
    private readonly mc: MinecraftData,
    private readonly templates: Map<string, StructureTemplate>,
    worldgen: StructureWorldgenJson,
    private readonly biomeTags: Record<string, string[]>,
    private readonly seed: bigint,
    private readonly minY: number,
    private readonly maxY: number,
    /** first free (OCEAN_FLOOR) height at x,z */
    private readonly firstFreeHeight: (x: number, z: number) => number,
    private readonly biomeAt: (x: number, y: number, z: number) => string,
  ) {
    this.set = worldgen.structureSets?.['minecraft:ocean_ruins'] ?? null;
    this.structures = worldgen.structures ?? {};
    const p = this.set?.placement;
    this.placement = new RandomSpreadPlacement(
      Number(p?.spacing ?? 20), Number(p?.separation ?? 8), Number(p?.salt ?? 14357621),
    );
  }

  get enabled(): boolean {
    return !!this.set && this.templates.has('underwater_ruin/warm_1');
  }

  private floorHeight(x: number, z: number): number {
    const key = (x + 33554432) * 67108864 + (z + 33554432);
    let value = this.heightMemo.get(key);
    if (value === undefined) {
      value = this.firstFreeHeight(x, z);
      this.heightMemo.set(key, value);
      if (this.heightMemo.size > 65536) this.heightMemo.clear();
    }
    return value;
  }

  private biomeAllowed(structure: StructureJson, position: { x: number; y: number; z: number }): boolean {
    const tag = structure.biomes ?? '';
    if (!tag) return true;
    const biome = this.biomeAt(position.x, position.y, position.z);
    if (tag.startsWith('#')) {
      const allowed = this.biomeTags[tag];
      return !allowed || allowed.includes(biome);
    }
    return tag === biome;
  }

  layoutFor(cx: number, cz: number): OceanRuinLayout | null {
    const key = (cx + 32768) * 65536 + (cz + 32768);
    const cached = this.layouts.get(key);
    if (cached !== undefined) return cached;
    let layout: OceanRuinLayout | null = null;
    if (this.enabled) {
      const random = new StructureRandom();
      const cells = this.placement.candidateCells(this.seed, cx, cz, RUIN_REACH, random);
      if (cells.some((cell) => cell.x === cx && cell.z === cz)) layout = this.buildLayout(cx, cz);
    }
    if (this.layouts.size > 512) this.layouts.clear();
    this.layouts.set(key, layout);
    return layout;
  }

  private pickStructure(seedRandom: StructureRandom): StructureJson | null {
    const entries = this.set?.structures ?? [];
    let total = entries.reduce((sum, e) => sum + e.weight, 0);
    let choice = seedRandom.nextInt(total);
    for (const entry of entries) {
      choice -= entry.weight;
      if (choice < 0) return this.structures[entry.structure] ?? null;
    }
    return null;
  }

  private buildLayout(cx: number, cz: number): OceanRuinLayout | null {
    const selection = new StructureRandom();
    selection.setLargeFeatureSeed(this.seed, cx, cz);
    const structure = this.pickStructure(selection);
    if (!structure) return null;
    const centerX = cx * 16 + 8, centerZ = cz * 16 + 8;
    if (!this.biomeAllowed(structure, { x: centerX, y: this.floorHeight(centerX, centerZ), z: centerZ })) return null;

    const random = new StructureRandom();
    random.setLargeFeatureSeed(this.seed, cx, cz);
    const warm = (structure as StructureJson & { biome_temp?: string }).biome_temp === 'warm';
    const largeProbability = Number((structure as StructureJson & { large_probability?: number }).large_probability ?? 0.3);
    const clusterProbability = Number((structure as StructureJson & { cluster_probability?: number }).cluster_probability ?? 0.9);
    const rotation = random.nextInt(4);
    const large = random.nextFloat() <= largeProbability;
    const base = { x: cx * 16, y: 90, z: cz * 16 };
    const pieces: RuinPiece[] = [];
    this.addPiece(pieces, random, base, rotation, warm, large);

    if (large && random.nextFloat() <= clusterProbability) {
      const [px, , pz] = StructureTemplate.transform(15, 0, 15, rotation);
      const parentBB = {
        minX: Math.min(base.x, base.x + px), maxX: Math.max(base.x, base.x + px),
        minZ: Math.min(base.z, base.z + pz), maxZ: Math.max(base.z, base.z + pz),
      };
      const positions = this.allPositions(random, {
        x: Math.min(base.x, base.x + px), y: 90, z: Math.min(base.z, base.z + pz),
      });
      const ruins = 4 + random.nextInt(5);
      for (let i = 0; i < ruins; i++) {
        if (!positions.length) break;
        const [pos] = positions.splice(random.nextInt(positions.length), 1);
        const nextRotation = random.nextInt(4);
        const [qx, , qz] = StructureTemplate.transform(5, 0, 6, nextRotation);
        const nextBB = {
          minX: Math.min(pos.x, pos.x + qx), maxX: Math.max(pos.x, pos.x + qx),
          minZ: Math.min(pos.z, pos.z + qz), maxZ: Math.max(pos.z, pos.z + qz),
        };
        if (nextBB.maxX < parentBB.minX || nextBB.minX > parentBB.maxX
          || nextBB.maxZ < parentBB.minZ || nextBB.minZ > parentBB.maxZ) {
          this.addPiece(pieces, random, pos, nextRotation, warm, false);
        }
      }
    }
    for (const piece of pieces) piece.position.y = this.pieceHeight(piece);
    return { originChunkX: cx, originChunkZ: cz, pieces };
  }

  private addPiece(
    pieces: RuinPiece[], random: StructureRandom,
    position: { x: number; y: number; z: number }, rotation: number, warm: boolean, large: boolean,
  ): void {
    const add = (name: string, integrity: number): void => {
      const template = this.templates.get(name);
      if (template) pieces.push({ template, position: { ...position }, rotation, integrity, large });
    };
    const baseIntegrity = large ? 0.9 : 0.8;
    if (warm) {
      const list = large ? this.bigWarm : this.warm;
      add(list[random.nextInt(list.length)], baseIntegrity);
      return;
    }
    const bricks = large ? this.bigBrick : this.brick;
    const cracked = large ? this.bigCracked : this.cracked;
    const mossy = large ? this.bigMossy : this.mossy;
    const idx = random.nextInt(bricks.length);
    add(bricks[idx], baseIntegrity);
    add(cracked[idx], 0.7);
    add(mossy[idx], 0.5);
  }

  private allPositions(random: StructureRandom, origin: { x: number; y: number; z: number }): { x: number; y: number; z: number }[] {
    const next = (min: number, max: number): number => min + random.nextInt(max - min + 1);
    return [
      { x: origin.x - 16 + next(1, 8), y: 90, z: origin.z + 16 + next(1, 7) },
      { x: origin.x - 16 + next(1, 8), y: 90, z: origin.z + next(1, 7) },
      { x: origin.x - 16 + next(1, 8), y: 90, z: origin.z - 16 + next(4, 8) },
      { x: origin.x + next(1, 7), y: 90, z: origin.z + 16 + next(1, 7) },
      { x: origin.x + next(1, 7), y: 90, z: origin.z - 16 + next(4, 6) },
      { x: origin.x + 16 + next(1, 7), y: 90, z: origin.z + 16 + next(3, 8) },
      { x: origin.x + 16 + next(1, 7), y: 90, z: origin.z + next(1, 7) },
      { x: origin.x + 16 + next(1, 7), y: 90, z: origin.z - 16 + next(4, 8) },
    ];
  }

  /** OceanRuinPiece.postProcess: floor of the template origin, then a footprint scan. */
  private pieceHeight(piece: RuinPiece): number {
    const [sx, , sz] = piece.template.size;
    const y0 = this.floorHeight(piece.position.x, piece.position.z);
    const [dx, , dz] = StructureTemplate.transform(sx - 1, 0, sz - 1, piece.rotation);
    const cornerX = piece.position.x + dx, cornerZ = piece.position.z + dz;
    const topY = y0 - 1;
    let minFloor = 512;
    let area = 0;
    for (let z = Math.min(piece.position.z, cornerZ); z <= Math.max(piece.position.z, cornerZ); z++) {
      for (let x = Math.min(piece.position.x, cornerX); x <= Math.max(piece.position.x, cornerX); x++) {
        const floor = Math.min(this.floorHeight(x, z) - 1, topY);
        minFloor = Math.min(minFloor, floor);
        if (floor < topY - 2) area++;
      }
    }
    const width = Math.abs(piece.position.x - cornerX);
    return topY - minFloor > 2 && area > width - 2 ? minFloor + 1 : y0;
  }

  private layoutsReaching(cx: number, cz: number): OceanRuinLayout[] {
    const out: OceanRuinLayout[] = [];
    const random = new StructureRandom();
    const cells = this.placement.candidateCells(this.seed, cx, cz, RUIN_REACH, random);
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
      for (const piece of layout.pieces) {
        if (this.placePiece(piece, chunk, access)) wrote = true;
      }
    }
    return wrote;
  }

  private placePiece(piece: RuinPiece, chunk: LevelChunk, access: ChunkBlockAccess): boolean {
    const { template, rotation, integrity } = piece;
    const minX = chunk.x * 16, maxX = minX + 15;
    const minZ = chunk.z * 16, maxZ = minZ + 15;
    let wrote = false;
    for (const block of template.blocks) {
      if (template.paletteAir[block.palette]) continue; // STRUCTURE_AND_AIR ignore
      let state = template.paletteStates[block.palette];
      if (state < 0 || this.mc.blockOf(state).name === 'structure_block') continue;
      const [dx, dy, dz] = StructureTemplate.transform(block.x, block.y, block.z, rotation);
      const x = piece.position.x + dx;
      const y = piece.position.y + dy;
      const z = piece.position.z + dz;
      if (x < minX || x > maxX || z < minZ || z > maxZ || y < this.minY || y >= this.maxY) continue;
      // BlockRotProcessor: skip when the position-seeded random draw exceeds the integrity.
      const rotRandom = new LegacyRandomSource(positionSeed(x, y, z));
      if (rotRandom.nextFloat() > integrity) continue;
      access.set(x, y, z, rotateState(this.mc, this.stateCache, state, rotation));
      wrote = true;
    }
    // OceanRuinPiece.handleDataMarker("chest"): loot the chest below the marker.
    for (const marker of template.dataMarkers) {
      if (marker.metadata !== 'chest') continue;
      const [dx, dy, dz] = StructureTemplate.transform(marker.x, marker.y, marker.z, rotation);
      const x = piece.position.x + dx;
      const y = piece.position.y + dy - 1;
      const z = piece.position.z + dz;
      if (x < minX || x > maxX || z < minZ || z > maxZ || y < this.minY || y >= this.maxY) continue;
      chunk.addBlockEntity(x & 15, y, z & 15, {
        type: 'minecraft:chest',
        data: {
          lootTable: piece.large ? 'minecraft:chests/underwater_ruin_big' : 'minecraft:chests/underwater_ruin_small',
          items: [],
        },
      });
      wrote = true;
    }
    return wrote;
  }
}
