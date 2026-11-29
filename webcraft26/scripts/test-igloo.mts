// Node test for igloos (minecraft:igloo + IglooPieces):
//
//   npx tsx scripts/test-igloo.mts
//
// Requires public/mc/structures (node scripts/build-structures.mjs). Verifies:
//   [1] structure set placement finds a snowy igloo with the template stack;
//   [2] the top template (snow blocks / ice / red bed) is materialised;
//   [3] the basement ladder shaft and laboratory (stone bricks, ladders) exist;
//   [4] structure entities (caged villager + zombie villager) are recorded;
//   [5] no structure blocks/jigsaw leak; generation is deterministic.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { MinecraftData } from '../src/vanilla/world/level/block/state/BlockState.ts';
import { LevelChunk } from '../src/vanilla/world/level/chunk/LevelChunk.ts';
import { NoiseChunkGenerator, type WorldgenData } from '../src/vanilla/world/level/levelgen/NoiseChunkGenerator.ts';
import { StructureTemplate, type StructureAssets } from '../src/vanilla/world/level/levelgen/structure/StructureTemplate.ts';
import { IglooStructureGenerator } from '../src/vanilla/world/level/levelgen/structure/IglooStructureGenerator.ts';
import { RandomSpreadPlacement, StructureRandom } from '../src/vanilla/world/level/levelgen/structure/RandomSpreadPlacement.ts';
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

const blockMeta = JSON.parse(fs.readFileSync(path.join(root, 'public/mc/blocks.json'), 'utf8'));
const mc = new MinecraftData();
mc.initMeta(blockMeta);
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
check('igloo templates extracted',
  templates.has('igloo/top') && templates.has('igloo/middle') && templates.has('igloo/bottom'),
  `templates=${templates.size}`);

const nameOf = new Array<string>(mc.stateCount);
for (let s = 0; s < mc.stateCount; s++) nameOf[s] = mc.blockOf(s).name;

const probe = new NoiseChunkGenerator(mc, data, SEED, 'overworld', false);
const igloo = new IglooStructureGenerator(
  mc,
  data as unknown as import('../src/vanilla/world/level/levelgen/structure/jigsaw/JigsawPools.ts').StructureWorldgenJson,
  assets, SEED, -64, 320,
  (x, z) => probe.computeExactSurfaceHeight(x, z) + 1,
  (x, y, z) => probe.biomeName(probe.getBiome(x, y, z)),
);
check('igloo generator enabled', igloo.enabled, '');

// ------------------------------------------------------------------ find layout

// The trail-ruins test found snowy taiga around chunk -774,-727; igloo cells are 32 apart.
const placement = new RandomSpreadPlacement(32, 8, 14357618);
let layout: ReturnType<IglooStructureGenerator['layoutFor']> = null;
outer:
for (let gx = -398; gx <= -360 && !layout; gx++) {
  for (let gz = -380; gz <= -345; gz++) {
    const candidate = placement.potentialChunk(SEED, gx * 32, gz * 32, new StructureRandom());
    const candidateLayout = igloo.layoutFor(candidate.x, candidate.z);
    if (candidateLayout && candidateLayout.pieces.length >= 3) {
      layout = candidateLayout;
      break outer;
    }
  }
}
check('snowy igloo with basement assembled', !!layout, layout
  ? `origin ${layout.originChunkX},${layout.originChunkZ} pieces=${layout.pieces.length} `
    + layout.pieces.map((p) => `${p.template.name}@${p.position.y}`).join(',')
  : 'none');
if (!layout) {
  console.log(`\n${failures} FAILURES`);
  process.exit(1);
}

// ------------------------------------------------------------------ materialise

const gen = new NoiseChunkGenerator(mc, data, SEED, 'overworld', true, assets);
let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
for (const piece of layout.pieces) {
  const [sx, , sz] = piece.template.size;
  minX = Math.min(minX, piece.position.x - 1, piece.position.x + sx);
  maxX = Math.max(maxX, piece.position.x + 1, piece.position.x + sx);
  minZ = Math.min(minZ, piece.position.z - 2, piece.position.z + sz);
  maxZ = Math.max(maxZ, piece.position.z + 2, piece.position.z + sz);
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
let structureBlocks = 0;
for (const chunk of chunks.values()) {
  for (const section of chunk.sections) {
    if (!section) continue;
    for (let i = 0; i < 4096; i++) {
      const name = nameOf[section.states.get(i)];
      counts[name] = (counts[name] ?? 0) + 1;
      if (name === 'structure_block') structureBlocks++;
    }
  }
}
const entityCounts: Record<string, number> = {};
let entityTotal = 0;
for (const chunk of chunks.values()) {
  for (const rec of chunk.entities) {
    entityCounts[rec.type] = (entityCounts[rec.type] ?? 0) + 1;
    entityTotal++;
  }
}
console.log('      igloo blocks: ' + JSON.stringify({
  snow_block: counts.snow_block ?? 0, ice: counts.ice ?? 0, red_bed: counts.red_bed ?? 0,
  stone_bricks: counts.stone_bricks ?? 0, ladder: counts.ladder ?? 0,
  structure_block: structureBlocks, villager: entityCounts.villager ?? 0,
  zombie_villager: entityCounts.zombie_villager ?? 0, entities: entityTotal,
}));

check('igloo top is materialised',
  (counts.snow_block ?? 0) > 40 && (counts.ice ?? 0) >= 1 && (counts.red_bed ?? 0) >= 1,
  `snow=${counts.snow_block ?? 0} ice=${counts.ice ?? 0} bed=${counts.red_bed ?? 0}`);
check('igloo basement is materialised',
  (counts.stone_bricks ?? 0) > 40 && (counts.ladder ?? 0) >= 1,
  `stone_bricks=${counts.stone_bricks ?? 0} ladder=${counts.ladder ?? 0}`);
check('laboratory structure entities are recorded',
  (entityCounts.villager ?? 0) >= 1 && (entityCounts.zombie_villager ?? 0) >= 1,
  JSON.stringify(entityCounts));
check('no structure_block/jigsaw leaks into the world',
  structureBlocks === 0 && (counts.jigsaw ?? 0) === 0,
  `structure_block=${structureBlocks} jigsaw=${counts.jigsaw ?? 0}`);

// ------------------------------------------------------------------ determinism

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
  check('igloo generation is deterministic', hash(a) === hash(b), `${hash(a)} vs ${hash(b)}`);
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} FAILURES`);
console.log(`igloo origin chunk: ${layout.originChunkX},${layout.originChunkZ}`);
process.exit(failures === 0 ? 0 : 1);
