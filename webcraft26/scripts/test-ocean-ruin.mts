// Node test for ocean ruins (OceanRuinStructure + OceanRuinPieces):
//
//   npx tsx scripts/test-ocean-ruin.mts
//
// Verifies:
//   [1] the ocean ruins structure set picks cold/warm ruins and assembles the main piece
//       (plus an optional cluster);
//   [2] the ruin materials (stone bricks / sandstone) appear in generated chunks;
//   [3] no jigsaw/structure blocks leak; generation is deterministic.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { MinecraftData } from '../src/vanilla/world/level/block/state/BlockState.ts';
import { LevelChunk } from '../src/vanilla/world/level/chunk/LevelChunk.ts';
import { NoiseChunkGenerator, type WorldgenData } from '../src/vanilla/world/level/levelgen/NoiseChunkGenerator.ts';
import { StructureTemplate, type StructureAssets } from '../src/vanilla/world/level/levelgen/structure/StructureTemplate.ts';
import { OceanRuinStructureGenerator } from '../src/vanilla/world/level/levelgen/structure/OceanRuinStructureGenerator.ts';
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
check('ocean ruin templates extracted', templates.has('underwater_ruin/warm_1')
  && templates.has('underwater_ruin/big_brick_1'), `templates=${templates.size}`);
const nameOf = new Array<string>(mc.stateCount);
for (let s = 0; s < mc.stateCount; s++) nameOf[s] = mc.blockOf(s).name;

const probe = new NoiseChunkGenerator(mc, data, SEED, 'overworld', false);
const ruin = new OceanRuinStructureGenerator(
  mc, templates, data as unknown as StructureWorldgenJson, assets.biomeTags, SEED, -64, 320,
  (x, z) => probe.computeExactSurfaceHeight(x, z) + 1,
  (x, y, z) => probe.biomeName(probe.getBiome(x, y, z)),
);
check('ocean ruin generator enabled', ruin.enabled, '');

const placement = new RandomSpreadPlacement(20, 8, 14357621);
let layout: ReturnType<OceanRuinStructureGenerator['layoutFor']> = null;
outer:
for (let gx = -40; gx <= 40; gx++) {
  for (let gz = -40; gz <= 40; gz++) {
    const candidate = placement.potentialChunk(SEED, gx * 20, gz * 20, new StructureRandom());
    const candidateLayout = ruin.layoutFor(candidate.x, candidate.z);
    if (candidateLayout && candidateLayout.pieces.length >= 1) {
      layout = candidateLayout;
      break outer;
    }
  }
}
check('ocean ruin assembled', !!layout, layout
  ? `origin ${layout.originChunkX},${layout.originChunkZ} pieces=${layout.pieces.length} `
    + layout.pieces.map((p) => `${p.template.name}@${p.position.y}`).join(',')
  : 'none');
if (!layout) {
  console.log(`\n${failures} FAILURES`);
  process.exit(1);
}

const gen = new NoiseChunkGenerator(mc, data, SEED, 'overworld', true, assets);
let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
for (const piece of layout.pieces) {
  const [sx, , sz] = piece.template.size;
  minX = Math.min(minX, piece.position.x - 1, piece.position.x + sx);
  maxX = Math.max(maxX, piece.position.x + 1, piece.position.x + sx);
  minZ = Math.min(minZ, piece.position.z - 1, piece.position.z + sz);
  maxZ = Math.max(maxZ, piece.position.z + 1, piece.position.z + sz);
}
const chunks = new Map<string, LevelChunk>();
for (let cx = Math.floor(minX / 16) - 1; cx <= Math.floor(maxX / 16) + 1; cx++) {
  for (let cz = Math.floor(minZ / 16) - 1; cz <= Math.floor(maxZ / 16) + 1; cz++) {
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
const bricks = (counts.stone_bricks ?? 0) + (counts.mossy_stone_bricks ?? 0)
  + (counts.cracked_stone_bricks ?? 0);
const sandstone = (counts.sandstone ?? 0) + (counts.cut_sandstone ?? 0)
  + (counts.chiseled_sandstone ?? 0);
console.log('      ocean ruin blocks: ' + JSON.stringify({
  stone_bricks: counts.stone_bricks ?? 0, mossy_stone_bricks: counts.mossy_stone_bricks ?? 0,
  cracked_stone_bricks: counts.cracked_stone_bricks ?? 0,
  sandstone, jigsaw: counts.jigsaw ?? 0, structure_block: counts.structure_block ?? 0,
}));
check('ruin materials are generated', bricks + sandstone > 50,
  `bricks=${bricks} sandstone=${sandstone}`);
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
  check('ocean ruin generation is deterministic', hash(a) === hash(b), `${hash(a)} vs ${hash(b)}`);
}
console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} FAILURES`);
console.log(`ocean ruin origin chunk: ${layout.originChunkX},${layout.originChunkZ}`);
process.exit(failures === 0 ? 0 : 1);
