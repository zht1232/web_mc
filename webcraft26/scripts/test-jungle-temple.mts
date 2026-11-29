// Node test for jungle temples (JungleTempleStructure + JungleTemplePiece):
//
//   npx tsx scripts/test-jungle-temple.mts
//
// Verifies:
//   [1] structure set placement finds a jungle temple in a jungle biome;
//   [2] cobblestone/mossy body, stairs, tripwire/dispenser traps, sticky piston hidden room;
//   [3] two chests; no jigsaw/structure blocks leak; deterministic.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { MinecraftData } from '../src/vanilla/world/level/block/state/BlockState.ts';
import { LevelChunk } from '../src/vanilla/world/level/chunk/LevelChunk.ts';
import { NoiseChunkGenerator, type WorldgenData } from '../src/vanilla/world/level/levelgen/NoiseChunkGenerator.ts';
import { StructureTemplate, type StructureAssets } from '../src/vanilla/world/level/levelgen/structure/StructureTemplate.ts';
import { JungleTempleStructureGenerator } from '../src/vanilla/world/level/levelgen/structure/JungleTempleStructureGenerator.ts';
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
const temple = new JungleTempleStructureGenerator(
  mc, data as unknown as StructureWorldgenJson, assets.biomeTags, SEED, -64, 320, 63,
  (x, z) => probe.computeExactSurfaceHeight(x, z) + 1,
  (x, y, z) => probe.biomeName(probe.getBiome(x, y, z)),
);
check('jungle temple generator enabled', temple.enabled, '');

const placement = new RandomSpreadPlacement(32, 8, 14357619);
const seenCells = new Set<string>();
const isJungle = (biome: string): boolean => /jungle/.test(biome);
let layout: ReturnType<JungleTempleStructureGenerator['layoutFor']> = null;
outer:
for (let step = 0; step <= 8 && !layout; step++) {
  const radius = 4096 * (step + 1);
  for (let bx = -radius; bx <= radius && !layout; bx += 128) {
    for (let bz = -radius; bz <= radius; bz += 128) {
      if (!isJungle(probe.biomeName(probe.getBiome(bx, 80, bz)))) continue;
      const gx = Math.floor(bx / 32);
      const gz = Math.floor(bz / 32);
      const cellKey = `${gx},${gz}`;
      if (seenCells.has(cellKey)) continue;
      seenCells.add(cellKey);
      const candidate = placement.potentialChunk(SEED, gx * 32, gz * 32, new StructureRandom());
      const candidateLayout = temple.layoutFor(candidate.x, candidate.z);
      if (!candidateLayout) continue;
      const samples: [number, number][] = [
        [candidateLayout.minX + 6, candidateLayout.minZ + 7],
        [candidateLayout.minX + 1, candidateLayout.minZ + 1],
        [candidateLayout.minX + 10, candidateLayout.minZ + 1],
        [candidateLayout.minX + 1, candidateLayout.minZ + 13],
        [candidateLayout.minX + 10, candidateLayout.minZ + 13],
      ];
      if (samples.every(([x, z]) => isJungle(probe.biomeName(probe.getBiome(x, 80, z))))) {
        layout = candidateLayout;
        break outer;
      }
    }
  }
}
check('jungle temple assembled', !!layout, layout
  ? `origin ${layout.originChunkX},${layout.originChunkZ} y=${layout.y} orientation=${layout.orientation}`
  : 'none');
if (!layout) {
  console.log(`\n${failures} FAILURES`);
  process.exit(1);
}

const gen = new NoiseChunkGenerator(mc, data, SEED, 'overworld', true, assets);
const chunks = new Map<string, LevelChunk>();
for (let cx = Math.floor(layout.minX / 16) - 1; cx <= Math.floor((layout.minX + 11) / 16) + 1; cx++) {
  for (let cz = Math.floor(layout.minZ / 16) - 1; cz <= Math.floor((layout.minZ + 14) / 16) + 1; cz++) {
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
console.log('      temple blocks: ' + JSON.stringify({
  cobblestone: counts.cobblestone ?? 0, mossy_cobblestone: counts.mossy_cobblestone ?? 0,
  cobblestone_stairs: counts.cobblestone_stairs ?? 0, chest: counts.chest ?? 0,
  dispenser: counts.dispenser ?? 0, tripwire_hook: counts.tripwire_hook ?? 0,
  tripwire: counts.tripwire ?? 0, sticky_piston: counts.sticky_piston ?? 0,
  chiseled_stone_bricks: counts.chiseled_stone_bricks ?? 0, vine: counts.vine ?? 0,
  jigsaw: counts.jigsaw ?? 0, structure_block: counts.structure_block ?? 0,
}));
const stoneTotal = (counts.cobblestone ?? 0) + (counts.mossy_cobblestone ?? 0);
check('jungle temple stone body is generated', stoneTotal > 400 && (counts.cobblestone_stairs ?? 0) >= 10,
  `stone=${stoneTotal} stairs=${counts.cobblestone_stairs ?? 0}`);
check('mossy/cobble selector is active',
  (counts.cobblestone ?? 0) > 50 && (counts.mossy_cobblestone ?? 0) > 50,
  `cobble=${counts.cobblestone ?? 0} mossy=${counts.mossy_cobblestone ?? 0}`);
check('tripwire/dispenser traps are generated',
  (counts.tripwire_hook ?? 0) >= 4 && (counts.tripwire ?? 0) >= 5 && (counts.dispenser ?? 0) >= 2,
  `hooks=${counts.tripwire_hook ?? 0} wire=${counts.tripwire ?? 0} dispensers=${counts.dispenser ?? 0}`);
check('hidden piston room and chests are generated',
  (counts.sticky_piston ?? 0) >= 3 && (counts.chiseled_stone_bricks ?? 0) >= 3
  && (counts.chest ?? 0) >= 2,
  `pistons=${counts.sticky_piston ?? 0} chiseled=${counts.chiseled_stone_bricks ?? 0} `
  + `chest=${counts.chest ?? 0}`);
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
  check('temple generation is deterministic', hash(a) === hash(b), `${hash(a)} vs ${hash(b)}`);
}
console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} FAILURES`);
console.log(`jungle temple origin chunk: ${layout.originChunkX},${layout.originChunkZ}`);
process.exit(failures === 0 ? 0 : 1);
