// Igloo structures (net/minecraft/world/level/levelgen/structure/structures/IglooStructure +
// IglooPieces). Unlike the jigsaw families these are a fixed template stack:
//
//   * structure set random_spread picks the candidate chunk (salt 14357618);
//   * on a valid biome, a random rotation is chosen and the top template starts at
//     (chunkMinX, 90, chunkMinZ);
//   * 50% of igloos get a ladder shaft (4..11 middle pieces) and a bottom laboratory;
//   * every piece projects its entrance column to WORLD_SURFACE_WG, so the igloo sits on the
//     snow surface and the basement hangs below it.
//
// The template transform uses the vanilla rotation pivot (top 3,5,5 / middle 1,3,1 /
// bottom 3,6,7), air cells are placed (plain TemplateStructurePiece), and structure entities
// (the caged villager + zombie villager in the laboratory) are recorded for the chunk.

import { MinecraftData } from '../../block/state/BlockState.js';
import type { LevelChunk } from '../../chunk/LevelChunk.js';
import type { ChunkBlockAccess } from '../ChunkBlockAccess.js';
import { rotateState, transformPivot, type BoundingBox, type StructureAssets, type StructureTemplate, boxIntersects } from './StructureTemplate.js';
import { RandomSpreadPlacement, StructureRandom } from './RandomSpreadPlacement.js';
import type { StructureJson, StructureSetJson, StructureWorldgenJson } from './jigsaw/JigsawPools.js';
import { structureEntityRecord } from './JigsawStructuresGenerator.js';

/** Structures are small; a piece never reaches more than two chunks from its origin. */
const IGLOO_REACH = 2;
const GENERATION_HEIGHT = 90;
const TOP = 'igloo/top';
const MIDDLE = 'igloo/middle';
const BOTTOM = 'igloo/bottom';

const PIVOTS: Record<string, [number, number, number]> = {
  [TOP]: [3, 5, 5],
  [MIDDLE]: [1, 3, 1],
  [BOTTOM]: [3, 6, 7],
};
const OFFSETS: Record<string, [number, number, number]> = {
  [TOP]: [0, 0, 0],
  [MIDDLE]: [2, -3, 4],
  [BOTTOM]: [0, -3, -2],
};

interface IglooPiece {
  template: StructureTemplate;
  position: { x: number; y: number; z: number };
  rotation: number;
  pivot: [number, number, number];
}

export interface IglooLayout {
  originChunkX: number;
  originChunkZ: number;
  pieces: IglooPiece[];
}

export class IglooStructureGenerator {
  private readonly placement: RandomSpreadPlacement;
  private readonly set: StructureSetJson;
  private readonly structure: StructureJson;
  private readonly layouts = new Map<number, IglooLayout | null>();

  constructor(
    private readonly mc: MinecraftData,
    worldgen: StructureWorldgenJson,
    private readonly assets: StructureAssets,
    private readonly seed: bigint,
    private readonly minY: number,
    private readonly maxY: number,
    /** first free (WORLD_SURFACE_WG) height at x,z */
    private readonly firstFreeHeight: (x: number, z: number) => number,
    private readonly biomeAt: (x: number, y: number, z: number) => string,
  ) {
    this.set = worldgen.structureSets?.['minecraft:igloos'] ?? null;
    this.structure = worldgen.structures?.['minecraft:igloo'] ?? null;
    const p = this.set?.placement;
    this.placement = new RandomSpreadPlacement(
      Number(p?.spacing ?? 32), Number(p?.separation ?? 8), Number(p?.salt ?? 14357618),
    );
  }

  get enabled(): boolean {
    return !!this.set
      && this.assets.templates.has(TOP)
      && this.assets.templates.has(MIDDLE)
      && this.assets.templates.has(BOTTOM);
  }

  private biomeAllowed(position: { x: number; y: number; z: number }): boolean {
    const tag = this.structure?.biomes ?? '';
    if (!tag) return true;
    const biome = this.biomeAt(position.x, position.y, position.z);
    if (tag.startsWith('#')) {
      const allowed = this.assets.biomeTags[tag];
      return !allowed || allowed.includes(biome);
    }
    return tag === biome;
  }

  /** Igloo whose origin chunk is exactly (cx, cz), or null. */
  layoutFor(cx: number, cz: number): IglooLayout | null {
    const key = (cx + 32768) * 65536 + (cz + 32768);
    const cached = this.layouts.get(key);
    if (cached !== undefined) return cached;
    let layout: IglooLayout | null = null;
    if (this.enabled) {
      const random = new StructureRandom();
      const cells = this.placement.candidateCells(this.seed, cx, cz, IGLOO_REACH, random);
      if (cells.some((cell) => cell.x === cx && cell.z === cz)) layout = this.buildLayout(cx, cz);
    }
    if (this.layouts.size > 512) this.layouts.clear();
    this.layouts.set(key, layout);
    return layout;
  }

  private buildLayout(cx: number, cz: number): IglooLayout | null {
    const centerX = cx * 16 + 8;
    const centerZ = cz * 16 + 8;
    // Structure.onTopOfChunkCenter: biome is checked at the chunk-centre surface.
    if (!this.biomeAllowed({ x: centerX, y: this.firstFreeHeight(centerX, centerZ), z: centerZ })) {
      return null;
    }
    const random = new StructureRandom();
    random.setLargeFeatureSeed(this.seed, cx, cz);
    const rotation = random.nextInt(4);
    const baseX = cx * 16;
    const baseZ = cz * 16;
    const pieces: IglooPiece[] = [];

    const add = (name: string, offset: [number, number, number], dy = 0): void => {
      const template = this.assets.templates.get(name);
      if (!template) return;
      const piece: IglooPiece = {
        template,
        position: { x: baseX + offset[0], y: GENERATION_HEIGHT + offset[1] + dy, z: baseZ + offset[2] },
        rotation,
        pivot: PIVOTS[name],
      };
      // IglooPiece.postProcess projects each piece's own entrance column to WORLD_SURFACE_WG.
      const entranceLocal: [number, number, number] = [
        3 - OFFSETS[name][0], 0, -OFFSETS[name][2],
      ];
      const [ex, , ez] = transformPivot(entranceLocal[0], 0, entranceLocal[2], rotation, PIVOTS[name]);
      const height = this.firstFreeHeight(piece.position.x + ex, piece.position.z + ez);
      piece.position = { ...piece.position, y: piece.position.y + height - GENERATION_HEIGHT - 1 };
      pieces.push(piece);
    };

    // IglooPieces.addPieces draw order: basement branch first, then the top piece.
    if (random.nextDouble() < 0.5) {
      const depth = random.nextInt(8) + 4;
      add(BOTTOM, OFFSETS[BOTTOM], -depth * 3);
      for (let i = 0; i < depth - 1; i++) add(MIDDLE, OFFSETS[MIDDLE], -i * 3);
    }
    add(TOP, OFFSETS[TOP]);
    return { originChunkX: cx, originChunkZ: cz, pieces };
  }

  private pieceBox(piece: IglooPiece): BoundingBox {
    const [sx, sy, sz] = piece.template.size;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const cx of [0, sx - 1]) {
      for (const cy of [0, sy - 1]) {
        for (const cz of [0, sz - 1]) {
          const [dx, dy, dz] = transformPivot(cx, cy, cz, piece.rotation, piece.pivot);
          minX = Math.min(minX, piece.position.x + dx); maxX = Math.max(maxX, piece.position.x + dx);
          minY = Math.min(minY, piece.position.y + dy); maxY = Math.max(maxY, piece.position.y + dy);
          minZ = Math.min(minZ, piece.position.z + dz); maxZ = Math.max(maxZ, piece.position.z + dz);
        }
      }
    }
    return { minX, minY, minZ, maxX, maxY, maxZ };
  }

  private layoutsReaching(cx: number, cz: number): IglooLayout[] {
    const out: IglooLayout[] = [];
    const random = new StructureRandom();
    const cells = this.placement.candidateCells(this.seed, cx, cz, IGLOO_REACH, random);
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
    const chunkBox: BoundingBox = {
      minX: chunk.x * 16, minY: this.minY, minZ: chunk.z * 16,
      maxX: chunk.x * 16 + 15, maxY: this.maxY - 1, maxZ: chunk.z * 16 + 15,
    };
    let wrote = false;
    for (const layout of this.layoutsReaching(chunk.x, chunk.z)) {
      for (const piece of layout.pieces) {
        if (!boxIntersects(this.pieceBox(piece), chunkBox)) continue;
        if (this.placePiece(piece, chunk, access)) wrote = true;
      }
    }
    return wrote;
  }

  private placePiece(piece: IglooPiece, chunk: LevelChunk, access: ChunkBlockAccess): boolean {
    const { template, rotation, pivot } = piece;
    const stateCache = this.stateCache;
    const minX = chunk.x * 16, maxX = minX + 15;
    const minZ = chunk.z * 16, maxZ = minZ + 15;
    let wrote = false;
    for (const block of template.blocks) {
      const air = template.paletteAir[block.palette] === true;
      let state = air ? 0 : template.paletteStates[block.palette];
      if (state >= 0 && this.mc.blockOf(state).name === 'structure_block') continue;
      const [dx, dy, dz] = transformPivot(block.x, block.y, block.z, rotation, pivot);
      const x = piece.position.x + dx;
      const y = piece.position.y + dy;
      const z = piece.position.z + dz;
      if (x < minX || x > maxX || z < minZ || z > maxZ || y < this.minY || y >= this.maxY) continue;
      if (air) state = 0; else state = rotateState(this.mc, stateCache, state, rotation);
      access.set(x, y, z, state);
      wrote = true;
    }
    // Structure entities (the laboratory's villager + zombie villager).
    for (const info of template.entities) {
      const [bx, , bz] = transformPivot(info.blockPos[0], info.blockPos[1], info.blockPos[2], rotation, pivot);
      const blockX = piece.position.x + bx;
      const blockZ = piece.position.z + bz;
      if (blockX < minX || blockX > maxX || blockZ < minZ || blockZ > maxZ) continue;
      const [px, py, pz] = transformPivot(info.pos[0], info.pos[1], info.pos[2], rotation, pivot);
      const record = structureEntityRecord(
        info.nbt, piece.position.x + px, piece.position.y + py, piece.position.z + pz, rotation,
      );
      if (record) {
        chunk.entities.push(record);
        wrote = true;
      }
    }
    // IglooPiece.handleDataMarker: the "chest" marker loots the chest one block below it.
    for (const marker of template.dataMarkers) {
      if (marker.metadata !== 'chest') continue;
      const [dx, dy, dz] = transformPivot(marker.x, marker.y, marker.z, rotation, pivot);
      const x = piece.position.x + dx;
      const y = piece.position.y + dy - 1;
      const z = piece.position.z + dz;
      if (x < minX || x > maxX || z < minZ || z > maxZ || y < this.minY || y >= this.maxY) continue;
      chunk.addBlockEntity(x & 15, y, z & 15, {
        type: 'minecraft:chest', data: { lootTable: 'minecraft:chests/igloo_chest', items: [] },
      });
      wrote = true;
    }
    return wrote;
  }

  private readonly stateCache = new Map<number, Int32Array>();
}
