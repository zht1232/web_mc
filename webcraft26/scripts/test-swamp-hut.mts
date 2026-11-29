// Node test for swamp huts (SwampHutStructure + SwampHutPiece):
//
//   npx tsx scripts/test-swamp-hut.mts
//
// Verifies:
//   [1] structure set placement finds a swamp hut;
//   [2] the procedural spruce shell / roof stairs / cauldron / crafting table / potted mushroom;
//   [3] the witch and black cat are recorded as chunk entities;
//   [4] no jigsaw leaks; generation is deterministic.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { MinecraftData } from '../src/vanilla/world/level/block/state/BlockState.ts';
import { LevelChunk } from '../src/vanilla/world/level/chunk/LevelChunk.ts';
import { NoiseChunkGenerator, type WorldgenData } from '../src/vanilla/world/level/levelgen/NoiseChunkGenerator.ts';
import { StructureTemplate, type StructureAssets } from '../src/vanilla/world/level/levelgen/structure/StructureTemplate.ts';
import { SwampHutStructureGenerator } from '../src/vanilla/world/level/levelgen/structure/SwampHutStructureGenerator.ts';
import { RandomSpreadPlacement, StructureRandom } from '../src/vanilla/world/level/levelgen/structure/RandomSpreadPlacement.ts';
import type { StructureWorldgenJson } from '../src/vanilla/world/level/levelgen/structure/jigsaw/JigsawPools.ts';
import { read } from '../src/vanilla/nbt/NbtIo.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const STRUCT_DIR = path.join(root, 'public/mc/structures');
const SEED = 0x2602c0den;

let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
}
function readArrayBuffer(file: string): ArrayBuffer {
  const buf = fs.readFileSync(file);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

if (!fs.existsSync(path.join(STRUCT_DIR, 'index.json'))) {
  console.log('SKIP: public/mc/structures missing - run `node scripts/build-structures.mjs` first');
  process.exit(0);
}

const mc = new MinecraftData();
mc.initMeta(JSON.parse(fs.readFileSync(path.join(root, 'public/mc/blocks.json'), 'utf8')));
mc.initBinary(readArrayBuffer(path.join(root, 'public/mc/blocks.bin')));
const data = JSON.parse(fs.readFileSync(path.join(root, 'public/mc/worldgen.json'), 'utf8')) as WorldgenData;
const tagsJson = JSON.parse(fs.readFileSync(path.join(root, 'public/mc/tags.json'), 'utf8'));
(data as { blockTags?: Record<string, string[]> }).blockTags = (tagsJson.block as Record<string, string[]>) ?? {};

const index = JSON.parse(fs.readFileSync(path.join(STRUCT_DIR, 'index.json'), 'utf8')) as {
  templates: string[]; biomeTags: Record<string, string[]>;
};
const templates = new Map<string, StructureTemplate>();
for (const name of index.templates) {
  templates.set(name, StructureTemplate.fromNbt(
    name, read(zlib.gunzipSync(fs.readFileSync(path.join(STRUCT_DIR, name + '.nbt')))), mc));
}
const assets: StructureAssets = { templates, biomeTags: index.biomeTags, count: templates.size };
const nameOf = new Array<string>(mc.stateCount);
for (let s = 0; s < mc.stateCount; s++) nameOf[s] = mc.blockOf(s).name;

const probe = new NoiseChunkGenerator(mc, data, SEED, 'overworld', false);
const hut = new SwampHutStructureGenerator(
  mc, data as unknown as StructureWorldgenJson, assets.biomeTags, SEED, -64, 320, 63,
  (x, z) => probe.computeExactSurfaceHeight(x, z) + 1,
  (x, y, z) => probe.biomeName(probe.getBiome(x, y, z)),
);
check('swamp hut generator enabled', hut.enabled, '');

// ------------------------------------------------------------------ find layout

const placement = new RandomSpreadPlacement(32, 8, 14357620);
let layout: ReturnType<SwampHutStructureGenerator['layoutFor']> = null;
outer:
for (let gx = -24; gx <= 24; gx++) {
  for (let gz = -24; gz <= 24; gz++) {
    const candidate = placement.potentialChunk(SEED, gx * 32, gz * 32, new StructureRandom());
    const candidateLayout = hut.layoutFor(candidate.x, candidate.z);
    if (candidateLayout) {
      layout = candidateLayout;
      break outer;
    }
  }
}
check('swamp hut assembled', !!layout, layout
  ? `origin ${layout.originChunkX},${layout.originChunkZ} y=${layout.y} orientation=${layout.orientation} `
    + `bbox=${layout.box.minX}..${layout.box.maxX},${layout.box.minY}..${layout.box.maxY},${layout.box.minZ}..${layout.box.maxZ}`
  : 'none');
if (!layout) {
  console.log(`\n${failures} FAILURES`);
  process.exit(1);
}

// ------------------------------------------------------------------ materialise

const gen = new NoiseChunkGenerator(mc, data, SEED, 'overworld', true, assets);
const chunks = new Map<string, LevelChunk>();
for (let cx = Math.floor(layout.box.minX / 16) - 1; cx <= Math.floor(layout.box.maxX / 16) + 1; cx++) {
  for (let cz = Math.floor(layout.box.minZ / 16) - 1; cz <= Math.floor(layout.box.maxZ / 16) + 1; cz++) {
    const chunk = new LevelChunk(cx, cz, -64, 384, mc);
    gen.generateChunk(chunk);
    chunks.set(`${cx},${cz}`, chunk);
  }
}
const counts: Record<string, number> = {};
for (const chunk of chunks.values()) {
  for (const section of chunk.sections) {
    if (!section) continue;
    for (let i = 0; i < 4096; i++) {
      const n = nameOf[section.states.get(i)];
      counts[n] = (counts[n] ?? 0) + 1;
    }
  }
}
const entityCounts: Record<string, number> = {};
for (const chunk of chunks.values()) {
  for (const rec of chunk.entities) entityCounts[rec.type] = (entityCounts[rec.type] ?? 0) + 1;
}
console.log('      swamp hut blocks: ' + JSON.stringify({
  spruce_planks: counts.spruce_planks ?? 0, oak_log: counts.oak_log ?? 0,
  oak_fence: counts.oak_fence ?? 0, spruce_stairs: counts.spruce_stairs ?? 0,
  potted_red_mushroom: counts.potted_red_mushroom ?? 0,
  crafting_table: counts.crafting_table ?? 0, cauldron: counts.cauldron ?? 0,
  witch: entityCounts.witch ?? 0, cat: entityCounts.cat ?? 0,
}));
check('swamp hut shell is generated',
  (counts.spruce_planks ?? 0) > 70 && (counts.oak_log ?? 0) >= 4
  && (counts.oak_fence ?? 0) >= 4 && (counts.spruce_stairs ?? 0) >= 24,
  `planks=${counts.spruce_planks ?? 0} logs=${counts.oak_log ?? 0} `
  + `fences=${counts.oak_fence ?? 0} stairs=${counts.spruce_stairs ?? 0}`);
check('swamp hut interior blocks are generated',
  (counts.potted_red_mushroom ?? 0) === 1 && (counts.crafting_table ?? 0) === 1
  && (counts.cauldron ?? 0) === 1,
  `potted=${counts.potted_red_mushroom ?? 0} table=${counts.crafting_table ?? 0} cauldron=${counts.cauldron ?? 0}`);
check('witch and black cat are recorded',
  (entityCounts.witch ?? 0) === 1 && (entityCounts.cat ?? 0) === 1, JSON.stringify(entityCounts));
check('no technical jigsaw blocks', (counts.jigsaw ?? 0) === 0, `jigsaw=${counts.jigsaw ?? 0}`);

{
  const again = new NoiseChunkGenerator(mc, data, SEED, 'overworld', true, assets);
  const a = chunks.get(`${layout.originChunkX},${layout.originChunkZ}`)!;
  const b = new LevelChunk(layout.originChunkX, layout.originChunkZ, -64, 384, mc);
  again.generateChunk(b);
  const hash = (chunk: LevelChunk): string => {
    let h = 0x811c9dc5;
    for (const section of chunk.sections) {
      if (!section) continue;
      for (let i = 0; i < 4096; i++) {
        h ^= section.states.get(i) & 0xff; h = Math.imul(h, 16777619) >>> 0;
        h ^= (section.states.get(i) >>> 8) & 0xff; h = Math.imul(h, 16777619) >>> 0;
      }
    }
    return h.toString(16);
  };
  check('swamp hut generation is deterministic', hash(a) === hash(b), `${hash(a)} vs ${hash(b)}`);
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} FAILURES`);
console.log(`swamp hut origin chunk: ${layout.originChunkX},${layout.originChunkZ}`);
process.exit(failures === 0 ? 0 : 1);
