// Node test for the vanilla structure template pipeline:
//
//   npx tsx scripts/test-structure-templates.mts
//
// Requires public/mc/structures (node scripts/build-structures.mjs). Verifies:
//   [1] the plains pack parses (palette -> numeric states, jigsaw -> final_state)
//   [2] rotation sizes and property transforms follow vanilla Rotation
//   [3] a village layout uses templated houses and keeps the entrance facing the well
//   [4] generated chunks contain real vanilla house blocks and no jigsaw blocks
//   [5] templated pieces spanning chunk borders are materialised consistently
//   [6] template-driven generation is deterministic

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { MinecraftData } from '../src/vanilla/world/level/block/state/BlockState.ts';
import { LevelChunk } from '../src/vanilla/world/level/chunk/LevelChunk.ts';
import { NoiseChunkGenerator, type WorldgenData } from '../src/vanilla/world/level/levelgen/NoiseChunkGenerator.ts';
import { VILLAGE_PLACEMENT, structureRandom } from '../src/vanilla/world/level/levelgen/structure/RandomSpreadPlacement.ts';
import {
  StructureTemplate, VillageTemplates, type VillageTemplateGroups,
} from '../src/vanilla/world/level/levelgen/structure/StructureTemplate.ts';
import { VillageGenerator } from '../src/vanilla/world/level/levelgen/structure/VillageGenerator.ts';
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

const index = JSON.parse(fs.readFileSync(path.join(STRUCT_DIR, 'index.json'), 'utf8')) as { groups: VillageTemplateGroups };
const byName = new Map<string, StructureTemplate>();
for (const name of new Set(Object.values(index.groups).flat())) {
  const file = path.join(STRUCT_DIR, `${name}.nbt`);
  byName.set(name, StructureTemplate.fromNbt(name, read(zlib.gunzipSync(fs.readFileSync(file))), mc));
}
const templates = new VillageTemplates(index.groups, [...byName.values()]);

const nameOf = new Array<string>(mc.stateCount);
for (let s = 0; s < mc.stateCount; s++) nameOf[s] = mc.blockOf(s).name;

// ------------------------------------------------------------------ [1] parsing

{
  const small = byName.get('village/plains/houses/plains_small_house_1');
  check('small house parsed', !!small && small.size[0] === 7 && small.size[1] === 7 && small.size[2] === 7,
    small ? `size=${small.size}` : 'missing');
  check('small house entrance faces west', small?.front === 'west', String(small?.front));
  check('template pack usable', templates.groups.houses.length >= 20 && !templates.empty,
    `houses=${templates.groups.houses.length} farms=${templates.groups.farms.length} pens=${templates.groups.pens.length}`);

  // placing must never emit jigsaw blocks (they are replaced by their final_state)
  let jigsawBlocks = 0;
  for (const tpl of byName.values()) {
    tpl.place((x, y, z, state) => {
      if (nameOf[state] === 'jigsaw') jigsawBlocks++;
    }, 0, 0, 0, 0);
  }
  check('no jigsaw blocks survive placement', jigsawBlocks === 0, `count=${jigsawBlocks}`);
}

// ------------------------------------------------------------------ [2] rotation

{
  const farm = byName.get('village/plains/houses/plains_small_farm_1')!;
  const r0 = farm.rotatedSize(0);
  const r1 = farm.rotatedSize(1);
  check('farm footprint swaps on a quarter turn',
    r0[0] === 7 && r0[1] === 9 && r1[0] === 9 && r1[1] === 7,
    `r0=${r0} r1=${r1}`);

  const house = byName.get('village/plains/houses/plains_small_house_1')!;
  const map = (rotation: number): Map<string, number> => {
    const out = new Map<string, number>();
    house.place((x, y, z, state) => out.set(`${x},${y},${z}`, state), 0, 0, 0, rotation);
    return out;
  };
  const base = map(0);
  const turned = map(1);
  const [sx, , sz] = house.size;
  const DIRS = ['north', 'east', 'south', 'west'];
  let mismatches = 0;
  let torches = 0;
  for (const [key, state] of base) {
    const [x, y, z] = key.split(',').map(Number);
    const rotatedState = turned.get(`${sz - 1 - z},${y},${x}`);
    if (rotatedState === undefined) { mismatches++; continue; }
    if (nameOf[rotatedState] !== nameOf[state]) { mismatches++; continue; }
    const facing = mc.getProp(state, 'facing');
    if (facing && DIRS.includes(facing)) {
      if (nameOf[state] === 'wall_torch') torches++;
      if (mc.getProp(rotatedState, 'facing') !== DIRS[(DIRS.indexOf(facing) + 1) % 4]) mismatches++;
    }
  }
  check('CLOCKWISE_90 maps every block and its facing', mismatches === 0 && torches > 0,
    `mismatches=${mismatches} torches=${torches}`);
}

// ------------------------------------------------------------------ [3] village layout

const SEED = 0x2602c0den;
const gen = new NoiseChunkGenerator(mc, data, SEED, 'overworld', true, templates);
const village = new VillageGenerator(mc, gen.seaLevelY, -64, 320, templates);
const heightAt = (x: number, z: number): number => gen.computeExactSurfaceHeight(x, z);
const biomeAt = (x: number, y: number, z: number): string => gen.biomeName(gen.getBiome(x, y, z));

let layout = null as ReturnType<VillageGenerator['layoutFor']>;
let originChunk: { x: number; z: number } | null = null;
outer:
for (let gx = -20; gx <= 20; gx++) {
  for (let gz = -20; gz <= 20; gz++) {
    const c = VILLAGE_PLACEMENT.potentialChunk(SEED, gx * 34, gz * 34, structureRandom());
    const l = village.layoutFor(SEED, c.x, c.z, heightAt, biomeAt);
    if (l && l.pieces.length > 3 && biomeAt(l.originX, l.anchorY + 1, l.originZ).includes('plains')) {
      layout = l;
      originChunk = c;
      break outer;
    }
  }
}
check('plains village layout found', !!layout, layout && originChunk
  ? `origin chunk (${originChunk.x},${originChunk.z}) pieces=${layout.pieces.length} y=${layout.anchorY}`
  : 'none');
if (!layout || !originChunk) process.exit(1);

const housePieces = layout.pieces.filter((p) => p.kind === 'house' && p.template);
check('houses come from the vanilla template pack', housePieces.length > 0, `templated houses=${housePieces.length}`);
console.log('      pieces: ' + layout.pieces.filter((p) => p.kind !== 'path')
  .map((p) => p.kind === 'house' || p.kind === 'farm' || p.kind === 'pen'
    ? `${p.kind}:${(p as { template?: string }).template ?? 'procedural'}`
    : p.kind).join(' '));

// The door side must face the well: the entrance rotation is derived from the plot's side.
{
  // facing 0 north, 1 south, 2 west, 3 east
  const FACING_VEC = [[0, -1], [0, 1], [-1, 0], [1, 0]];
  const bad = housePieces.filter((p) => {
    if (p.kind !== 'house' || !p.template) return true;
    const tpl = byName.get(p.template)!;
    const [w, d] = tpl.rotatedSize(p.rotation ?? 0);
    const cx = p.x0 + (w >> 1);
    const cz = p.z0 + (d >> 1);
    const [fx, fz] = FACING_VEC[p.facing];
    return (layout!.originX - cx) * fx + (layout!.originZ - cz) * fz <= 0;
  });
  check('house entrances face the village centre', bad.length === 0, `bad=${bad.length}`);
}

// ------------------------------------------------------------------ [4]/[5] generated blocks

const R = 6;
const gen2 = new NoiseChunkGenerator(mc, data, SEED, 'overworld', true, templates);
const chunks = new Map<string, LevelChunk>();
for (let dx = -R; dx <= R; dx++) {
  for (let dz = -R; dz <= R; dz++) {
    const chunk = new LevelChunk(originChunk.x + dx, originChunk.z + dz, -64, 384, mc);
    gen2.generateChunk(chunk);
    chunks.set(`${dx},${dz}`, chunk);
  }
}
const getBlock = (x: number, y: number, z: number): number => {
  const chunk = chunks.get(`${Math.floor(x / 16) - originChunk!.x},${Math.floor(z / 16) - originChunk!.z}`);
  if (!chunk) return -1;
  return chunk.getBlockState(((x % 16) + 16) % 16, y, ((z % 16) + 16) % 16);
};

{
  const counts: Record<string, number> = {};
  for (const chunk of chunks.values()) {
    for (const section of chunk.sections) {
      if (!section) continue;
      for (let i = 0; i < 4096; i++) {
        const n = nameOf[section.states.get(i)];
        if (n === 'jigsaw' || n === 'stripped_oak_log' || n === 'white_bed' ||
            n === 'glass_pane' || n === 'wall_torch' || n === 'oak_fence_gate') {
          counts[n] = (counts[n] ?? 0) + 1;
        }
      }
    }
  }
  check('vanilla house blocks appear in generated chunks',
    (counts['white_bed'] ?? 0) > 0 && (counts['glass_pane'] ?? 0) > 0 && (counts['wall_torch'] ?? 0) > 0,
    JSON.stringify(counts));
  check('no technical jigsaw blocks leak into the world', (counts['jigsaw'] ?? 0) === 0,
    `jigsaw=${counts['jigsaw'] ?? 0}`);
}

// Every block a templated house places must land in exactly the chunk that owns its position,
// including blocks that cross a chunk border (per-chunk clipping must not drop halves).
{
  const firstHouse = housePieces[0];
  if (firstHouse.kind !== 'house' || !firstHouse.template) throw new Error('no templated house piece');
  const tpl = byName.get(firstHouse.template)!;
  const placed: { x: number; y: number; z: number; state: number }[] = [];
  tpl.place((x, y, z, state) => placed.push({ x, y, z, state }), firstHouse.x0, firstHouse.y, firstHouse.z0, firstHouse.rotation ?? 0);
  const sample = placed.filter((b) => {
    const n = nameOf[b.state];
    return n === 'stripped_oak_log' || n === 'glass_pane' || n === 'oak_planks';
  }).slice(0, 24);
  let missing = 0;
  for (const b of sample) if (getBlock(b.x, b.y, b.z) !== b.state) missing++;
  check('templated house blocks are written across chunk borders',
    sample.length > 0 && missing === 0, `sampled=${sample.length} missing=${missing}`);
}

// ------------------------------------------------------------------ [6] determinism

{
  const hashChunk = (chunk: LevelChunk): string => {
    let h = 0x811c9dc5;
    for (const section of chunk.sections) {
      if (!section) continue;
      for (let i = 0; i < 4096; i++) {
        h ^= section.states.get(i) & 0xff;
        h = Math.imul(h, 16777619) >>> 0;
        h ^= (section.states.get(i) >>> 8) & 0xff;
        h = Math.imul(h, 16777619) >>> 0;
      }
    }
    return h.toString(16);
  };
  const gen3 = new NoiseChunkGenerator(mc, data, SEED, 'overworld', true, templates);
  const a = chunks.get('0,0')!;
  const b = new LevelChunk(originChunk.x, originChunk.z, -64, 384, mc);
  gen3.generateChunk(b);
  check('template-driven generation is deterministic', hashChunk(a) === hashChunk(b),
    `${hashChunk(a)} vs ${hashChunk(b)}`);
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} FAILURES`);
console.log(`village origin chunk: ${originChunk.x},${originChunk.z}`);
process.exit(failures === 0 ? 0 : 1);
