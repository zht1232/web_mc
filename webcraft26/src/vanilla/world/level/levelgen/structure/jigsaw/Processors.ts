// Port of the structure processors the vanilla village pools use:
//   * BlockIgnoreProcessor (legacy single elements ignore STRUCTURE_AND_AIR)
//   * JigsawReplacementProcessor (jigsaw -> final_state, structure_void -> removed)
//   * RuleProcessor + always_true / block_match / random_block_match rule tests
//   * GravityProcessor (terrain_matching projection, WORLD_SURFACE_WG offset -1)
//
// Processors work in template space for state input and in world space for locations, exactly
// like StructureTemplate.processBlockInfos: the state is rotated only when it is written.

import { MinecraftData } from '../../../block/state/BlockState.js';
import { LegacyRandomSource } from '../../../../../core/Random.js';
import { parseStateString, type JigsawNbt } from '../StructureTemplate.js';

export interface ProcessedBlock {
  x: number; y: number; z: number;
  state: number;
  nbt: JigsawNbt | null;
}

export interface ProcessorWorld {
  getBlock(x: number, y: number, z: number): number;
  /** first free height (WORLD_SURFACE_WG semantics): top solid block + 1 */
  heightAt(x: number, z: number): number;
}

export interface StructureProcessor {
  process(world: ProcessorWorld, block: ProcessedBlock, localX: number, localY: number, localZ: number): ProcessedBlock | null;
}

const NAME_CACHE = new Map<MinecraftData, string[]>();

function stateName(mc: MinecraftData, state: number): string {
  let names = NAME_CACHE.get(mc);
  if (!names) {
    names = new Array<string>(mc.stateCount);
    for (let s = 0; s < mc.stateCount; s++) names[s] = mc.blockOf(s).name;
    NAME_CACHE.set(mc, names);
  }
  return names[state] ?? '';
}

/** Vanilla Mth.getSeed (64-bit overflow included). */
export function positionSeed(x: number, y: number, z: number): bigint {
  let seed = BigInt.asIntN(64, (BigInt(x) * 3129871n) ^ (BigInt(z) * 116129781n) ^ BigInt(y));
  seed = BigInt.asIntN(64, seed * seed * 42317861n + seed * 11n);
  return seed >> 16n;
}

type RuleTest =
  | { type: 'always_true' }
  | { type: 'block_match'; block: string }
  | { type: 'random_block_match'; block: string; probability: number };

interface RuleTestJson { predicate_type?: string; block?: string; probability?: number }

interface Rule {
  input: RuleTest;
  location: RuleTest;
  output: number;
}

function parseRuleTest(mc: MinecraftData, json: RuleTestJson | undefined): RuleTest | null {
  switch (json?.predicate_type) {
    case 'minecraft:always_true': return { type: 'always_true' };
    case 'minecraft:block_match':
      if (typeof json.block !== 'string') return null;
      return { type: 'block_match', block: json.block.replace(/^minecraft:/, '') };
    case 'minecraft:random_block_match':
      if (typeof json.block !== 'string') return null;
      return { type: 'random_block_match', block: json.block.replace(/^minecraft:/, ''), probability: Number(json.probability ?? 0) };
    default:
      return null; // tag_match / blockstate_match are not used by the village packs
  }
}

function testRule(mc: MinecraftData, test: RuleTest, state: number, random: LegacyRandomSource): boolean {
  switch (test.type) {
    case 'always_true': return true;
    case 'block_match': return stateName(mc, state) === test.block;
    case 'random_block_match': return stateName(mc, state) === test.block && random.nextFloat() < test.probability;
  }
}

class RuleProcessor implements StructureProcessor {
  private readonly rules: Rule[];

  constructor(private readonly mc: MinecraftData, json: { rules?: unknown[] }) {
    this.rules = [];
    for (const raw of json.rules ?? []) {
      const rule = raw as {
        input_predicate?: RuleTestJson;
        location_predicate?: RuleTestJson;
        output_state?: { Name?: string; Properties?: Record<string, string> };
      };
      const input = parseRuleTest(mc, rule.input_predicate);
      const location = parseRuleTest(mc, rule.location_predicate);
      const out = rule.output_state;
      if (!input || !location || !out?.Name) continue;
      try {
        const name = out.Name.replace(/^minecraft:/, '');
        this.rules.push({ input, location, output: mc.stateOf(name, out.Properties) });
      } catch {
        // unknown output block: dropping the rule keeps the template usable
      }
    }
  }

  process(world: ProcessorWorld, block: ProcessedBlock): ProcessedBlock | null {
    // Vanilla seeds the rule RNG from the world position of the block, one fresh RNG per block.
    const random = new LegacyRandomSource(positionSeed(block.x, block.y, block.z));
    for (const rule of this.rules) {
      if (!testRule(this.mc, rule.input, block.state, random)) continue;
      const locationState = world.getBlock(block.x, block.y, block.z);
      if (!testRule(this.mc, rule.location, locationState, random)) continue;
      return { x: block.x, y: block.y, z: block.z, state: rule.output, nbt: null };
    }
    return block;
  }
}

class GravityProcessor implements StructureProcessor {
  constructor(private readonly offset: number) {}

  process(world: ProcessorWorld, block: ProcessedBlock, _localX: number, localY: number): ProcessedBlock | null {
    return {
      x: block.x, y: world.heightAt(block.x, block.z) + this.offset + localY, z: block.z,
      state: block.state, nbt: block.nbt,
    };
  }
}

class BlockIgnoreProcessor implements StructureProcessor {
  constructor(private readonly mc: MinecraftData, private readonly ignored: string[]) {}

  process(_world: ProcessorWorld, block: ProcessedBlock): ProcessedBlock | null {
    const name = stateName(this.mc, block.state);
    return this.ignored.includes(name) ? null : block;
  }
}

class JigsawReplacementProcessor implements StructureProcessor {
  constructor(private readonly mc: MinecraftData) {}

  process(_world: ProcessorWorld, block: ProcessedBlock): ProcessedBlock | null {
    if (stateName(this.mc, block.state) !== 'jigsaw') return block;
    if (!block.nbt) return block;
    const parsed = parseStateString(block.nbt.finalState || 'minecraft:air');
    if (!parsed) return null;
    if (parsed.name === 'structure_void' || parsed.name === 'air') return null;
    try {
      return { x: block.x, y: block.y, z: block.z, state: this.mc.stateOf(parsed.name, parsed.props), nbt: null };
    } catch {
      return null;
    }
  }
}

/** Resolves a processor list id or the inline {"processors": [...]} object. */
export function parseProcessorList(
  mc: MinecraftData,
  lists: Record<string, { processors?: unknown[] }>,
  ref: string | { processors?: unknown[] } | undefined,
): StructureProcessor[] {
  if (!ref) return [];
  if (typeof ref === 'string') {
    const list = lists[ref];
    return list ? parseProcessors(mc, list.processors ?? []) : [];
  }
  return parseProcessors(mc, ref.processors ?? []);
}

function parseProcessors(mc: MinecraftData, raw: unknown[]): StructureProcessor[] {
  const out: StructureProcessor[] = [];
  for (const entry of raw) {
    const json = entry as { processor_type?: string; rules?: unknown[]; heightmap?: string; offset?: number };
    switch (json.processor_type) {
      case 'minecraft:rule':
        out.push(new RuleProcessor(mc, json));
        break;
      case 'minecraft:gravity':
        out.push(new GravityProcessor(Number(json.offset ?? 0)));
        break;
      default:
        // block_rot / block_age / capped are used by other structure families only
        break;
    }
  }
  return out;
}

/** The built-in processors every pool element adds (SinglePoolElement/LegacySinglePoolElement). */
export function builtinProcessors(mc: MinecraftData, legacy: boolean): StructureProcessor[] {
  return [
    new BlockIgnoreProcessor(mc, legacy ? ['air', 'structure_block'] : ['structure_block']),
    new JigsawReplacementProcessor(mc),
  ];
}

export function gravityProcessor(offset: number): StructureProcessor {
  return new GravityProcessor(offset);
}
