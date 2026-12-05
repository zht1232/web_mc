// Vanilla structure templates (data/minecraft/structure/**/*.nbt).
//
// The class mirrors the parts of net.minecraft.world.level.levelgen.structure.templatesystem.
// StructureTemplate that the jigsaw pipeline needs: size, palette, blocks (local positions +
// unrotated states), the jigsaw connectors, and the vanilla rotation transform
// (StructureTemplate.transform with pivot (0,0,0)):
//   CLOCKWISE_90        (x, z) -> (-z,  x)
//   CLOCKWISE_180       (x, z) -> (-x, -z)
//   COUNTERCLOCKWISE_90 (x, z) -> ( z, -x)
// so connector positions and piece bounding boxes line up exactly like the Java side.
//
// Air blocks are not stored: every village pool element is a legacy_single_pool_element, and
// LegacySinglePoolElement replaces the plain StructureBlock ignore rule with
// BlockIgnoreProcessor.STRUCTURE_AND_AIR, i.e. air never overwrites terrain. Jigsaw blocks are
// kept as blocks (the JigsawReplacementProcessor turns them into their final_state).
//
// Property rotation follows vanilla BlockState.rotate for facing, axis, sign rotation and the
// north/east/south/west connection booleans, plus the jigsaw `orientation` (front_top).

import { MinecraftData } from '../../block/state/BlockState.js';
import { readCompressed } from '../../../../nbt/NbtIo.js';
import type { CompoundTag } from '../../../../nbt/CompoundTag.js';
import type { ListTag } from '../../../../nbt/ListTag.js';

export const DIRECTION_NAMES = ['north', 'east', 'south', 'west'] as const;
export type HorizontalDirection = typeof DIRECTION_NAMES[number];

const HORIZONTAL = new Set<string>(DIRECTION_NAMES);

function rotateDirection(dir: string, steps: number): string {
  const i = DIRECTION_NAMES.indexOf(dir as HorizontalDirection);
  return i < 0 ? dir : DIRECTION_NAMES[(i + steps) % 4];
}

/** Vanilla BlockState.rotate for every property a Y rotation changes. */
export function rotateProps(props: Record<string, string>, rotation: number): Record<string, string> {
  if (rotation === 0) return props;
  const out: Record<string, string> = { ...props };
  if (typeof props.facing === 'string') out.facing = rotateDirection(props.facing, rotation);
  if (props.axis === 'x' || props.axis === 'z') out.axis = rotation % 2 === 1 ? (props.axis === 'x' ? 'z' : 'x') : props.axis;
  // sign/banner/standing-block rotation: 16 steps per full turn, 4 steps per 90 degrees
  if (props.rotation !== undefined && /^\d+$/.test(props.rotation)) {
    out.rotation = String((Number(props.rotation) + rotation * 4) % 16);
  }
  // jigsaw orientation is FrontAndTop (front_top); both directions rotate around Y
  if (props.orientation !== undefined && /^[a-z]+_[a-z]+$/.test(props.orientation)) {
    const [front, top] = props.orientation.split('_');
    out.orientation = `${rotateDirection(front, rotation)}_${rotateDirection(top, rotation)}`;
  }
  // fence/pane/wall connection booleans: move each direction's value to the rotated direction
  let hasConnections = false;
  for (const d of DIRECTION_NAMES) if (props[d] !== undefined) hasConnections = true;
  if (hasConnections) {
    for (const d of DIRECTION_NAMES) {
      if (props[d] === undefined) continue;
      out[rotateDirection(d, rotation)] = props[d];
    }
  }
  return out;
}

/** Parses "minecraft:oak_stairs[facing=east,half=bottom]". */
export function parseStateString(text: string): { name: string; props: Record<string, string> } | null {
  const m = /^([a-z0-9_:\-.]+)(?:\[(.*)\])?$/.exec(text.trim());
  if (!m) return null;
  const name = m[1].replace(/^minecraft:/, '');
  const props: Record<string, string> = {};
  if (m[2]) {
    for (const pair of m[2].split(',')) {
      const eq = pair.indexOf('=');
      if (eq > 0) props[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
    }
  }
  return { name, props };
}

/** Reads every property of a numeric block state back into a name map. */
export function stateProps(mc: MinecraftData, state: number): Record<string, string> {
  const blockId = mc.stateBlock[state];
  const meta = mc.blocks[blockId];
  const props: Record<string, string> = {};
  for (let i = 0; i < meta.props.length; i++) {
    props[meta.props[i].name] = meta.props[i].values[mc.getPropIndex(state, i)];
  }
  return props;
}

export type StateRotationCache = Map<number, Int32Array>;

/** Vanilla BlockState.rotate for a numeric state, memoised per state (4 rotations). */
export function rotateState(mc: MinecraftData, cache: StateRotationCache, state: number, rotation: number): number {
  let table = cache.get(state);
  if (!table) {
    const name = mc.blocks[mc.stateBlock[state]].name;
    const props = stateProps(mc, state);
    table = new Int32Array(4);
    for (let r = 0; r < 4; r++) {
      try {
        table[r] = mc.stateOf(name, rotateProps(props, r));
      } catch {
        table[r] = state;
      }
    }
    cache.set(state, table);
  }
  return table[rotation];
}

export interface BoundingBox {
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
}

export function boxFromCorners(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): BoundingBox {
  return {
    minX: Math.min(x0, x1), minY: Math.min(y0, y1), minZ: Math.min(z0, z1),
    maxX: Math.max(x0, x1), maxY: Math.max(y0, y1), maxZ: Math.max(z0, z1),
  };
}

export function boxMove(box: BoundingBox, dx: number, dy: number, dz: number): BoundingBox {
  return {
    minX: box.minX + dx, minY: box.minY + dy, minZ: box.minZ + dz,
    maxX: box.maxX + dx, maxY: box.maxY + dy, maxZ: box.maxZ + dz,
  };
}

/** Vanilla BoundingBox.isInside: inclusive on both ends. */
export function boxContains(box: BoundingBox, x: number, y: number, z: number): boolean {
  return x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY && z >= box.minZ && z <= box.maxZ;
}

export function boxIntersects(a: BoundingBox, b: BoundingBox): boolean {
  return a.maxX >= b.minX && a.minX <= b.maxX
    && a.maxY >= b.minY && a.minY <= b.maxY
    && a.maxZ >= b.minZ && a.minZ <= b.maxZ;
}

export interface StructureBlock {
  x: number; y: number; z: number;
  /** index into paletteStates */
  palette: number;
  /** jigsaw blocks only: connector data + final_state */
  nbt?: JigsawNbt;
}

export interface JigsawNbt {
  name: string;
  pool: string;
  target: string;
  joint: 'aligned' | 'rollable';
  placementPriority: number;
  selectionPriority: number;
  finalState: string;
}

export interface JigsawBlock extends JigsawNbt {
  x: number; y: number; z: number;
  palette: number;
}

/** One entry of the template's `entities` list (StructureTemplate.StructureEntityInfo). */
export interface StructureEntityInfo {
  /** relative double position (entity feet) */
  pos: [number, number, number];
  /** relative block position, used for chunk clipping / placement decisions */
  blockPos: [number, number, number];
  nbt: CompoundTag;
}

/**
 * A `structure_block` with mode DATA inside a template (vanilla data marker). Structure
 * pieces turn these into chest loot / entities after the template is placed; the marker
 * block itself is not placed.
 */
export interface StructureDataMarker {
  x: number; y: number; z: number;
  metadata: string;
}

export interface PlacedJigsaw {
  /** world position after the piece position offset */
  x: number; y: number; z: number;
  state: number;
  nbt: JigsawNbt;
  placementPriority: number;
  selectionPriority: number;
}

const DEFAULT_JIGSAW: JigsawNbt = {
  name: 'minecraft:empty', pool: 'minecraft:empty', target: 'minecraft:empty',
  joint: 'aligned', placementPriority: 0, selectionPriority: 0, finalState: 'minecraft:air',
};

export class StructureTemplate {
  readonly size: [number, number, number];
  readonly blocks: StructureBlock[];
  readonly paletteStates: number[];
  /** every palette (templates may ship one palette per wood/variant); [0] is the default */
  readonly palettes: number[][];
  /** palette index -> the entry is air/cave_air/void_air (placed only by non-legacy elements) */
  readonly paletteAir: boolean[];
  readonly jigsaws: JigsawBlock[];
  /** villages/animals stored with the template (vanilla `entities`) */
  readonly entities: StructureEntityInfo[];
  /** vanilla data markers (`structure_block` mode DATA, e.g. chest loot markers) */
  readonly dataMarkers: StructureDataMarker[];
  /** per rotation: rotated local column (dx,dz) -> lowest block local y */
  private lowestColumns: Map<string, number>[] | null = null;

  constructor(
    readonly name: string,
    size: [number, number, number],
    blocks: StructureBlock[],
    paletteStates: number[],
    jigsaws: JigsawBlock[],
    entities: StructureEntityInfo[] = [],
    paletteAir: boolean[] = [],
    palettes?: number[][],
    dataMarkers: StructureDataMarker[] = [],
  ) {
    this.size = size;
    this.blocks = blocks;
    this.paletteStates = paletteStates;
    this.palettes = palettes && palettes.length ? palettes : [paletteStates];
    this.jigsaws = jigsaws;
    this.entities = entities;
    this.paletteAir = paletteAir;
    this.dataMarkers = dataMarkers;
  }

  static fromNbt(name: string, tag: CompoundTag, mc: MinecraftData): StructureTemplate {
    const sizeTag = tag.getList('size');
    if (!sizeTag) throw new Error(`${name}: missing size`);
    const size: [number, number, number] = [
      sizeTag.getInt(0) ?? 0, sizeTag.getInt(1) ?? 0, sizeTag.getInt(2) ?? 0,
    ];
    const blocksTag = tag.getList('blocks');
    if (!blocksTag) throw new Error(`${name}: missing blocks`);

    // Templates store either one `palette` or a list of `palettes` (shipwrecks use one palette
    // per wood type). Block `state` indexes into the selected palette.
    const paletteStates: number[] = [];
    const paletteAir: boolean[] = [];
    const paletteInfo: { name: string; props: Record<string, string> }[] = [];
    const parsePalette = (list: ListTag | undefined, primary: boolean): number[] => {
      const states: number[] = [];
      if (!list) return states;
      for (let i = 0; i < list.size(); i++) {
        const entry = list.getCompound(i);
        const props: Record<string, string> = {};
        const propTag = entry?.getCompound('Properties');
        if (propTag) for (const key of propTag.keySet()) props[key] = propTag.getString(key) ?? '';
        const blockName = (entry?.getString('Name') ?? 'minecraft:air').replace(/^minecraft:/, '');
        const air = blockName === 'air' || blockName === 'cave_air' || blockName === 'void_air';
        let state = -1;
        if (!air && blockName !== 'structure_void') {
          try {
            state = mc.stateOf(blockName, props);
          } catch {
            console.warn(`[structure] ${name}: unknown block "${blockName}"`);
          }
        }
        states.push(state);
        if (primary) {
          paletteAir.push(air);
          paletteInfo.push({ name: blockName, props });
        }
      }
      return states;
    };
    const palettes: number[][] = [];
    const paletteList = tag.getList('palettes');
    if (paletteList) {
      for (let p = 0; p < paletteList.size(); p++) {
        palettes.push(parsePalette(paletteList.get(p) as ListTag, p === 0));
      }
    }
    if (!palettes.length) palettes.push(parsePalette(tag.getList('palette'), true));
    const primaryPalette = palettes[0] ?? [];
    paletteStates.push(...primaryPalette);

    const blocks: StructureBlock[] = [];
    const jigsaws: JigsawBlock[] = [];
    const dataMarkers: StructureDataMarker[] = [];
    for (let i = 0; i < blocksTag.size(); i++) {
      const block = blocksTag.getCompound(i);
      if (!block) continue;
      const pos = block.getList('pos');
      const palette = block.getInt('state') ?? 0;
      if (!pos || pos.size() < 3) continue;
      // Air cells are kept: legacy elements ignore them via BlockIgnoreProcessor, while plain
      // single_pool_elements must place them so a structure can carve terrain (outposts, ruins).
      if (paletteStates[palette] === undefined) continue;
      const x = pos.getInt(0) ?? 0;
      const y = pos.getInt(1) ?? 0;
      const z = pos.getInt(2) ?? 0;
      const blockRecord: StructureBlock = { x, y, z, palette };
      if (paletteInfo[palette].name === 'jigsaw') {
        const nbt = block.getCompound('nbt');
        const orientation = paletteInfo[palette].props.orientation ?? 'north_up';
        const front = orientation.split('_')[0];
        const joint = nbt?.getString('joint') as JigsawNbt['joint'] | undefined;
        blockRecord.nbt = {
          name: nbt?.getString('name') ?? DEFAULT_JIGSAW.name,
          pool: nbt?.getString('pool') ?? DEFAULT_JIGSAW.pool,
          target: nbt?.getString('target') ?? DEFAULT_JIGSAW.target,
          joint: joint === 'aligned' || joint === 'rollable'
            ? joint
            : (HORIZONTAL.has(front) && front !== 'up' && front !== 'down' ? 'aligned' : 'rollable'),
          placementPriority: nbt?.getInt('placement_priority') ?? 0,
          selectionPriority: nbt?.getInt('selection_priority') ?? 0,
          finalState: nbt?.getString('final_state') ?? DEFAULT_JIGSAW.finalState,
        };
        jigsaws.push({ x, y, z, palette, ...blockRecord.nbt });
      } else if (paletteInfo[palette].name === 'structure_block') {
        // TemplateStructurePiece.postProcess: structure_block with mode DATA -> data marker.
        const markerNbt = block.getCompound('nbt');
        const metadata = markerNbt?.getString('metadata') ?? '';
        if (markerNbt?.getString('mode') === 'DATA' && metadata) {
          dataMarkers.push({ x, y, z, metadata });
        }
      }
      blocks.push(blockRecord);
    }

    // Vanilla loadEntities: pos/blockPos lists + the entity's own NBT compound.
    const entities: StructureEntityInfo[] = [];
    const entityList = tag.getList('entities');
    if (entityList) {
      for (let i = 0; i < entityList.size(); i++) {
        const entry = entityList.getCompound(i);
        if (!entry) continue;
        const nbt = entry.getCompound('nbt');
        if (!nbt) continue;
        entities.push({
          pos: readDoubleTriple(entry.getList('pos')),
          blockPos: readDoubleTriple(entry.getList('blockPos')),
          nbt,
        });
      }
    }
    return new StructureTemplate(
      name, size, blocks, paletteStates, jigsaws, entities, paletteAir, palettes, dataMarkers,
    );
  }

  /** [x, z] footprint after a rotation (Vanilla StructureTemplate.getSize). */
  getSize(rotation: number): [number, number] {
    return rotation % 2 === 1 ? [this.size[2], this.size[0]] : [this.size[0], this.size[2]];
  }

  /** Vanilla StructureTemplate.transform with pivot (0,0,0). */
  static transform(x: number, y: number, z: number, rotation: number): [number, number, number] {
    switch (rotation & 3) {
      case 1: return [-z, y, x];
      case 2: return [-x, y, -z];
      case 3: return [z, y, -x];
      default: return [x, y, z];
    }
  }

  /** Vanilla StructureTemplate.getBoundingBox(position, rotation, ZERO, NONE). */
  getBoundingBox(position: { x: number; y: number; z: number }, rotation: number): BoundingBox {
    const [ax, ay, az] = StructureTemplate.transform(0, 0, 0, rotation);
    const [bx, by, bz] = StructureTemplate.transform(this.size[0] - 1, this.size[1] - 1, this.size[2] - 1, rotation);
    return boxFromCorners(ax + position.x, ay + position.y, az + position.z, bx + position.x, by + position.y, bz + position.z);
  }

  getJigsaws(position: { x: number; y: number; z: number }, rotation: number, mc: MinecraftData, cache: StateRotationCache): PlacedJigsaw[] {
    const out: PlacedJigsaw[] = [];
    for (const j of this.jigsaws) {
      const [dx, dy, dz] = StructureTemplate.transform(j.x, j.y, j.z, rotation);
      out.push({
        x: position.x + dx, y: position.y + dy, z: position.z + dz,
        state: rotateState(mc, cache, this.paletteStates[j.palette], rotation),
        nbt: j,
        placementPriority: j.placementPriority,
        selectionPriority: j.selectionPriority,
      });
    }
    return out;
  }

  /**
   * Lowest local block per rotated column, keyed "dx,dz". Terrain adaptation uses it to find the
   * building's ground columns (lowest <= 1); roof-only columns must keep the terrain below.
   */
  lowestByColumn(rotation: number): Map<string, number> {
    if (!this.lowestColumns) {
      this.lowestColumns = [0, 1, 2, 3].map((r) => {
        const map = new Map<string, number>();
        for (const b of this.blocks) {
          if (this.paletteAir[b.palette]) continue; // air does not define the ground columns
          const [dx, , dz] = StructureTemplate.transform(b.x, b.y, b.z, r);
          const key = `${dx},${dz}`;
          const lowest = map.get(key);
          if (lowest === undefined || b.y < lowest) map.set(key, b.y);
        }
        return map;
      });
    }
    return this.lowestColumns[rotation & 3];
  }
}

function tagNumber(tag: { value?: unknown } | undefined): number {
  const value = tag?.value;
  return typeof value === 'number' ? value : 0;
}

function readDoubleTriple(list: { get(i: number): unknown } | undefined): [number, number, number] {
  return [
    tagNumber(list?.get(0) as { value?: unknown }),
    tagNumber(list?.get(1) as { value?: unknown }),
    tagNumber(list?.get(2) as { value?: unknown }),
  ];
}

/** Vanilla StructureTemplate.transform with a rotation pivot and no mirror. */
export function transformPivot(
  x: number, y: number, z: number,
  rotation: number,
  pivot: readonly [number, number, number],
): [number, number, number] {
  const [px, , pz] = pivot;
  switch (rotation & 3) {
    case 1: return [px + pz - z, y, pz - px + x];
    case 2: return [2 * px - x, y, 2 * pz - z];
    case 3: return [px - pz + z, y, px + pz - x];
    default: return [x, y, z];
  }
}

/** public/mc/structures/index.json plus the loaded templates. */
export interface StructureAssets {
  templates: Map<string, StructureTemplate>;
  biomeTags: Record<string, string[]>;
  /** templates used for at least one pool */
  count: number;
}

/**
 * Loads the structure template pack (villages + outposts + trail ruins). Returns null when it was
 * not generated, in which case the generator falls back to the procedural village pieces.
 *
 * The pack is ~570 small files; each worker used to fire them all at once, which intermittently
 * failed with "Failed to fetch" at 4 workers x 573 requests. Keep a small concurrency window and
 * one retry for transient network errors instead.
 */
export async function loadStructureAssets(base: string, mc: MinecraftData): Promise<StructureAssets | null> {
  const root = `${base}/structures`;
  try {
    const res = await fetch(`${root}/index.json`);
    if (!res.ok) return null;
    const index = await res.json() as { templates: string[]; biomeTags: Record<string, string[]> };
    const names = index.templates ?? [];
    const entries: [string, StructureTemplate][] = new Array(names.length);
    let cursor = 0;
    const loadOne = async (name: string): Promise<[string, StructureTemplate]> => {
      let lastError: Error | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const nbtRes = await fetch(`${root}/${name}.nbt`);
          if (!nbtRes.ok) throw new Error(`${name}: HTTP ${nbtRes.status}`);
          const bytes = new Uint8Array(await nbtRes.arrayBuffer());
          return [name, StructureTemplate.fromNbt(name, await readCompressed(bytes), mc)];
        } catch (err) {
          lastError = err as Error;
        }
      }
      throw new Error(`${name}: ${lastError?.message ?? 'fetch failed'}`);
    };
    const worker = async (): Promise<void> => {
      for (;;) {
        const i = cursor++;
        if (i >= names.length) return;
        entries[i] = await loadOne(names[i]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(12, names.length) }, worker));
    return {
      templates: new Map(entries),
      biomeTags: index.biomeTags ?? {},
      count: entries.length,
    };
  } catch (err) {
    console.warn('[structure] template pack unavailable, villages fall back to procedural pieces:', (err as Error).message);
    return null;
  }
}
