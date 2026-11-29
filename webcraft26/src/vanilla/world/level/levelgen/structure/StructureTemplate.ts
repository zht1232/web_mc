// Vanilla structure templates (data/minecraft/structure/**/*.nbt) for the browser port.
//
// A template stores a size, a palette of block states and one entry per cell (including air
// and entities). Loading drops air/entity entries, resolves every palette entry to a numeric
// state id for each of the four 90-degree rotations, and replaces technical `minecraft:jigsaw`
// blocks with their `final_state` (the state the jigsaw block turns into once assembly is
// done), so placing a template never leaks jigsaw blocks into the world.
//
// Rotation follows net.minecraft.world.level.block.Rotation:
//   CLOCKWISE_90     (x, z) -> (size_z - 1 - z, x)      size -> (size_z, size_x)
//   CLOCKWISE_180    (x, z) -> (size_x - 1 - x, size_z - 1 - z)
//   COUNTERCLOCKWISE (x, z) -> (z, size_x - 1 - x)
// and the usual property transforms for `facing`, `axis`, `rotation` and the
// north/east/south/west connection booleans (fences, panes, walls).

import { MinecraftData } from '../../block/state/BlockState.js';
import { readCompressed } from '../../../../nbt/NbtIo.js';
import type { CompoundTag } from '../../../../nbt/CompoundTag.js';

export const DIRECTION_NAMES = ['north', 'east', 'south', 'west'] as const;
export type HorizontalDirection = typeof DIRECTION_NAMES[number];

const HORIZONTAL = new Set<string>(DIRECTION_NAMES);

function rotateDirection(dir: string, steps: number): string {
  const i = DIRECTION_NAMES.indexOf(dir as HorizontalDirection);
  return i < 0 ? dir : DIRECTION_NAMES[(i + steps) % 4];
}

/** Vanilla BlockState.rotate for the properties that actually change with a Y rotation. */
function rotateProps(props: Record<string, string>, rotation: number): Record<string, string> {
  if (rotation === 0) return props;
  const out: Record<string, string> = { ...props };
  if (typeof props.facing === 'string') out.facing = rotateDirection(props.facing, rotation);
  if (props.axis === 'x' || props.axis === 'z') out.axis = rotation % 2 === 1 ? (props.axis === 'x' ? 'z' : 'x') : props.axis;
  // sign/banner/standing-block rotation: 16 steps per full turn, 4 steps per 90 degrees
  if (props.rotation !== undefined && /^\d+$/.test(props.rotation)) {
    out.rotation = String((Number(props.rotation) + rotation * 4) % 16);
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

/** Parses the `final_state` string form "minecraft:oak_stairs[facing=east,half=bottom]". */
function parseStateString(text: string): { name: string; props: Record<string, string> } | null {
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

interface PaletteEntry {
  name: string;
  props: Record<string, string>;
  /** jigsaw only: the block state this technical block is replaced with */
  finalState?: string;
}

export interface TemplateBlock { x: number; y: number; z: number; palette: number }

/** One rotated 90-degree step per entry; -1 marks blocks that are not placed (air/void/unknown). */
type RotationTable = Int16Array;

export class StructureTemplate {
  readonly size: [number, number, number];
  readonly blocks: TemplateBlock[];
  /** The direction the entrance jigsaw faces in template space, null when it has none. */
  readonly front: HorizontalDirection | null;
  private readonly states: RotationTable[];
  private readonly lowest: Int16Array[];

  private constructor(
    readonly name: string,
    size: [number, number, number],
    blocks: TemplateBlock[],
    states: RotationTable[],
    front: HorizontalDirection | null,
  ) {
    this.size = size;
    this.blocks = blocks;
    this.states = states;
    this.front = front;
    this.lowest = [0, 1, 2, 3].map((r) => this.computeLowest(r));
  }

  static fromNbt(name: string, tag: CompoundTag, mc: MinecraftData): StructureTemplate {
    const sizeTag = tag.getList('size');
    if (!sizeTag) throw new Error(`${name}: missing size`);
    const size: [number, number, number] = [
      sizeTag.getInt(0) ?? 0, sizeTag.getInt(1) ?? 0, sizeTag.getInt(2) ?? 0,
    ];
    const paletteTag = tag.getList('palette');
    const blocksTag = tag.getList('blocks');
    if (!paletteTag || !blocksTag) throw new Error(`${name}: missing palette/blocks`);

    const palette: PaletteEntry[] = [];
    for (let i = 0; i < paletteTag.size(); i++) {
      const entry = paletteTag.getCompound(i);
      if (!entry) { palette.push({ name: 'air', props: {} }); continue; }
      const props: Record<string, string> = {};
      const propTag = entry.getCompound('Properties');
      if (propTag) for (const key of propTag.keySet()) props[key] = propTag.getString(key) ?? '';
      palette.push({ name: (entry.getString('Name') ?? 'minecraft:air').replace(/^minecraft:/, ''), props });
    }

    // Resolve the jigsaw replacement table first: jigsaw blocks are technical and must not
    // survive placement, so their final_state (already rotated) takes their slot.
    const blocks: TemplateBlock[] = [];
    let front: HorizontalDirection | null = null;
    for (let i = 0; i < blocksTag.size(); i++) {
      const block = blocksTag.getCompound(i);
      if (!block) continue;
      const pos = block.getList('pos');
      const stateIndex = block.getInt('state') ?? 0;
      if (!pos || pos.size() < 3) continue;
      const entry = palette[stateIndex];
      if (entry?.name === 'jigsaw') {
        const nbt = block.getCompound('nbt');
        if (nbt?.getString('name') === 'minecraft:building_entrance' && !front) {
          const orientation = entry.props.orientation ?? '';
          const facing = orientation.split('_')[0];
          if (HORIZONTAL.has(facing)) front = facing as HorizontalDirection;
        }
        entry.finalState = nbt?.getString('final_state');
      }
      blocks.push({
        x: pos.getInt(0) ?? 0,
        y: pos.getInt(1) ?? 0,
        z: pos.getInt(2) ?? 0,
        palette: stateIndex,
      });
    }

    const states: RotationTable[] = [];
    for (let rotation = 0; rotation < 4; rotation++) {
      const table = new Int16Array(palette.length);
      for (let i = 0; i < palette.length; i++) table[i] = resolveState(name, palette[i], rotation, mc);
      states.push(table);
    }
    const kept = blocks.filter((b) => states[0][b.palette] >= 0);
    return new StructureTemplate(name, size, kept, states, front);
  }

  /** [x, z] footprint of this template after a rotation. */
  rotatedSize(rotation: number): [number, number] {
    return rotation % 2 === 1 ? [this.size[2], this.size[0]] : [this.size[0], this.size[2]];
  }

  /** The rotation (0..3) that makes the entrance face `facing`; pieces without one stay put. */
  rotationForFront(facing: HorizontalDirection): number {
    if (!this.front) return 0;
    const from = DIRECTION_NAMES.indexOf(this.front);
    const to = DIRECTION_NAMES.indexOf(facing);
    return (to - from + 4) % 4;
  }

  /** Lowest local y of this template per rotated column (row-major x, then z); -1 = empty. */
  lowestByColumn(rotation: number): Int16Array {
    return this.lowest[rotation];
  }

  /**
   * Places every non-air block through `set`. Returns the rotated footprint's lowest local y
   * per column so the caller can clear interiors and drop a foundation under ground-anchored
   * columns only.
   */
  place(set: (x: number, y: number, z: number, state: number) => void, baseX: number, baseY: number, baseZ: number, rotation: number): Int16Array {
    const states = this.states[rotation];
    const [sx, , sz] = this.size;
    for (const b of this.blocks) {
      const state = states[b.palette];
      if (state < 0) continue;
      let x: number;
      let z: number;
      switch (rotation) {
        case 1: x = sz - 1 - b.z; z = b.x; break;
        case 2: x = sx - 1 - b.x; z = sz - 1 - b.z; break;
        case 3: x = b.z; z = sx - 1 - b.x; break;
        default: x = b.x; z = b.z;
      }
      set(baseX + x, baseY + b.y, baseZ + z, state);
    }
    return this.lowest[rotation];
  }

  private computeLowest(rotation: number): Int16Array {
    const [rx, rz] = this.rotatedSize(rotation);
    const [sx, , sz] = this.size;
    const states = this.states[rotation];
    const lowest = new Int16Array(rx * rz).fill(-1);
    for (const b of this.blocks) {
      if (states[b.palette] < 0) continue;
      let x: number;
      let z: number;
      switch (rotation) {
        case 1: x = sz - 1 - b.z; z = b.x; break;
        case 2: x = sx - 1 - b.x; z = sz - 1 - b.z; break;
        case 3: x = b.z; z = sx - 1 - b.x; break;
        default: x = b.x; z = b.z;
      }
      const col = z * rx + x;
      if (lowest[col] < 0 || b.y < lowest[col]) lowest[col] = b.y;
    }
    return lowest;
  }
}

function resolveState(template: string, entry: PaletteEntry, rotation: number, mc: MinecraftData): number {
  let name = entry.name;
  let props = entry.props;
  if (name === 'jigsaw') {
    const parsed = entry.finalState ? parseStateString(entry.finalState) : null;
    if (!parsed) return -1;
    name = parsed.name;
    props = parsed.props;
  }
  if (name === 'air' || name === 'cave_air' || name === 'void_air' || name === 'structure_void') return -1;
  try {
    return mc.stateOf(name, rotateProps(props, rotation));
  } catch {
    // Unknown block names would silently punch holes, so keep them visible while porting.
    console.warn(`[structure] ${template}: unknown block "${name}"`);
    return -1;
  }
}

export interface VillageTemplateGroups {
  houses: string[];
  farms: string[];
  pens: string[];
  lamps: string[];
}

/** The template pack used by VillageGenerator. */
export class VillageTemplates {
  private readonly byName = new Map<string, StructureTemplate>();
  constructor(readonly groups: VillageTemplateGroups, templates: StructureTemplate[]) {
    for (const t of templates) this.byName.set(t.name, t);
    // Never hand out a name that failed to parse.
    const present = (list: string[]): string[] => list.filter((n) => this.byName.has(n));
    this.groups = {
      houses: present(groups.houses),
      farms: present(groups.farms),
      pens: present(groups.pens),
      lamps: present(groups.lamps),
    };
  }

  get(name: string): StructureTemplate | undefined {
    return this.byName.get(name);
  }

  get empty(): boolean {
    return this.byName.size === 0;
  }
}

/**
 * Loads public/mc/structures/index.json + the NBT files it lists. Returns null when the
 * structure pack was not generated (older asset trees), in which case village generation
 * falls back to the hand-built pieces.
 */
export async function loadVillageTemplates(base: string, mc: MinecraftData): Promise<VillageTemplates | null> {
  const root = `${base}/structures`;
  try {
    const res = await fetch(`${root}/index.json`);
    if (!res.ok) return null;
    const index = await res.json() as { groups: VillageTemplateGroups };
    const names = new Set<string>([
      ...(index.groups.houses ?? []),
      ...(index.groups.farms ?? []),
      ...(index.groups.pens ?? []),
      ...(index.groups.lamps ?? []),
    ]);
    const templates = await Promise.all([...names].map(async (name) => {
      const nbtRes = await fetch(`${root}/${name}.nbt`);
      if (!nbtRes.ok) throw new Error(`${name}: HTTP ${nbtRes.status}`);
      const bytes = new Uint8Array(await nbtRes.arrayBuffer());
      return StructureTemplate.fromNbt(name, await readCompressed(bytes), mc);
    }));
    return new VillageTemplates(index.groups, templates);
  } catch (err) {
    console.warn('[structure] template pack unavailable, villages fall back to procedural pieces:', (err as Error).message);
    return null;
  }
}
