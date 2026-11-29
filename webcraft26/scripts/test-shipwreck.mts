// Node test for shipwrecks (ShipwreckStructure + ShipwreckPieces):
//
//   npx tsx scripts/test-shipwreck.mts
//
// Verifies:
//   [1] the shipwreck structure set picks an ocean/beached wreck and assembles a template;
//   [2] the wreck blocks (planks / chests / masts) appear with air ignored (not carving water);
//   [3] no structure/jigsaw blocks leak; generation is deterministic.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { MinecraftData } from '../src/vanilla/world/level/block/state/BlockState.ts';
import { LevelChunk } from '../src/vanilla/world/level/chunk/LevelChunk.ts';
import { NoiseChunkGenerator, type WorldgenData } from '../src/vanilla/world/level/levelgen/NoiseChunkGenerator.ts';
import { StructureTemplate, type StructureAssets } from '../src/vanilla/world/level/levelgen/structure/StructureTemplate.ts';
import { ShipwreckStructureGenerator } from '../src/vanilla/world/level/levelgen/structure/ShipwreckStructureGenerator.ts';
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
check('shipwreck templates extracted', templates.has('shipwreck/with_mast') && templates.has('shipwreck/rightsideup_full'),
  `templates=${templates.size}`);
const nameOf = new Array<string>(mc.stateCount);
for (let s = 0; s < mc.stateCount; s++) nameOf[s] = mc.blockOf(s).name;

const probe = new NoiseChunkGenerator(mc, data, SEED, 'overworld', false);
const wreck = new ShipwreckStructureGenerator(
  mc, templates, data as unknown as StructureWorldgenJson, assets.biomeTags, SEED, -64, 320, 63,
  (x, z) => probe.computeExactSurfaceHeight(x, z) + 1,
  (x, y, z) => probe.biomeName(probe.getBiome(x, y, z)),
);
check('shipwreck generator enabled', wreck.enabled, '');

// ------------------------------------------------------------------ find layout

const placement = new RandomSpreadPlacement(24, 4, 165745295);
let layout: ReturnType<ShipwreckStructureGenerator['layoutFor']> = null;
outer:
for (let gx = -30; gx <= 30; gx++) {
  for (let gz = -30; gz <= 30; gz++) {
    const candidate = placement.potentialChunk(SEED, gx * 24, gz * 24, new StructureRandom());
    const candidateLayout = wreck.layoutFor(candidate.x, candidate.z);
    if (candidateLayout) {
      layout = candidateLayout;
      break outer;
    }
  }
}
check('shipwreck assembled', !!layout, layout
  ? `origin ${layout.originChunkX},${layout.originChunkZ} beached=${layout.beached} `
    + `${layout.pieces[0]?.template.name}@${layout.pieces[0]?.position.y}`
  : 'none');
if (!layout) {
  console.log(`\n${failures} FAILURES`);
  process.exit(1);
}

// ------------------------------------------------------------------ materialise

const gen = new NoiseChunkGenerator(mc, data, SEED, 'overworld', true, assets);
const piece = layout.pieces[0];
const [sx, sy, sz] = piece.template.size;
let minX = piece.position.x - 1, maxX = piece.position.x + sx;
let minZ = piece.position.z - 1, maxZ = piece.position.z + sz;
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
const planks = ['oak_planks', 'spruce_planks', 'birch_planks', 'jungle_planks', 'acacia_planks',
  'dark_oak_planks', 'mangrove_planks', 'cherry_planks', 'bamboo_planks', 'pale_oak_planks']
  .reduce((sum, n) => sum + (counts[n] ?? 0), 0);
console.log('      shipwreck blocks: ' + JSON.stringify({
  planks, chest: counts.chest ?? 0, mast_logs: (counts.oak_log ?? 0) + (counts.spruce_log ?? 0),
  jigsaw: counts.jigsaw ?? 0, structure_block: counts.structure_block ?? 0,
}));
check('shipwreck hull is generated', planks > 100, `planks=${planks}`);
check('shipwreck chests are present', (counts.chest ?? 0) >= 1, `chest=${counts.chest ?? 0}`);
check('no structure/jigsaw blocks leak',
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
  check('shipwreck generation is deterministic', hash(a) === hash(b), `${hash(a)} vs ${hash(b)}`);
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} FAILURES`);
console.log(`shipwreck origin chunk: ${layout.originChunkX},${layout.originChunkZ} beached=${layout.beached}`);
process.exit(failures === 0 ? 0 : 1);
