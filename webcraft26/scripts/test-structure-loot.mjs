// Browser probe for structure chest loot tables:
//
//   * chest_loot.json is loaded and every table used by the five structure families rolls
//     non-empty stacks with valid counts;
//   * the first open of a chest fills its 27 slots from its loot table and persists
//     {items, lootGenerated:true};
//   * re-opening (and a new menu after a cache drop) restores the same loot instead of
//     rolling again; a chest without a table stays empty, and existing items are untouched;
//   * a double chest rolls each half from its own table;
//   * the igloo generator writes a chests/igloo_chest marker that survives worker generation.
//
//   node scripts/test-structure-loot.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { prepareStage, waitTicks } from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';
const IGLOO_CX = -12732;
const IGLOO_CZ = -11319;

const TABLES = [
  'minecraft:chests/igloo_chest',
  'minecraft:chests/shipwreck_supply',
  'minecraft:chests/shipwreck_treasure',
  'minecraft:chests/desert_pyramid',
  'minecraft:chests/jungle_temple',
  'minecraft:chests/underwater_ruin_small',
  'minecraft:chests/underwater_ruin_big',
];

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 400)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ev = (fn, arg) => page.evaluate(fn, arg);
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
};

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  await sleep(1000);
  const stage = await prepareStage(page, { radius: 10, floor: 'stone' });

  // ---- 1. every table rolls valid, non-empty loot -------------------------
  const rolls = await ev((names) => {
    const m = window.__mc;
    const out = {};
    for (const name of names) {
      let nonEmpty = 0, stacks = 0, invalid = 0;
      for (let i = 0; i < 25; i++) {
        const drop = m.survival.loot.getRandomItems(name);
        if (drop.length > 0) nonEmpty++;
        stacks += drop.length;
        for (const s of drop) if (!s.getItem() || s.getCount() <= 0) invalid++;
      }
      out[name] = { nonEmpty, stacks, invalid };
    }
    return out;
  }, TABLES);
  console.log('      rolls: ' + JSON.stringify(rolls));
  check('all structure tables are loaded', TABLES.every((n) => rolls[n].stacks > 0), rolls);
  check('every roll yields at least one valid stack',
    TABLES.every((n) => rolls[n].nonEmpty === 25 && rolls[n].invalid === 0), rolls);

  // ---- 2. first open fills the container from the table -------------------
  const points = TABLES.map((table, i) => ({ table, x: stage.x + 4 + i * 2, y: stage.floorY, z: stage.z + 4 }));
  const opened = await ev((pts) => {
    const m = window.__mc;
    const chest = m.mc.stateOf('chest', { facing: 'north', type: 'single', waterlogged: 'false' });
    return pts.map((p) => {
      m.level.setBlockState(p.x, p.y, p.z, chest);
      const chunk = m.level.getChunk(p.x >> 4, p.z >> 4);
      chunk.addBlockEntity(p.x & 15, p.y, p.z & 15, {
        type: 'minecraft:chest', data: { lootTable: p.table, items: [] },
      });
      m.openBlockContainer('chest', p.x, p.y, p.z);
      const menu = m.blockContainers.get(`chest@${p.x},${p.y},${p.z}`);
      const c = menu.container;
      const names = [];
      for (let i = 0; i < c.getContainerSize(); i++) {
        const st = c.getItem(i);
        if (!st.isEmpty()) names.push(st.getItem().name);
      }
      m.screens?.close?.();
      const rec = chunk.getBlockEntity(p.x & 15, p.y, p.z & 15);
      return {
        table: p.table,
        size: c.getContainerSize(),
        filled: names.length,
        names: names.slice(0, 3),
        recordItems: Array.isArray(rec?.data.items) ? rec.data.items.length : -1,
        generated: rec?.data.lootGenerated === true,
      };
    });
  }, points);
  console.log('      opened: ' + JSON.stringify(opened.map((o) => [o.table, o.filled, o.names])));
  check('a single chest is a 27-slot container', opened.every((o) => o.size === 27), opened.map((o) => o.size));
  check('the first open fills every table chest', opened.every((o) => o.filled > 0), opened);
  check('the filled stacks are persisted with lootGenerated',
    opened.every((o) => o.recordItems === o.filled && o.generated), opened);

  // ---- 3. re-opening restores the same loot (no second roll) --------------
  const reopened = await ev((pts) => {
    const m = window.__mc;
    return pts.map((p) => {
      const key = `chest@${p.x},${p.y},${p.z}`;
      const chunk = m.level.getChunk(p.x >> 4, p.z >> 4);
      const before = chunk.getBlockEntity(p.x & 15, p.y, p.z & 15);
      const beforeItems = Array.isArray(before?.data.items) ? before.data.items.length : -1;
      m.blockContainers.delete(key); // simulate a new session (menu cache dropped)
      m.openBlockContainer('chest', p.x, p.y, p.z);
      const c = m.blockContainers.get(key).container;
      let filled = 0;
      for (let i = 0; i < c.getContainerSize(); i++) if (!c.getItem(i).isEmpty()) filled++;
      m.screens?.close?.();
      const after = chunk.getBlockEntity(p.x & 15, p.y, p.z & 15);
      return {
        filled,
        beforeItems,
        afterItems: Array.isArray(after?.data.items) ? after.data.items.length : -1,
      };
    });
  }, points);
  check('re-opening restores the same stacks and never adds more',
    reopened.every((o, i) => o.filled === opened[i].filled
      && o.beforeItems === o.afterItems && o.filled === o.beforeItems), reopened);

  // ---- 4. no table / pre-existing contents --------------------------------
  const plain = await ev((s) => {
    const m = window.__mc;
    const chest = m.mc.stateOf('chest', { facing: 'north', type: 'single', waterlogged: 'false' });
    const out = {};
    for (const kind of ['plain', 'existing']) {
      const x = s.x + 4 + (kind === 'plain' ? 0 : 2), y = s.floorY, z = s.z - 4;
      m.level.setBlockState(x, y, z, chest);
      const chunk = m.level.getChunk(x >> 4, z >> 4);
      if (kind === 'existing') {
        chunk.addBlockEntity(x & 15, y, z & 15, {
          type: 'minecraft:chest',
          data: {
            lootTable: 'minecraft:chests/igloo_chest',
            items: [{ slot: 4, id: 'minecraft:diamond', count: 3 }],
          },
        });
      }
      m.openBlockContainer('chest', x, y, z);
      const c = m.blockContainers.get(`chest@${x},${y},${z}`).container;
      let filled = 0;
      const names = [];
      for (let i = 0; i < c.getContainerSize(); i++) {
        const st = c.getItem(i);
        if (!st.isEmpty()) { filled++; names.push(st.getItem().name); }
      }
      m.screens?.close?.();
      out[kind] = { filled, names };
    }
    return out;
  }, stage);
  check('a chest without a loot table stays empty', plain.plain.filled === 0, plain.plain);
  check('existing contents are not overwritten by the loot table',
    plain.existing.filled === 1 && plain.existing.names[0] === 'diamond', plain.existing);

  // ---- 5. double chest: each half rolls its own table ---------------------
  const double = await ev((s) => {
    const m = window.__mc;
    const chest = m.mc.stateOf('chest', { facing: 'north', type: 'single', waterlogged: 'false' });
    const x = s.x + 4, y = s.floorY, z = s.z - 8;
    m.level.setBlockState(x, y, z, chest);
    m.level.setBlockState(x + 1, y, z, chest);
    const tables = ['minecraft:chests/shipwreck_supply', 'minecraft:chests/shipwreck_treasure'];
    for (let i = 0; i < 2; i++) {
      const chunk = m.level.getChunk(x >> 4, z >> 4);
      chunk.addBlockEntity((x + i) & 15, y, z & 15, {
        type: 'minecraft:chest', data: { lootTable: tables[i], items: [] },
      });
    }
    m.openBlockContainer('chest', x, y, z);
    const c = m.blockContainers.get(`chest@${x},${y},${z}`).container;
    let left = 0, right = 0;
    for (let i = 0; i < 54; i++) if (!c.getItem(i).isEmpty()) { if (i < 27) left++; else right++; }
    m.screens?.close?.();
    const records = [x, x + 1].map((xx) => {
      const rec = m.level.getChunk(xx >> 4, z >> 4).getBlockEntity(xx & 15, y, z & 15);
      return Array.isArray(rec?.data.items) ? rec.data.items.length : -1;
    });
    return { size: c.getContainerSize(), left, right, records };
  }, stage);
  check('a double chest rolls each half from its own table',
    double.size === 54 && double.left > 0 && double.right > 0
    && double.records[0] === double.left && double.records[1] === double.right, double);

  // ---- 6. the igloo generator writes chest loot markers -------------------
  await ev(([cx, cz]) => {
    const m = window.__mc;
    const p = m.player;
    p.flying = true;
    p.pos.x = cx * 16 + 8; p.pos.y = 110; p.pos.z = cz * 16 + 8;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.vel = new p.pos.constructor(0, 0, 0);
  }, [IGLOO_CX, IGLOO_CZ]);
  await page.waitForFunction(([cx, cz]) => {
    const level = window.__mc.level;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) if (!level.hasChunk(cx + dx, cz + dz)) return false;
    }
    return true;
  }, [IGLOO_CX, IGLOO_CZ], { timeout: 180000 });
  await waitTicks(page, 10);
  const structure = await ev(([cx, cz]) => {
    const m = window.__mc;
    const found = [];
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        const chunk = m.level.getChunk(cx + dx, cz + dz);
        if (!chunk) continue;
        for (const [packed, rec] of chunk.blockEntities) {
          const table = rec.data?.lootTable;
          if (typeof table !== 'string') continue;
          const sectionY = packed >> 12, local = packed & 0xfff;
          const x = (cx + dx) * 16 + (local & 15);
          const y = sectionY * 16 + ((local >> 8) & 15);
          const z = (cz + dz) * 16 + ((local >> 4) & 15);
          found.push({ table, block: m.mc.blockOf(m.level.getBlockState(x, y, z)).name });
        }
      }
    }
    return found;
  }, [IGLOO_CX, IGLOO_CZ]);
  console.log('      igloo markers: ' + JSON.stringify(structure.slice(0, 4)));
  check('the igloo chest marker survives generation with its table',
    structure.some((r) => r.table === 'minecraft:chests/igloo_chest' && r.block === 'chest'),
    structure.slice(0, 4));

  check('no page errors', errors.length === 0, errors.slice(0, 3));
} finally {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  await browser.close();
  if (failed > 0) process.exitCode = 1;
}
