// Node test for the non-village jigsaw structures:
//
//   npx tsx scripts/test-jigsaw-structures.mts
//
// Requires public/mc/structures (node scripts/build-structures.mjs). Verifies:
//   [1] pillager outpost: structure set placement + jigsaw assembly + watchtower blocks
//   [2] trail ruins: assembly + mud brick / gravel ruins.
//   [3] non-legacy single_pool_elements place their air cells (terrain carving)
//   [4] no technical jigsaw blocks leak into the world; generation is deterministic

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { MinecraftData } from '../src/vanilla/world/level/block/state/BlockState.ts';
import { LevelChunk } from '../src/vanilla/world/level/chunk/LevelChunk.ts';
import { NoiseChunkGenerator, type WorldgenData } from '../src/vanilla/world/level/levelgen/NoiseChunkGenerator.ts';
import {
  StructureTemplate, type StructureAssets,
} from '../src/vanilla/world/level/levelgen/structure/StructureTemplate.ts';
import {
  JigsawStructuresGenerator, extractJigsawData,
} from '../src/vanilla/world/level/levelgen/structure/JigsawStructuresGenerator.ts';
import { StructureRandom } from '../src/vanilla/world/level/levelgen/structure/RandomSpreadPlacement.ts';
import { read } from '../src/vanilla/nbt/NbtIo.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const STRUCT_DIR = path.join(root, 'public/mc/structures');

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

const nameOf = new Array<string>(mc.stateCount);
for (let s = 0; s < mc.stateCount; s++) nameOf[s] = mc.blockOf(s).name;

const SEED = 0x2602c0den;
const probe = new NoiseChunkGenerator(mc, data, SEED, 'overworld', false);
const jigsaw = new JigsawStructuresGenerator(
  mc, extractJigsawData(data as unknown as Record<string, unknown>), assets, SEED, -64, 320,
  (x, z) => probe.computeExactSurfaceHeight(x, z) + 1,
  (x, y, z) => probe.biomeName(probe.getBiome(x, y, z)),
);

// ------------------------------------------------------------------ find layouts

function findLayout(setId: string, radiusCells: number): ReturnType<JigsawStructuresGenerator['layoutFor']> {
  const set = extractJigsawData(data as unknown as Record<string, unknown>).sets.find((s) => s.id === setId);
  if (!set) return null;
  for (let gx = -radiusCells; gx <= radiusCells; gx++) {
    for (let gz = -radiusCells; gz <= radiusCells; gz++) {
      const candidate = set.placement.potentialChunk(SEED, gx * 32, gz * 32, new StructureRandom());
      const layout = jigsaw.layoutFor(setId, candidate.x, candidate.z);
      if (layout) return layout;
    }
  }
  return null;
}

const outpost = findLayout('minecraft:pillager_outposts', 12);
check('pillager outpost assembled', !!outpost, outpost
  ? `${outpost.structureId} origin ${outpost.originChunkX},${outpost.originChunkZ} y=${outpost.anchorY} `
    + `pieces=${outpost.pieces.length}`
  : 'none');
const trail = findLayout('minecraft:trail_ruins', 24);
check('trail ruins assembled', !!trail, trail
  ? `${trail.structureId} origin ${trail.originChunkX},${trail.originChunkZ} y=${trail.anchorY} `
    + `pieces=${trail.pieces.length}`
  : 'none');
if (!outpost || !trail) {
  console.log(`\n${failures} FAILURES`);
  process.exit(1);
}

// ------------------------------------------------------------------ materialise

const gen = new NoiseChunkGenerator(mc, data, SEED, 'overworld', true, assets);

interface Area {
  chunks: Map<string, LevelChunk>;
  minX: number; minZ: number; maxX: number; maxZ: number;
}

function generateAround(layout: NonNullable<typeof outpost>): Area {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const piece of layout.pieces) {
    minX = Math.min(minX, piece.box.minX); maxX = Math.max(maxX, piece.box.maxX);
    minZ = Math.min(minZ, piece.box.minZ); maxZ = Math.max(maxZ, piece.box.maxZ);
  }
  const cx0 = Math.floor(minX / 16) - 1, cx1 = Math.floor(maxX / 16) + 1;
  const cz0 = Math.floor(minZ / 16) - 1, cz1 = Math.floor(maxZ / 16) + 1;
  const chunks = new Map<string, LevelChunk>();
  for (let cx = cx0; cx <= cx1; cx++) {
    for (let cz = cz0; cz <= cz1; cz++) {
      const chunk = new LevelChunk(cx, cz, -64, 384, mc);
      gen.generateChunk(chunk);
      chunks.set(`${cx},${cz}`, chunk);
    }
  }
  return { chunks, minX, minZ, maxX, maxZ };
}

function countBlocks(area: Area): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const chunk of area.chunks.values()) {
    for (const section of chunk.sections) {
      if (!section) continue;
      for (let i = 0; i < 4096; i++) {
        const name = nameOf[section.states.get(i)];
        counts[name] = (counts[name] ?? 0) + 1;
      }
    }
  }
  return counts;
}

const outpostArea = generateAround(outpost);
const outpostCounts = countBlocks(outpostArea);
console.log('      outpost blocks: ' + JSON.stringify({
  dark_oak_planks: outpostCounts.dark_oak_planks ?? 0,
  dark_oak_log: outpostCounts.dark_oak_log ?? 0,
  cobblestone: (outpostCounts.cobblestone ?? 0) + (outpostCounts.mossy_cobblestone ?? 0),
  white_wall_banner: outpostCounts.white_wall_banner ?? 0,
  jigsaw: outpostCounts.jigsaw ?? 0,
}));
check('outpost watchtower blocks are generated',
  (outpostCounts.dark_oak_planks ?? 0) > 100
  && (outpostCounts.cobblestone ?? 0) + (outpostCounts.mossy_cobblestone ?? 0) > 50
  && (outpostCounts.white_wall_banner ?? 0) >= 1,
  `planks=${outpostCounts.dark_oak_planks ?? 0} `
  + `cobble=${(outpostCounts.cobblestone ?? 0) + (outpostCounts.mossy_cobblestone ?? 0)} `
  + `banner=${outpostCounts.white_wall_banner ?? 0}`);
check('no jigsaw blocks in the outpost', (outpostCounts.jigsaw ?? 0) === 0,
  `jigsaw=${outpostCounts.jigsaw ?? 0}`);

const trailArea = generateAround(trail);
const trailCounts = countBlocks(trailArea);
console.log('      trail ruins blocks: ' + JSON.stringify({
  mud_bricks: trailCounts.mud_bricks ?? 0,
  gravel: trailCounts.gravel ?? 0,
  terracotta: (trailCounts.blue_terracotta ?? 0) + (trailCounts.yellow_terracotta ?? 0)
    + (trailCounts.red_terracotta ?? 0),
  jigsaw: trailCounts.jigsaw ?? 0,
}));
check('trail ruins blocks are generated',
  (trailCounts.mud_bricks ?? 0) > 50 && (trailCounts.gravel ?? 0) > 50,
  `mud_bricks=${trailCounts.mud_bricks ?? 0} gravel=${trailCounts.gravel ?? 0}`);
check('no jigsaw blocks in the trail ruins', (trailCounts.jigsaw ?? 0) === 0,
  `jigsaw=${trailCounts.jigsaw ?? 0}`);

// ------------------------------------------------------------------ air carving

{
  // The outpost watchtower is mostly air; at the structure's base plate the template's air
  // cells must replace the terrain column the tower stands on (vanilla single_pool_element).
  const airPart = outpost.pieces.find((p) => p.element.parts[0]?.template.name === 'pillager_outpost/watchtower');
  const part = airPart?.element.parts[0]?.template;
  let carved = 0;
  let sampled = 0;
  if (airPart && part) {
    const rotation = airPart.rotation;
    const rotate = (x: number, y: number, z: number): [number, number, number] =>
      rotation === 1 ? [-z, y, x] : rotation === 2 ? [-x, y, -z] : rotation === 3 ? [z, y, -x] : [x, y, z];
    for (const b of part.blocks) {
      if (!part.paletteAir[b.palette]) continue;
      const [dx, dy, dz] = rotate(b.x, b.y, b.z);
      const x = airPart.position.x + dx;
      const y = airPart.position.y + dy;
      const z = airPart.position.z + dz;
      const chunk = outpostArea.chunks.get(`${Math.floor(x / 16)},${Math.floor(z / 16)}`);
      if (!chunk) continue;
      const state = chunk.getBlockState(((x % 16) + 16) % 16, y, ((z % 16) + 16) % 16);
      if (mc.isAir(state)) carved++;
      sampled++;
    }
  }
  check('outpost air cells carve the terrain', sampled > 0 && carved / sampled > 0.85,
    `air=${carved}/${sampled}`);
}

// ------------------------------------------------------------------ determinism

{
  const again = new NoiseChunkGenerator(mc, data, SEED, 'overworld', true, assets);
  const chunkA = outpostArea.chunks.get(`${outpost.originChunkX},${outpost.originChunkZ}`)!;
  const chunkB = new LevelChunk(outpost.originChunkX, outpost.originChunkZ, -64, 384, mc);
  again.generateChunk(chunkB);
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
  check('outpost generation is deterministic', hash(chunkA) === hash(chunkB),
    `${hash(chunkA)} vs ${hash(chunkB)}`);
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
