// Node test for the nether worldgen path (noise preset + multi-noise biome source + carvers).
//
//   npx tsx scripts/test-nether-worldgen.mts
//
// Generates a 5x5 chunk region with the `nether` noise preset and checks:
//   * minY / height / sea level match the nether noise settings (0 / 128 / 32);
//   * a bedrock floor at y=0 exists in every column and bedrock also caps the roof;
//   * the region is mostly netherrack and has lava below the sea level;
//   * every biome cell is one of the five nether biomes;
//   * nether_cave is configured and actually removes blocks;
//   * the nether surface rules place at least one nether surface material;
//   * the same seed reproduces the chunk block-for-block.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MinecraftData } from '../src/vanilla/world/level/block/state/BlockState.ts';
import { LevelChunk, index as sectionIndex } from '../src/vanilla/world/level/chunk/LevelChunk.ts';
import {
  NoiseChunkGenerator,
  type WorldgenData,
} from '../src/vanilla/world/level/levelgen/NoiseChunkGenerator.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

function readArrayBuffer(file: string): ArrayBuffer {
  const buf = fs.readFileSync(file);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

const blockMeta = JSON.parse(fs.readFileSync(path.join(root, 'public/mc/blocks.json'), 'utf8'));
const mc = new MinecraftData();
mc.initMeta(blockMeta);
mc.initBinary(readArrayBuffer(path.join(root, 'public/mc/blocks.bin')));

const data = JSON.parse(fs.readFileSync(path.join(root, 'public/mc/worldgen.json'), 'utf8')) as WorldgenData;
const tagsJson = JSON.parse(fs.readFileSync(path.join(root, 'public/mc/tags.json'), 'utf8'));
(data as { blockTags?: Record<string, string[]> }).blockTags =
  (tagsJson.block as Record<string, string[]>) ?? {};

const SEED = 0x2602c0den;
const MIN_Y = 0;
const HEIGHT = 128;
const X0 = 0;
const Z0 = 0;
const N = 5;

const NETHER_BIOMES = [
  'minecraft:nether_wastes',
  'minecraft:soul_sand_valley',
  'minecraft:crimson_forest',
  'minecraft:warped_forest',
  'minecraft:basalt_deltas',
];
const netherBiomeIds = new Map<string, number>();
const biomeNameById = new Map<number, string>();
for (const name of NETHER_BIOMES) {
  const biome = (data.biomes as Record<string, { id: number }>)[name];
  if (!biome) throw new Error(`missing nether biome ${name}`);
  netherBiomeIds.set(name, biome.id);
  biomeNameById.set(biome.id, name);
}
const allowedBiomeIds = new Set(netherBiomeIds.values());

const SURFACE_MATERIALS = new Set([
  'soul_sand', 'soul_soil', 'basalt', 'blackstone', 'crimson_nylium', 'warped_nylium',
]);

const results: { name: string; ok: boolean; detail?: unknown }[] = [];
function check(name: string, ok: boolean, detail?: unknown): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
}

function createGenerator(seed: bigint): NoiseChunkGenerator {
  return new NoiseChunkGenerator(mc, data, seed, 'nether', true, null);
}

function biomeIdAt(chunk: LevelChunk, x: number, y: number, z: number): number {
  const section = chunk.getSection(y >> 4);
  if (!section) return -1;
  return section.biomes.get(sectionIndex(x & 15, y & 15, z & 15));
}

const generator = createGenerator(SEED);

// ------------------------------------------------------------------ settings
check('nether preset min_y is 0', generator.minY === MIN_Y, generator.minY);
check('nether preset height is 128', generator.height === HEIGHT, generator.height);
check('nether preset sea level is 32', generator.seaLevel === 32, generator.seaLevel);

const namespaced = new NoiseChunkGenerator(mc, data, SEED, 'minecraft:nether', false, null);
check('minecraft:nether resolves the same preset',
  namespaced.minY === MIN_Y && namespaced.height === HEIGHT && namespaced.seaLevel === 32,
  { minY: namespaced.minY, height: namespaced.height, seaLevel: namespaced.seaLevel });

const structureFields = [
  'jigsawStructureGenerator', 'villageGenerator', 'iglooGenerator', 'swampHutGenerator',
  'shipwreckGenerator', 'desertPyramidGenerator', 'jungleTempleGenerator', 'oceanRuinGenerator',
];
const generatorAny = generator as unknown as Record<string, unknown>;
const activeStructures = structureFields.filter((field) => generatorAny[field] != null);
check('no overworld structure generator is active in the nether', activeStructures.length === 0, activeStructures);

// ------------------------------------------------------------------ generate
const start = Date.now();
const chunks: LevelChunk[] = [];
for (let dz = 0; dz < N; dz++) {
  for (let dx = 0; dx < N; dx++) {
    const chunk = new LevelChunk(X0 + dx, Z0 + dz, MIN_Y, HEIGHT, mc);
    generator.generateChunk(chunk);
    chunks.push(chunk);
  }
}
const elapsed = Date.now() - start;
console.log(`      generated ${chunks.length} chunks in ${elapsed} ms`);

const air = mc.stateOf('air');
const lava = mc.stateOf('lava');
const netherrack = mc.stateOf('netherrack');
const bedrock = mc.stateOf('bedrock');

let columns = 0;
let bottomBedrock = 0;
let roofBedrock = 0;
let netherrackBlocks = 0;
let lavaBlocks = 0;
let lavaBelowSea = 0;
let surfaceMaterialBlocks = 0;
const surfaceByBiome = new Map<string, number>();
const blockCounts = new Map<string, number>();
const seenBiomeIds = new Set<number>();
const seenBiomeNames = new Set<string>();

for (const chunk of chunks) {
  for (let y = MIN_Y; y < MIN_Y + HEIGHT; y += 16) {
    const section = chunk.getSection(y >> 4);
    if (!section) continue;
    section.biomes.forEach((_i, id) => {
      seenBiomeIds.add(id);
      const name = biomeNameById.get(id);
      if (name) seenBiomeNames.add(name);
    });
  }

  for (let z = 0; z < 16; z++) {
    for (let x = 0; x < 16; x++) {
      columns++;
      if (chunk.getBlockState(x, 0, z) === bedrock) bottomBedrock++;
      for (let y = MIN_Y; y < MIN_Y + HEIGHT; y++) {
        const state = chunk.getBlockState(x, y, z);
        if (state === air) continue;
        if (y >= 123 && state === bedrock) roofBedrock++;
        if (state === netherrack) netherrackBlocks++;
        if (state === lava) {
          lavaBlocks++;
          if (y < generator.seaLevel) lavaBelowSea++;
        }
        const name = mc.blockOf(state).name;
        const known = blockCounts.get(name) ?? 0;
        blockCounts.set(name, known + 1);
        if (SURFACE_MATERIALS.has(name)) {
          surfaceMaterialBlocks++;
          const biomeName = biomeNameById.get(biomeIdAt(chunk, x, y, z)) ?? 'unknown';
          surfaceByBiome.set(biomeName, (surfaceByBiome.get(biomeName) ?? 0) + 1);
        }
      }
    }
  }
}

console.log(`      block totals: ${JSON.stringify(Object.fromEntries([...blockCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)))}`);
console.log(`      biomes seen: ${JSON.stringify([...seenBiomeNames])}`);
console.log(`      surface by biome: ${JSON.stringify(Object.fromEntries(surfaceByBiome))}`);

check('a bedrock floor exists at y=0 in every column', bottomBedrock === columns, {
  bottomBedrock, columns,
});
check('bedrock caps the roof (y >= 123)', roofBedrock > 0, roofBedrock);
check('the region is mostly netherrack', netherrackBlocks > 10000, netherrackBlocks);
check('lava exists below the sea level', lavaBelowSea > 0, { lavaBlocks, lavaBelowSea });

const foreignBiomes = [...seenBiomeIds].filter((id) => !allowedBiomeIds.has(id));
check('every biome cell is one of the five nether biomes', foreignBiomes.length === 0, {
  seen: [...seenBiomeIds], foreign: foreignBiomes,
});

// ------------------------------------------------------------------ carvers
const engine = (generator as unknown as {
  carverEngine: { configuredIds: string[]; configuredCount: number };
}).carverEngine;
const stats = generator.carveStats;
console.log('      carve stats: ' + JSON.stringify(stats));
console.log('      configured carvers: ' + JSON.stringify(engine.configuredIds));
check('nether_cave is configured', engine.configuredIds.includes('minecraft:nether_cave'), engine.configuredIds);
check('nether_cave carved blocks', stats.netherCaveBlocks > 0 && stats.carvedBlocks > 0, {
  netherCaveBlocks: stats.netherCaveBlocks, carvedBlocks: stats.carvedBlocks,
});

check('nether surface rules placed a surface material', surfaceMaterialBlocks > 0, {
  surfaceMaterialBlocks, byBiome: Object.fromEntries(surfaceByBiome),
});
// The two biomes with unconditional floor rules must show their material when present.
if (seenBiomeNames.has('minecraft:soul_sand_valley')) {
  const count = (surfaceByBiome.get('minecraft:soul_sand_valley') ?? 0);
  check('soul_sand_valley has soul_sand / soul_soil', count > 0, count);
}
if (seenBiomeNames.has('minecraft:basalt_deltas')) {
  const count = (surfaceByBiome.get('minecraft:basalt_deltas') ?? 0);
  check('basalt_deltas has basalt / blackstone', count > 0, count);
}

// ------------------------------------------------------------------ determinism
const again = createGenerator(SEED);
const a = new LevelChunk(X0 + 2, Z0 + 2, MIN_Y, HEIGHT, mc);
const b = new LevelChunk(X0 + 2, Z0 + 2, MIN_Y, HEIGHT, mc);
again.generateChunk(a);
again.generateChunk(b);

let blockMismatches = 0;
for (let y = MIN_Y; y < MIN_Y + HEIGHT; y++) {
  for (let z = 0; z < 16; z++) {
    for (let x = 0; x < 16; x++) {
      if (a.getBlockState(x, y, z) !== b.getBlockState(x, y, z)) blockMismatches++;
    }
  }
}
check('the same seed reproduces the nether chunk exactly', blockMismatches === 0, blockMismatches);

// ------------------------------------------------------------------ summary
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
if (failed > 0) process.exitCode = 1;
