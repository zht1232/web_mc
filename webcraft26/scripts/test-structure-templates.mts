// Node test for the vanilla jigsaw village pipeline:
//
//   npx tsx scripts/test-structure-templates.mts
//
// Requires public/mc/structures (node scripts/build-structures.mjs). Verifies:
//   [1] the village template pack parses (palette states, jigsaw connectors, air skipped)
//   [2] StructureTemplate rotation/box/lowest-column maths match the vanilla transform
//   [3] the vanilla structure set + weighted pick + jigsaw assembly produce a real village:
//       town centre, streets, houses and feature connectors
//   [4] generated chunks contain the vanilla pieces (coloured beds, glass, wall torches,
//       dirt paths, a meeting-point bell) and no jigsaw blocks
//   [5] a templated house is materialised consistently across chunk borders
//   [6] template-driven generation is deterministic

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { MinecraftData } from '../src/vanilla/world/level/block/state/BlockState.ts';
import { LevelChunk } from '../src/vanilla/world/level/chunk/LevelChunk.ts';
import { NoiseChunkGenerator, type WorldgenData } from '../src/vanilla/world/level/levelgen/NoiseChunkGenerator.ts';
import {
  StructureTemplate, rotateState, type StructureAssets,
} from '../src/vanilla/world/level/levelgen/structure/StructureTemplate.ts';
import {
  JigsawStructuresGenerator, extractJigsawData,
} from '../src/vanilla/world/level/levelgen/structure/JigsawStructuresGenerator.ts';
import { RandomSpreadPlacement, StructureRandom } from '../src/vanilla/world/level/levelgen/structure/RandomSpreadPlacement.ts';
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
  templates.set(name, StructureTemplate.fromNbt(name, read(zlib.gunzipSync(fs.readFileSync(path.join(STRUCT_DIR, name + '.nbt')))), mc));
}
const assets: StructureAssets = { templates, biomeTags: index.biomeTags, count: templates.size };

const nameOf = new Array<string>(mc.stateCount);
for (let s = 0; s < mc.stateCount; s++) nameOf[s] = mc.blockOf(s).name;

// ------------------------------------------------------------------ [1] parsing

{
  check('structure template pack extracted', templates.size === 644, `templates=${templates.size}`);
  const house = templates.get('village/plains/houses/plains_small_house_1');
  check('small house parsed', !!house && house.size[0] === 7 && house.size[1] === 7 && house.size[2] === 7,
    house ? `size=${house.size} blocks=${house.blocks.length} jigsaws=${house.jigsaws.length}` : 'missing');
  check('jigsaw connectors carry pool/target', !!house && house.jigsaws.length >= 2
    && house.jigsaws.every((j) => j.pool.startsWith('minecraft:') && j.target.startsWith('minecraft:')),
    house ? house.jigsaws.map((j) => `${j.name}->${j.target}`).join(' ') : '');
  let airBlocks = 0;
  for (const tpl of templates.values()) {
    for (const b of tpl.blocks) if (tpl.paletteAir[b.palette]) airBlocks++;
  }
  check('air cells are kept for non-legacy carving', airBlocks > 0, `air=${airBlocks}`);
  check('outpost / trail ruins templates extracted',
    templates.has('pillager_outpost/base_plate') && templates.has('trail_ruins/tower/tower_1'),
    `outpost=${templates.has('pillager_outpost/base_plate')} trail=${templates.has('trail_ruins/tower/tower_1')}`);
  check('village biome tags resolved',
    (index.biomeTags['#minecraft:has_structure/village_plains'] ?? []).length >= 1,
    JSON.stringify(index.biomeTags['#minecraft:has_structure/village_plains'] ?? []));
  check('outpost / trail ruins biome tags resolved',
    (index.biomeTags['#minecraft:has_structure/pillager_outpost'] ?? []).length > 0
    && (index.biomeTags['#minecraft:has_structure/trail_ruins'] ?? []).length > 0,
    `outpost=${(index.biomeTags['#minecraft:has_structure/pillager_outpost'] ?? []).length} `
    + `trail=${(index.biomeTags['#minecraft:has_structure/trail_ruins'] ?? []).length}`);
}

// ------------------------------------------------------------------ [2] rotation / geometry

{
  const house = templates.get('village/plains/houses/plains_small_house_1')!;
  const [ax, , az] = StructureTemplate.transform(2, 0, 3, 1);
  check('CLOCKWISE_90 maps (x,z) to (-z,x)', ax === -3 && az === 2, `got ${ax},${az}`);
  const box0 = house.getBoundingBox({ x: 10, y: 5, z: 10 }, 0);
  const box1 = house.getBoundingBox({ x: 10, y: 5, z: 10 }, 1);
  check('bounding boxes rotate around the piece position',
    box0.minX === 10 && box0.maxX === 16 && box1.minX === 4 && box1.maxX === 10
    && box1.minZ === 10 && box1.maxZ === 16,
    `${JSON.stringify(box0)} ${JSON.stringify(box1)}`);
  const lowest = house.lowestByColumn(0);
  check('lowest-by-column covers the house footprint', lowest.size === 5 * 5 || lowest.size === 7 * 7,
    `columns=${lowest.size}`);
  const cache = new Map<number, Int32Array>();
  const torch = house.blocks.find((b) => nameOf[house.paletteStates[b.palette]] === 'wall_torch');
  if (torch) {
    const west = house.paletteStates[torch.palette];
    const north = rotateState(mc, cache, west, 1);
    check('wall torches rotate their facing', mc.getProp(west, 'facing') === 'west' && mc.getProp(north, 'facing') === 'north',
      `${mc.getProp(west, 'facing')} -> ${mc.getProp(north, 'facing')}`);
  } else {
    check('wall torches rotate their facing', false, 'no wall_torch in the template');
  }
}

// ------------------------------------------------------------------ [3] jigsaw layout

const SEED = 0x2602c0den;
const probe = new NoiseChunkGenerator(mc, data, SEED, 'overworld', false);
const jigsaw = new JigsawStructuresGenerator(
  mc, extractJigsawData(data as unknown as Record<string, unknown>), assets, SEED, -64, 320,
  (x, z) => probe.computeExactSurfaceHeight(x, z) + 1,
  (x, y, z) => probe.biomeName(probe.getBiome(x, y, z)),
);

const placement = new RandomSpreadPlacement(34, 8, 10387312);
let layout: ReturnType<JigsawStructuresGenerator['layoutFor']> = null;
let origin: { x: number; z: number } | null = null;
// Feature connectors are probabilistic and terrain-dependent, so the village used for the
// materialisation checks above may not have any decor. Keep a second layout that definitely has
// a hay pile to verify feature-pool decoration separately (the generated decor is clipped to the
// chunks around the connector).
let decorLayout: typeof layout = null;
let decorHay: { x: number; y: number; z: number } | null = null;
outer:
for (let gx = -20; gx <= 20; gx++) {
  for (let gz = -20; gz <= 20; gz++) {
    const candidate = placement.potentialChunk(SEED, gx * 34, gz * 34, new StructureRandom());
    const candidateLayout = jigsaw.layoutFor('minecraft:villages', candidate.x, candidate.z);
    if (!candidateLayout) continue;
    if (!decorLayout) {
      const hay = candidateLayout.pieces.find((p) =>
        p.element.kind === 'feature' && String((p.element as { feature?: string }).feature).includes('pile_hay'));
      if (hay) {
        decorLayout = candidateLayout;
        decorHay = { x: hay.position.x, y: hay.position.y, z: hay.position.z };
      }
    }
    const groups = candidateLayout.pieces.map((p) => p.element.parts[0]?.template.name ?? p.element.kind);
    if (layout === null
      && groups.some((n) => n.includes('/town_centers/')) && groups.filter((n) => n.includes('/houses/')).length >= 4) {
      layout = candidateLayout;
      origin = candidate;
    }
    if (layout !== null && decorLayout !== null) break outer;
  }
}
check('vanilla jigsaw village assembled', !!layout, layout && origin
  ? `${layout.structureId} origin ${origin.x},${origin.z} y=${layout.anchorY} pieces=${layout.pieces.length}`
  : 'none');
if (!layout || !origin) process.exit(1);

const partNames = layout.pieces.map((p) => p.element.parts[0]?.template.name ?? p.element.kind);
const countMatching = (fragment: string): number => partNames.filter((n) => n.includes(fragment)).length;
check('layout has the town centre', countMatching('/town_centers/') === 1, `count=${countMatching('/town_centers/')}`);
check('layout has streets and houses', countMatching('/streets/') > 5 && countMatching('/houses/') >= 4,
  `streets=${countMatching('/streets/')} houses=${countMatching('/houses/')}`);
{
  const decorNames = (decorLayout ?? layout).pieces
    .map((p) => p.element.parts[0]?.template.name ?? p.element.kind);
  check('layout includes feature connectors (decor)', decorNames.some((n) => n === 'feature'),
    `feature=${decorNames.filter((n) => n === 'feature').length} [${(decorLayout ?? layout).pieces
      .filter((p) => p.element.kind === 'feature')
      .map((p) => `${p.element.feature}@${p.position.x},${p.position.y},${p.position.z}`).join(', ')}]`);
}
const signature = (l: NonNullable<typeof layout>): string => JSON.stringify(l.pieces.map((p) => ({
  name: p.element.parts[0]?.template.name ?? p.element.kind,
  position: p.position, rotation: p.rotation, box: p.box,
})));
const layout2 = jigsaw.layoutFor('minecraft:villages', origin.x, origin.z);
check('assembly is deterministic', signature(layout2!) === signature(layout), '');

// ------------------------------------------------------------------ [4]/[5] materialisation

const R = 6;
const gen = new NoiseChunkGenerator(mc, data, SEED, 'overworld', true, assets);
const chunks = new Map<string, LevelChunk>();
for (let dx = -R; dx <= R; dx++) {
  for (let dz = -R; dz <= R; dz++) {
    const chunk = new LevelChunk(origin.x + dx, origin.z + dz, -64, 384, mc);
    gen.generateChunk(chunk);
    chunks.set(`${dx},${dz}`, chunk);
  }
}
const getBlock = (x: number, y: number, z: number): number => {
  const chunk = chunks.get(`${Math.floor(x / 16) - origin!.x},${Math.floor(z / 16) - origin!.z}`);
  if (!chunk) return -1;
  return chunk.getBlockState(((x % 16) + 16) % 16, y, ((z % 16) + 16) % 16);
};

{
  const counts: Record<string, number> = {
    beds: 0, glass_pane: 0, wall_torch: 0, bell: 0, dirt_path: 0, jigsaw: 0,
    hay_block: 0, oak_log: 0, oak_leaves: 0, dandelion: 0, poppy: 0,
  };
  for (const chunk of chunks.values()) {
    for (const section of chunk.sections) {
      if (!section) continue;
      for (let i = 0; i < 4096; i++) {
        const n = nameOf[section.states.get(i)];
        if (n.endsWith('_bed')) counts.beds++;
        else if (n === 'glass_pane') counts.glass_pane++;
        else if (n === 'wall_torch') counts.wall_torch++;
        else if (n === 'bell') counts.bell++;
        else if (n === 'dirt_path') counts.dirt_path++;
        else if (n === 'jigsaw') counts.jigsaw++;
        else if (n === 'hay_block') counts.hay_block++;
        else if (n === 'oak_log') counts.oak_log++;
        else if (n === 'oak_leaves') counts.oak_leaves++;
        else if (n === 'dandelion') counts.dandelion++;
        else if (n === 'poppy') counts.poppy++;
      }
    }
  }
  check('vanilla village blocks appear in generated chunks',
    counts.beds > 0 && counts.glass_pane > 0 && counts.wall_torch > 0 && counts.dirt_path > 10,
    JSON.stringify(counts));
  check('meeting point bell is generated', counts.bell >= 1, `bell=${counts.bell}`);
  check('no technical jigsaw blocks leak into the world', counts.jigsaw === 0, `jigsaw=${counts.jigsaw}`);
}

{
  // Feature-pool decor (hay piles) is verified on the layout that has the connector: generate the
  // 3x3 chunks around it (the placed feature is deterministic per connector and clipped per chunk).
  let hay = 0;
  if (decorHay) {
    const hx = decorHay.x >> 4, hz = decorHay.z >> 4;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const chunk = new LevelChunk(hx + dx, hz + dz, -64, 384, mc);
        gen.generateChunk(chunk);
        for (const section of chunk.sections) {
          if (!section) continue;
          for (let i = 0; i < 4096; i++) {
            if (nameOf[section.states.get(i)] === 'hay_block') hay++;
          }
        }
      }
    }
  }
  check('feature-pool decor materialises (hay piles)', hay > 0, `hay_block=${hay}`);
}

{
  // Structure entities (vanilla `entities` list) are recorded once, in the chunk owning blockPos.
  const entityCounts: Record<string, number> = {};
  const seen = new Set<string>();
  let duplicates = 0;
  let total = 0;
  for (const chunk of chunks.values()) {
    for (const rec of chunk.entities) {
      total++;
      entityCounts[rec.type] = (entityCounts[rec.type] ?? 0) + 1;
      const key = `${rec.type}|${rec.x.toFixed(3)}|${rec.y.toFixed(3)}|${rec.z.toFixed(3)}`;
      if (seen.has(key)) duplicates++;
      seen.add(key);
    }
  }
  check('village template entities materialise', total > 0 && (entityCounts.villager ?? 0) > 0,
    `${JSON.stringify(entityCounts)} total=${total}`);
  check('village animals / golems / cats materialise',
    (entityCounts.cat ?? 0) > 0 && (entityCounts.iron_golem ?? 0) > 0,
    `cats=${entityCounts.cat ?? 0} golems=${entityCounts.iron_golem ?? 0}`);
  check('structure entities are recorded exactly once', duplicates === 0, `duplicates=${duplicates}`);

  const unemployed = templates.get('village/plains/villagers/unemployed')!;
  const villagerNbt = unemployed.entities[0]?.nbt;
  check('villager template carries VillagerData',
    unemployed.entities.length === 1
    && villagerNbt?.getString('id') === 'minecraft:villager'
    && villagerNbt?.getCompound('VillagerData')?.getString('type') === 'minecraft:plains',
    `${unemployed.entities.length} entities`);

  const cat = templates.get('village/common/animals/cat_black')!;
  check('cat template carries variant/CollarColor',
    cat.entities.length === 1
    && cat.entities[0].nbt.getString('variant') === 'minecraft:black'
    && cat.entities[0].nbt.getByte('CollarColor') === 14,
    `variant=${cat.entities[0]?.nbt.getString('variant')}`);
}

{
  // A house whose bounding box crosses at least one chunk border.
  const rotate = (x: number, y: number, z: number, r: number): [number, number, number] =>
    r === 1 ? [-z, y, x] : r === 2 ? [-x, y, -z] : r === 3 ? [z, y, -x] : [x, y, z];
  const SAFE = new Set(['oak_planks', 'stripped_oak_log', 'glass_pane', 'wall_torch', 'oak_log']);
  const cache = new Map<number, Int32Array>();
  const houses = layout.pieces.filter((p) => (p.element.parts[0]?.template.name ?? '').includes('/houses/'));
  let sampled = 0;
  let missing = 0;
  let chunkColumns = new Set<number>();
  for (const house of houses) {
    const part = house.element.parts[0];
    if (!part) continue;
    const tpl = part.template;
    const spansChunks = Math.floor(house.box.minX / 16) !== Math.floor(house.box.maxX / 16)
      || Math.floor(house.box.minZ / 16) !== Math.floor(house.box.maxZ / 16);
    if (!spansChunks) continue;
    for (const block of tpl.blocks) {
      const name = nameOf[tpl.paletteStates[block.palette]];
      if (!SAFE.has(name)) continue;
      const [dx, dy, dz] = rotate(block.x, block.y, block.z, house.rotation);
      const x = house.position.x + dx;
      const y = house.position.y + dy;
      const z = house.position.z + dz;
      const expected = rotateState(mc, cache, tpl.paletteStates[block.palette], house.rotation);
      const got = getBlock(x, y, z);
      sampled++;
      if (got !== expected) missing++;
      chunkColumns.add(Math.floor(x / 16) * 1000 + Math.floor(z / 16));
      if (sampled >= 60) break;
    }
    if (sampled >= 60) break;
  }
  check('house blocks match the rotated template states', sampled > 0 && missing === 0, `sampled=${sampled} missing=${missing}`);
  check('sampled house spans multiple chunks', chunkColumns.size >= 2, `chunks=${chunkColumns.size}`);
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
  const gen2 = new NoiseChunkGenerator(mc, data, SEED, 'overworld', true, assets);
  const a = chunks.get('0,0')!;
  const b = new LevelChunk(origin.x, origin.z, -64, 384, mc);
  gen2.generateChunk(b);
  check('template-driven generation is deterministic', hashChunk(a) === hashChunk(b),
    `${hashChunk(a)} vs ${hashChunk(b)}`);
  check('structure entity records are deterministic',
    JSON.stringify(a.entities) === JSON.stringify(b.entities),
    `${a.entities.length} vs ${b.entities.length}`);
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} FAILURES`);
console.log(`village origin chunk: ${origin.x},${origin.z} anchorY=${layout.anchorY}`);
process.exit(failures === 0 ? 0 : 1);
