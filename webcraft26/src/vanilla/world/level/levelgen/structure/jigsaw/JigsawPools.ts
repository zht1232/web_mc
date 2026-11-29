// Port of net.minecraft.world.level.levelgen.structure.pools: StructureTemplatePool and the
// pool element kinds the village packs use (legacy_single / single / list / feature / empty).
// Weights expand the pool exactly like StructureTemplatePool's constructor; shuffles follow
// Util.shuffle (Fisher-Yates from the end) so the jigsaw RNG sequence matches Java.

import { MinecraftData } from '../../../block/state/BlockState.js';
import { DIR_BY_NAME } from '../../../../../core/Direction.js';
import {
  StructureTemplate, type BoundingBox, type PlacedJigsaw,
  boxFromCorners,
} from '../StructureTemplate.js';
import {
  parseProcessorList, type StructureProcessor,
} from './Processors.js';
import type { StructureRandomSource } from '../RandomSpreadPlacement.js';

export type Projection = 'rigid' | 'terrain_matching';

export interface ElementJson {
  element_type?: string;
  location?: string;
  processors?: string | { processors?: unknown[] };
  projection?: string;
  feature?: string;
  elements?: ElementJson[];
}

export interface PoolJson {
  fallback: string;
  elements: { element: ElementJson; weight: number }[];
}

export interface StructureJson {
  type: string;
  biomes: string;
  start_pool: string;
  start_jigsaw_name?: string;
  size: number;
  start_height?: {
    absolute?: number;
    type?: string;
    min_inclusive?: { absolute?: number };
    max_inclusive?: { absolute?: number };
  };
  use_expansion_hack: boolean;
  project_start_to_heightmap?: string;
  max_distance_from_center: number | { horizontal: number; vertical: number };
  terrain_adaptation?: string;
  pool_aliases?: unknown[];
}

export interface StructureSetJson {
  structures: { structure: string; weight: number }[];
  placement: {
    type: string;
    salt?: number;
    spacing?: number;
    separation?: number;
    spread_type?: string;
    frequency?: number;
  };
}

/** The part of public/mc/worldgen.json the jigsaw structures read. */
export interface StructureWorldgenJson {
  structures: Record<string, StructureJson>;
  structureSets: Record<string, StructureSetJson>;
  templatePools: Record<string, PoolJson>;
  processors: Record<string, { processors?: unknown[] }>;
}

/** Actually placeable content of an element (a list element flattens to several parts). */
export interface SinglePart {
  template: StructureTemplate;
  processors: StructureProcessor[];
  legacy: boolean;
  projection: Projection;
}

export interface PoolElement {
  readonly kind: 'single' | 'empty' | 'feature' | 'list';
  readonly projection: Projection;
  readonly legacy: boolean;
  readonly parts: SinglePart[];
  /** feature_pool_element only: the placed feature id */
  readonly feature?: string;
  /** vanilla StructurePoolElement.getGroundLevelDelta */
  readonly groundLevelDelta: number;
  getSize(rotation: number): [number, number, number];
  getBoundingBox(position: { x: number; y: number; z: number }, rotation: number): BoundingBox;
  getShuffledJigsawBlocks(position: { x: number; y: number; z: number }, rotation: number, random: StructureRandomSource): PlacedJigsaw[];
}

/** Util.shuffle: for i from size down to 2, swap i-1 with nextInt(i). */
export function shuffle<T>(list: T[], random: StructureRandomSource): T[] {
  for (let i = list.length; i > 1; i--) {
    const swapTo = random.nextInt(i);
    const tmp = list[i - 1];
    list[i - 1] = list[swapTo];
    list[swapTo] = tmp;
  }
  return list;
}

export function shuffledRotations(random: StructureRandomSource): number[] {
  return shuffle([0, 1, 2, 3], random);
}

class EmptyElement implements PoolElement {
  readonly kind = 'empty' as const;
  readonly projection: Projection = 'terrain_matching';
  readonly legacy = false;
  readonly parts: SinglePart[] = [];
  readonly groundLevelDelta = 1;
  getSize(): [number, number, number] { return [0, 0, 0]; }
  getBoundingBox(position: { x: number; y: number; z: number }): BoundingBox {
    return boxFromCorners(position.x, position.y, position.z, position.x, position.y, position.z);
  }
  getShuffledJigsawBlocks(): PlacedJigsaw[] { return []; }
}

export const EMPTY_ELEMENT = new EmptyElement();

class SingleElement implements PoolElement {
  readonly kind = 'single' as const;
  readonly legacy: boolean;
  readonly parts: SinglePart[];
  readonly groundLevelDelta = 1;

  constructor(
    private readonly mc: MinecraftData,
    readonly template: StructureTemplate,
    elementProcessors: StructureProcessor[],
    readonly projection: Projection,
    legacy: boolean,
    private readonly stateCache: Map<number, Int32Array>,
  ) {
    this.legacy = legacy;
    this.parts = [{ template, processors: elementProcessors, legacy, projection }];
  }

  getSize(rotation: number): [number, number, number] {
    const [x, z] = this.template.getSize(rotation);
    return [x, this.template.size[1], z];
  }

  getBoundingBox(position: { x: number; y: number; z: number }, rotation: number): BoundingBox {
    return this.template.getBoundingBox(position, rotation);
  }

  /** Vanilla: getJigsaws, Util.shuffle, stable sort by selection_priority descending. */
  getShuffledJigsawBlocks(position: { x: number; y: number; z: number }, rotation: number, random: StructureRandomSource): PlacedJigsaw[] {
    const jigsaws = this.template.getJigsaws(position, rotation, this.mc, this.stateCache);
    shuffle(jigsaws, random);
    jigsaws.sort((a, b) => b.selectionPriority - a.selectionPriority);
    return jigsaws;
  }
}

const FEATURE_JIGSAW_NBT = {
  name: 'minecraft:bottom',
  pool: 'minecraft:empty',
  target: 'minecraft:empty',
  joint: 'rollable' as const,
  placementPriority: 0,
  selectionPriority: 0,
  finalState: 'minecraft:air',
};

class FeatureElement implements PoolElement {
  readonly kind = 'feature' as const;
  readonly legacy = false;
  readonly parts: SinglePart[] = [];
  readonly groundLevelDelta = 1;
  readonly feature: string;
  /** vanilla FeaturePoolElement has a zero-size box (1 block at the position) */
  getSize(): [number, number, number] { return [0, 0, 0]; }
  constructor(readonly projection: Projection, feature: string, private readonly mc: MinecraftData) {
    this.feature = feature;
  }

  getBoundingBox(position: { x: number; y: number; z: number }): BoundingBox {
    return boxFromCorners(position.x, position.y, position.z, position.x, position.y, position.z);
  }

  getShuffledJigsawBlocks(position: { x: number; y: number; z: number }): PlacedJigsaw[] {
    return [{
      x: position.x, y: position.y, z: position.z,
      state: this.mc.stateOf('jigsaw', { orientation: 'down_south' }),
      nbt: FEATURE_JIGSAW_NBT,
      placementPriority: 0,
      selectionPriority: 0,
    }];
  }
}

class ListElement implements PoolElement {
  readonly kind = 'list' as const;
  readonly legacy = false;
  readonly groundLevelDelta = 1;
  constructor(readonly projection: Projection, private readonly elements: PoolElement[]) {}

  get parts(): SinglePart[] {
    return this.elements.flatMap((e) => e.parts);
  }

  getSize(rotation: number): [number, number, number] {
    const size: [number, number, number] = [0, 0, 0];
    for (const e of this.elements) {
      const s = e.getSize(rotation);
      size[0] = Math.max(size[0], s[0]);
      size[1] = Math.max(size[1], s[1]);
      size[2] = Math.max(size[2], s[2]);
    }
    return size;
  }

  getBoundingBox(position: { x: number; y: number; z: number }, rotation: number): BoundingBox {
    const boxes = this.elements.filter((e) => e.kind !== 'empty').map((e) => e.getBoundingBox(position, rotation));
    if (!boxes.length) return boxFromCorners(position.x, position.y, position.z, position.x, position.y, position.z);
    return boxes.reduce((a, b) => boxFromCorners(
      Math.min(a.minX, b.minX), Math.min(a.minY, b.minY), Math.min(a.minZ, b.minZ),
      Math.max(a.maxX, b.maxX), Math.max(a.maxY, b.maxY), Math.max(a.maxZ, b.maxZ),
    ));
  }

  getShuffledJigsawBlocks(position: { x: number; y: number; z: number }, rotation: number, random: StructureRandomSource): PlacedJigsaw[] {
    return this.elements[0]?.getShuffledJigsawBlocks(position, rotation, random) ?? [];
  }
}

interface PoolEntry {
  elements: PoolElement[];
  fallback: string;
  maxSize: number;
}

/**
 * Parses every template pool once and resolves its element locations against the loaded NBT
 * template pack. Missing templates degrade to empty elements with a single warning.
 */
export class JigsawPools {
  private readonly pools = new Map<string, PoolEntry>();
  private readonly missing = new Set<string>();
  private readonly stateCache = new Map<number, Int32Array>();
  private readonly raw: Record<string, PoolJson>;

  constructor(
    private readonly mc: MinecraftData,
    data: StructureWorldgenJson,
    private readonly templates: Map<string, StructureTemplate>,
  ) {
    this.raw = data.templatePools ?? {};
    this.data = data;
  }

  private readonly data: StructureWorldgenJson;

  private parsePool(id: string): PoolEntry {
    const cached = this.pools.get(id);
    if (cached) return cached;
    const json = this.raw[id];
    const elements: PoolElement[] = [];
    if (json) {
      for (const entry of json.elements ?? []) {
        const element = this.parseElement(entry.element);
        for (let i = 0; i < Math.max(1, entry.weight | 0); i++) elements.push(element);
      }
    }
    const pool: PoolEntry = { elements, fallback: json?.fallback ?? 'minecraft:empty', maxSize: -1 };
    this.pools.set(id, pool);
    return pool;
  }

  private parseElement(json: ElementJson | undefined): PoolElement {
    const type = (json?.element_type ?? '').replace(/^minecraft:/, '');
    const projection: Projection = json?.projection === 'terrain_matching' ? 'terrain_matching' : 'rigid';
    if (type === 'empty_pool_element' || !json) return EMPTY_ELEMENT;
    if (type === 'feature_pool_element') {
      // keep the namespace: FeatureRegistry resolves placed features by their full key
      return new FeatureElement(projection, json.feature ?? '', this.mc);
    }
    if (type === 'list_pool_element') {
      return new ListElement(projection, (json.elements ?? []).map((e) => this.parseElement(e)));
    }
    if (type === 'single_pool_element' || type === 'legacy_single_pool_element') {
      const name = (json.location ?? '').replace(/^minecraft:/, '');
      const template = this.templates.get(name);
      if (!template) {
        if (!this.missing.has(name)) {
          this.missing.add(name);
          console.warn(`[jigsaw] template not in the asset pack: ${name}`);
        }
        return EMPTY_ELEMENT;
      }
      const processors = parseProcessorList(this.mc, this.data.processors ?? {}, json.processors);
      return new SingleElement(this.mc, template, processors, projection, type === 'legacy_single_pool_element', this.stateCache);
    }
    return EMPTY_ELEMENT;
  }

  getPool(id: string): PoolEntry {
    return this.parsePool(id);
  }

  /** Vanilla StructureTemplatePool.getRandomTemplate. */
  getRandomTemplate(id: string, random: StructureRandomSource): PoolElement {
    const pool = this.getPool(id);
    return pool.elements.length ? pool.elements[random.nextInt(pool.elements.length)] : EMPTY_ELEMENT;
  }

  /** Vanilla StructureTemplatePool.getShuffledTemplates. */
  getShuffledTemplates(id: string, random: StructureRandomSource): PoolElement[] {
    return shuffle([...this.getPool(id).elements], random);
  }

  /** Vanilla StructureTemplatePool.getMaxSize (max Y span of the element boxes). */
  getMaxSize(id: string): number {
    const pool = this.getPool(id);
    if (pool.maxSize >= 0) return pool.maxSize;
    let max = 0;
    for (const e of pool.elements) {
      if (e.kind === 'empty') continue;
      const box = e.getBoundingBox({ x: 0, y: 0, z: 0 }, 0);
      max = Math.max(max, box.maxY - box.minY + 1);
    }
    pool.maxSize = max;
    return max;
  }

  isVanillaEmpty(id: string): boolean {
    return id === 'minecraft:empty';
  }
}

/** Front/top directions of a jigsaw block state (orientation property). */
export function jigsawFrontTop(mc: MinecraftData, state: number): [number, number] {
  const orientation = mc.getProp(state, 'orientation') ?? 'north_up';
  const [front, top] = orientation.split('_');
  return [DIR_BY_NAME[front] ?? 2, DIR_BY_NAME[top] ?? 1];
}
