// Shipwrecks (net/minecraft/world/level/levelgen/structure/structures/ShipwreckStructure +
// ShipwreckPieces). The structure set picks shipwreck or shipwreck_beached (1:1), then:
//   * a random rotation and one of the fixed ocean/beached template lists;
//   * ocean wrecks are shifted to the mean OCEAN_FLOOR height of their footprint;
//   * beached wrecks use the minimum WORLD_SURFACE height minus half the template height.
// Templates use pivot (4,0,15), ignore air/structure blocks and keep their chests; the chest
// below each data marker gets the vanilla `chests/shipwreck_*` table (generated on first open).

import { MinecraftData } from '../../block/state/BlockState.js';
import type { LevelChunk } from '../../chunk/LevelChunk.js';
import type { ChunkBlockAccess } from '../ChunkBlockAccess.js';
import { rotateState, transformPivot, type BoundingBox, type StructureAssets, type StructureTemplate } from './StructureTemplate.js';
import { RandomSpreadPlacement, StructureRandom } from './RandomSpreadPlacement.js';
import type { StructureJson, StructureSetJson, StructureWorldgenJson } from './jigsaw/JigsawPools.js';

const SHIPWRECK_REACH = 3;
const PIVOT: [number, number, number] = [4, 0, 15];
/** ShipwreckPieces.MARKERS_TO_LOOT. */
const MARKER_LOOT: Record<string, string> = {
  supply_chest: 'minecraft:chests/shipwreck_supply',
  treasure_chest: 'minecraft:chests/shipwreck_treasure',
  map_chest: 'minecraft:chests/shipwreck_map',
};
const BEACHED = [
  'shipwreck/with_mast',
  'shipwreck/sideways_full', 'shipwreck/sideways_fronthalf', 'shipwreck/sideways_backhalf',
  'shipwreck/rightsideup_full', 'shipwreck/rightsideup_fronthalf', 'shipwreck/rightsideup_backhalf',
  'shipwreck/with_mast_degraded',
  'shipwreck/rightsideup_full_degraded', 'shipwreck/rightsideup_fronthalf_degraded',
  'shipwreck/rightsideup_backhalf_degraded',
];
const OCEAN = [
  'shipwreck/with_mast',
  'shipwreck/upsidedown_full', 'shipwreck/upsidedown_fronthalf', 'shipwreck/upsidedown_backhalf',
  'shipwreck/sideways_full', 'shipwreck/sideways_fronthalf', 'shipwreck/sideways_backhalf',
  'shipwreck/rightsideup_full', 'shipwreck/rightsideup_fronthalf', 'shipwreck/rightsideup_backhalf',
  'shipwreck/with_mast_degraded',
  'shipwreck/upsidedown_full_degraded', 'shipwreck/upsidedown_fronthalf_degraded',
  'shipwreck/upsidedown_backhalf_degraded',
  'shipwreck/sideways_full_degraded', 'shipwreck/sideways_fronthalf_degraded',
  'shipwreck/sideways_backhalf_degraded',
  'shipwreck/rightsideup_full_degraded', 'shipwreck/rightsideup_fronthalf_degraded',
  'shipwreck/rightsideup_backhalf_degraded',
];

interface ShipwreckPiece {
  template: StructureTemplate;
  position: { x: number; y: number; z: number };
  rotation: number;
}

export interface ShipwreckLayout {
  originChunkX: number;
  originChunkZ: number;
  beached: boolean;
  pieces: ShipwreckPiece[];
}

export class ShipwreckStructureGenerator {
  private readonly placement: RandomSpreadPlacement;
  private readonly set: StructureSetJson | null;
  private readonly structures: Record<string, StructureJson>;
  private readonly layouts = new Map<number, ShipwreckLayout | null>();
  private readonly stateCache = new Map<number, Int32Array>();

  constructor(
    private readonly mc: MinecraftData,
    private readonly templates: Map<string, StructureTemplate>,
    worldgen: StructureWorldgenJson,
    private readonly biomeTags: Record<string, string[]>,
    private readonly seed: bigint,
    private readonly minY: number,
    private readonly maxY: number,
    private readonly seaLevel: number,
    /** first free (WORLD_SURFACE / OCEAN_FLOOR) height at x,z */
    private readonly firstFreeHeight: (x: number, z: number) => number,
    private readonly biomeAt: (x: number, y: number, z: number) => string,
  ) {
    this.set = worldgen.structureSets?.['minecraft:shipwrecks'] ?? null;
    this.structures = worldgen.structures ?? {};
    const p = this.set?.placement;
    this.placement = new RandomSpreadPlacement(
      Number(p?.spacing ?? 24), Number(p?.separation ?? 4), Number(p?.salt ?? 165745295),
    );
  }

  get enabled(): boolean {
    return !!this.set && BEACHED.some((n) => this.templates.has(n)) && OCEAN.some((n) => this.templates.has(n));
  }

  private biomeAllowed(tag: string, position: { x: number; y: number; z: number }): boolean {
    if (!tag) return true;
    const biome = this.biomeAt(position.x, position.y, position.z);
    if (tag.startsWith('#')) {
      const allowed = this.biomeTags[tag];
      return !allowed || allowed.includes(biome);
    }
    return tag === biome;
  }

  layoutFor(cx: number, cz: number): ShipwreckLayout | null {
    const key = (cx + 32768) * 65536 + (cz + 32768);
    const cached = this.layouts.get(key);
    if (cached !== undefined) return cached;
    let layout: ShipwreckLayout | null = null;
    if (this.enabled) {
      const random = new StructureRandom();
      const cells = this.placement.candidateCells(this.seed, cx, cz, SHIPWRECK_REACH, random);
      if (cells.some((cell) => cell.x === cx && cell.z === cz)) layout = this.buildLayout(cx, cz);
    }
    if (this.layouts.size > 512) this.layouts.clear();
    this.layouts.set(key, layout);
    return layout;
  }

  private buildLayout(cx: number, cz: number): ShipwreckLayout | null {
    const entries = this.set?.structures ?? [];
    if (!entries.length) return null;
    const selection = new StructureRandom();
    selection.setLargeFeatureSeed(this.seed, cx, cz);
    let total = entries.reduce((sum, e) => sum + e.weight, 0);
    let choice = selection.nextInt(total);
    let structureId = entries[0].structure;
    for (const entry of entries) {
      choice -= entry.weight;
      if (choice < 0) { structureId = entry.structure; break; }
    }
    const structure = this.structures[structureId];
    if (!structure) return null;
    const beached = (structure as StructureJson & { is_beached?: boolean }).is_beached === true;

    const centerX = cx * 16 + 8;
    const centerZ = cz * 16 + 8;
    if (!this.biomeAllowed(structure.biomes, {
      x: centerX, y: this.firstFreeHeight(centerX, centerZ), z: centerZ,
    })) return null;

    const random = new StructureRandom();
    random.setLargeFeatureSeed(this.seed, cx, cz);
    const rotation = random.nextInt(4);
    const names = beached ? BEACHED : OCEAN;
    const template = this.templates.get(names[random.nextInt(names.length)]);
    if (!template) return null;
    const [sizeX, sizeY, sizeZ] = template.size;
    const position = { x: cx * 16, y: 90, z: cz * 16 };
    if (sizeX <= 32 && sizeY <= 32) {
      let sum = 0;
      let min = this.maxY;
      for (let dz = 0; dz < sizeZ; dz++) {
        for (let dx = 0; dx < sizeX; dx++) {
          const h = this.firstFreeHeight(position.x + dx, position.z + dz);
          sum += beached ? Math.max(h, this.seaLevel) : h;
          min = Math.min(min, h);
        }
      }
      const count = Math.max(1, sizeX * sizeZ);
      position.y = beached
        ? min - Math.floor(sizeY / 2) - random.nextInt(3)
        : Math.floor(sum / count);
    }
    return { originChunkX: cx, originChunkZ: cz, beached, pieces: [{ template, position, rotation }] };
  }

  private layoutsReaching(cx: number, cz: number): ShipwreckLayout[] {
    const out: ShipwreckLayout[] = [];
    const random = new StructureRandom();
    const cells = this.placement.candidateCells(this.seed, cx, cz, SHIPWRECK_REACH, random);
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

  private pieceBox(piece: ShipwreckPiece): BoundingBox {
    const [sx, sy, sz] = piece.template.size;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const cx of [0, sx - 1]) {
      for (const cy of [0, sy - 1]) {
        for (const cz of [0, sz - 1]) {
          const [dx, dy, dz] = transformPivot(cx, cy, cz, piece.rotation, PIVOT);
          minX = Math.min(minX, piece.position.x + dx); maxX = Math.max(maxX, piece.position.x + dx);
          minY = Math.min(minY, piece.position.y + dy); maxY = Math.max(maxY, piece.position.y + dy);
          minZ = Math.min(minZ, piece.position.z + dz); maxZ = Math.max(maxZ, piece.position.z + dz);
        }
      }
    }
    return { minX, minY, minZ, maxX, maxY, maxZ };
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

  private placePiece(piece: ShipwreckPiece, chunk: LevelChunk, access: ChunkBlockAccess): boolean {
    const { template, rotation } = piece;
    const minX = chunk.x * 16, maxX = minX + 15;
    const minZ = chunk.z * 16, maxZ = minZ + 15;
    // Vanilla picks one palette per piece from the structure position (shipwrecks ship one
    // palette per wood type); a stable position hash keeps that deterministic across chunks.
    const paletteIndex = template.palettes.length > 1
      ? ((Math.imul(piece.position.x, 73856093) ^ Math.imul(piece.position.z, 19349663)
        ^ piece.position.y) >>> 0) % template.palettes.length
      : 0;
    const palette = template.palettes[paletteIndex] ?? template.paletteStates;
    let wrote = false;
    for (const block of template.blocks) {
      // ShipwreckPiece uses BlockIgnoreProcessor.STRUCTURE_AND_AIR.
      if (template.paletteAir[block.palette]) continue;
      let state = palette[block.palette];
      if (state === undefined || state < 0 || this.mc.blockOf(state).name === 'structure_block') continue;
      const [dx, dy, dz] = transformPivot(block.x, block.y, block.z, rotation, PIVOT);
      const x = piece.position.x + dx;
      const y = piece.position.y + dy;
      const z = piece.position.z + dz;
      if (x < minX || x > maxX || z < minZ || z > maxZ || y < this.minY || y >= this.maxY) continue;
      state = rotateState(this.mc, this.stateCache, state, rotation);
      access.set(x, y, z, state);
      wrote = true;
    }
    // ShipwreckPiece.handleDataMarker: mark the chest below each marker with its loot table.
    for (const marker of template.dataMarkers) {
      const lootTable = MARKER_LOOT[marker.metadata];
      if (!lootTable) continue;
      const [dx, dy, dz] = transformPivot(marker.x, marker.y, marker.z, rotation, PIVOT);
      const x = piece.position.x + dx;
      const y = piece.position.y + dy - 1;
      const z = piece.position.z + dz;
      if (x < minX || x > maxX || z < minZ || z > maxZ || y < this.minY || y >= this.maxY) continue;
      chunk.addBlockEntity(x & 15, y, z & 15, {
        type: 'minecraft:chest', data: { lootTable, items: [] },
      });
      wrote = true;
    }
    return wrote;
  }
}
