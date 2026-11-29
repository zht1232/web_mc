// Node test for desert pyramids (DesertPyramidStructure + DesertPyramidPiece):
//
//   npx tsx scripts/test-desert-pyramid.mts
//
// Verifies:
//   [1] structure set placement finds a desert pyramid in a desert biome;
//   [2] the sandstone pyramid + terracotta decoration + TNT trap + treasure chests;
//   [3] the cellar room with suspicious sand;
//   [4] no jigsaw/structure blocks leak; generation is deterministic.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { MinecraftData } from '../src/vanilla/world/level/block/state/BlockState.ts';
import { LevelChunk } from '../src/vanilla/world/level/chunk/LevelChunk.ts';
import { NoiseChunkGenerator, type WorldgenData } from '../src/vanilla/world/level/levelgen/NoiseChunkGenerator.ts';
import { StructureTemplate, type StructureAssets } from '../src/vanilla/world/level/levelgen/structure/StructureTemplate.ts';
import { DesertPyramidStructureGenerator } from '../src/vanilla/world/level/levelgen/structure/DesertPyramidStructureGenerator.ts';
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
const pyramid = new DesertPyramidStructureGenerator(
  mc, data as unknown as StructureWorldgenJson, assets.biomeTags, SEED, -64, 320, 63,
  (x, z) => probe.computeExactSurfaceHeight(x, z) + 1,
  (x, y, z) => probe.biomeName(probe.getBiome(x, y, z)),
);
check('desert pyramid generator enabled', pyramid.enabled, '');

// ------------------------------------------------------------------ find layout

const placement = new RandomSpreadPlacement(32, 8, 14357617);
const seenCells = new Set<string>();
const isDesert = (biome: string): boolean => /(desert|badlands)/.test(biome);
let layout: ReturnType<DesertPyramidStructureGenerator['layoutFor']> = null;
outer:
for (let step = 0; step <= 8 && !layout; step++) {
  const radius = 4096 * (step + 1);
  for (let bx = -radius; bx <= radius && !layout; bx += 64) {
    for (let bz = -radius; bz <= radius; bz += 64) {
      const biome = probe.biomeName(probe.getBiome(bx, 80, bz));
      if (!isDesert(biome)) continue;
      const gx = Math.floor(bx / 32);
      const gz = Math.floor(bz / 32);
      const cellKey = `${gx},${gz}`;
      if (seenCells.has(cellKey)) continue;
      seenCells.add(cellKey);
      const candidate = placement.potentialChunk(SEED, gx * 32, gz * 32, new StructureRandom());
      const candidateLayout = pyramid.layoutFor(candidate.x, candidate.z);
      if (!candidateLayout) continue;
      // Prefer a pyramid whose whole footprint is desert (a border pyramid is valid vanilla but
      // makes a poor visual/test reference).
      const samples: [number, number][] = [
        [candidateLayout.minX + 10, candidateLayout.minZ + 10],
        [candidateLayout.minX + 2, candidateLayout.minZ + 2],
        [candidateLayout.minX + 18, candidateLayout.minZ + 2],
        [candidateLayout.minX + 2, candidateLayout.minZ + 18],
        [candidateLayout.minX + 18, candidateLayout.minZ + 18],
      ];
      if (samples.every(([x, z]) => isDesert(probe.biomeName(probe.getBiome(x, 80, z))))) {
        layout = candidateLayout;
        break outer;
      }
    }
  }
}
check('desert pyramid assembled', !!layout, layout
  ? `origin ${layout.originChunkX},${layout.originChunkZ} y=${layout.y} orientation=${layout.orientation}`
  : 'none');
if (!layout) {
  console.log(`\n${failures} FAILURES`);
  process.exit(1);
}
{
  const centerBiome = probe.biomeName(probe.getBiome(layout.minX + 10, layout.y, layout.minZ + 10));
  check('pyramid is placed in a desert biome', /(desert|badlands)/.test(centerBiome), centerBiome);
}

// ------------------------------------------------------------------ materialise

const gen = new NoiseChunkGenerator(mc, data, SEED, 'overworld', true, assets);
const chunks = new Map<string, LevelChunk>();
for (let cx = Math.floor(layout.minX / 16) - 1; cx <= Math.floor((layout.minX + 20) / 16) + 1; cx++) {
  for (let cz = Math.floor(layout.minZ / 16) - 1; cz <= Math.floor((layout.minZ + 20) / 16) + 1; cz++) {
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
console.log('      pyramid blocks: ' + JSON.stringify({
  sandstone: counts.sandstone ?? 0, cut_sandstone: counts.cut_sandstone ?? 0,
  chiseled_sandstone: counts.chiseled_sandstone ?? 0, sandstone_stairs: counts.sandstone_stairs ?? 0,
  orange_terracotta: counts.orange_terracotta ?? 0, blue_terracotta: counts.blue_terracotta ?? 0,
  tnt: counts.tnt ?? 0, chest: counts.chest ?? 0, suspicious_sand: counts.suspicious_sand ?? 0,
  jigsaw: counts.jigsaw ?? 0, structure_block: counts.structure_block ?? 0,
}));
check('pyramid sandstone body is generated',
  (counts.sandstone ?? 0) > 800 && (counts.cut_sandstone ?? 0) > 30
  && (counts.chiseled_sandstone ?? 0) > 10 && (counts.sandstone_stairs ?? 0) >= 10,
  `sandstone=${counts.sandstone ?? 0} cut=${counts.cut_sandstone ?? 0} `
  + `chiseled=${counts.chiseled_sandstone ?? 0} stairs=${counts.sandstone_stairs ?? 0}`);
check('pyramid decoration is generated',
  (counts.orange_terracotta ?? 0) > 20 && (counts.blue_terracotta ?? 0) >= 1,
  `orange=${counts.orange_terracotta ?? 0} blue=${counts.blue_terracotta ?? 0}`);
check('treasure room TNT trap and chests are generated',
  (counts.tnt ?? 0) >= 8 && (counts.chest ?? 0) >= 4,
  `tnt=${counts.tnt ?? 0} chest=${counts.chest ?? 0}`);
check('cellar suspicious sand is generated', (counts.suspicious_sand ?? 0) >= 1,
  `suspicious_sand=${counts.suspicious_sand ?? 0}`);
check('no jigsaw/structure blocks leak',
  (counts.jigsaw ?? 0) === 0 && (counts.structure_block ?? 0) === 0,
  `jigsaw=${counts.jigsaw ?? 0} structure_block=${counts.structure_block ?? 0}`);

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
  check('pyramid generation is deterministic', hash(a) === hash(b), `${hash(a)} vs ${hash(b)}`);
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} FAILURES`);
console.log(`desert pyramid origin chunk: ${layout.originChunkX},${layout.originChunkZ}`);
process.exit(failures === 0 ? 0 : 1);
