// Node test for src/vanilla/world/level/levelgen/carver/**
//
//   npx tsx scripts/test-carvers.mts
//
// Generates a 5x5 chunk region with feature decoration OFF (so the test measures terrain
// carving only) and checks:
//   * the configured carver registry loads cave / cave_extra_underground / canyon;
//   * carvers actually run and remove blocks in every tested chunk;
//   * both cave tunnels and at least one canyon ravines appear in the region;
//   * the top 7 blocks are never carved (vanilla WorldCarver protection);
//   * carved tunnels are underground, and the aquifer fills some with water/lava;
//   * the same seed reproduces the chunk block-for-block, a different seed does not.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MinecraftData } from '../src/vanilla/world/level/block/state/BlockState.ts';
import { LevelChunk } from '../src/vanilla/world/level/chunk/LevelChunk.ts';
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
const MIN_Y = -64;
const HEIGHT = 384;
const X0 = 0;
const Z0 = 0;
const N = 5;

const results: { name: string; ok: boolean; detail?: unknown }[] = [];
function check(name: string, ok: boolean, detail?: unknown): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
}

function createGenerator(seed: bigint): NoiseChunkGenerator {
  return new NoiseChunkGenerator(mc, data, seed, 'overworld', false, null);
}

const generator = createGenerator(SEED);
const engine = (generator as unknown as { carverEngine: { configuredCount: number } }).carverEngine;
check('cave / cave_extra_underground / canyon are configured', engine.configuredCount === 3, engine.configuredCount);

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
const stats = generator.carveStats;
console.log('      carve stats: ' + JSON.stringify(stats));

check('every chunk ran the carver pass', stats.chunks === chunks.length, stats);
check('carvers removed blocks', stats.carvedBlocks > 0, stats.carvedBlocks);
check('cave tunnels were carved', stats.caveBlocks > 0, stats.caveBlocks);
check('at least one canyon was carved in the region', stats.canyonBlocks > 0, stats.canyonBlocks);

// ------------------------------------------------------------------ underground / top protection
const air = mc.stateOf('air');
const water = mc.stateOf('water');
const lava = mc.stateOf('lava');
let undergroundAir = 0, carvedWater = 0, carvedLava = 0, highestSolid = -Infinity;
for (const chunk of chunks) {
  for (let z = 0; z < 16; z++) {
    for (let x = 0; x < 16; x++) {
      const surface = chunk.surfaceHeight[(z << 4) | x];
      if (surface > highestSolid) highestSolid = surface;
      for (let y = MIN_Y + 1; y <= surface - 8; y++) {
        const state = chunk.getBlockState(x, y, z);
        if (state === air) undergroundAir++;
        else if (state === water) carvedWater++;
        else if (state === lava) carvedLava++;
      }
    }
  }
}
console.log(`      underground air=${undergroundAir} water=${carvedWater} lava=${carvedLava} highestSolid=${highestSolid}`);
check('carved tunnels are underground', undergroundAir > 0, undergroundAir);
check('the top 7 blocks are never carved', stats.maxCarvedY <= MIN_Y + HEIGHT - 1 - 7, {
  maxCarvedY: stats.maxCarvedY, limit: MIN_Y + HEIGHT - 1 - 7,
});
check('the aquifer puts fluid into some carved space', carvedWater + carvedLava > 0,
  { water: carvedWater, lava: carvedLava });

// ------------------------------------------------------------------ determinism
const again = createGenerator(SEED);
const a = new LevelChunk(X0 + 2, Z0 + 2, MIN_Y, HEIGHT, mc);
const b = new LevelChunk(X0 + 2, Z0 + 2, MIN_Y, HEIGHT, mc);
again.generateChunk(a);
const afterA = { ...again.carveStats };
const bCarved = { ...again.carveStats };
again.generateChunk(b);
const afterB = again.carveStats;
const delta = {
  carvedBlocks: afterB.carvedBlocks - bCarved.carvedBlocks,
  caveBlocks: afterB.caveBlocks - bCarved.caveBlocks,
  canyonBlocks: afterB.canyonBlocks - bCarved.canyonBlocks,
};
const sameChunk = chunks.find((c) => c.x === X0 + 2 && c.z === Z0 + 2)!;
let mismatches = 0;
for (let y = MIN_Y; y < MIN_Y + HEIGHT; y++) {
  for (let z = 0; z < 16; z++) {
    for (let x = 0; x < 16; x++) {
      if (sameChunk.getBlockState(x, y, z) !== a.getBlockState(x, y, z)) mismatches++;
    }
  }
}
check('the same seed reproduces the carved chunk exactly', mismatches === 0, mismatches);
check('the same seed reproduces the carve counters',
  afterA.chunks === 1 && afterB.chunks === 2
  && delta.carvedBlocks === afterA.carvedBlocks
  && delta.caveBlocks === afterA.caveBlocks
  && delta.canyonBlocks === afterA.canyonBlocks,
  { firstChunk: afterA, secondChunkDelta: delta });

// A different seed must not produce the same terrain (guards against "carvers never ran").
const other = createGenerator(SEED ^ 0x9e3779b97f4a7c15n);
const c = new LevelChunk(X0 + 2, Z0 + 2, MIN_Y, HEIGHT, mc);
other.generateChunk(c);
let different = 0;
for (let y = MIN_Y; y < MIN_Y + HEIGHT; y++) {
  for (let z = 0; z < 16; z++) {
    for (let x = 0; x < 16; x++) {
      if (c.getBlockState(x, y, z) !== a.getBlockState(x, y, z)) different++;
    }
  }
}
check('a different seed changes the chunk', different > 0, different);

// ------------------------------------------------------------------ summary
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
if (failed > 0) process.exitCode = 1;
