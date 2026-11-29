// Browser probe for swamp huts:
//
//   * swamp hut at chunk -753,-751 (seed 0x2602c0de): spruce shell, roof stairs, cauldron,
//     crafting table, potted red mushroom, the witch + black cat entities and no jigsaw blocks.
//
//   node scripts/test-swamp-hut.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { capture, savePng, waitTicks } from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';
const CX = -753;
const CZ = -751;

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
const errors = [];
const warnings = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 400)));
page.on('console', (m) => {
  if (m.type() === 'warning' && (m.text().includes('[structure]') || m.text().includes('[jigsaw]'))) {
    warnings.push(m.text().slice(0, 300));
  }
});
const ev = (fn, arg) => page.evaluate(fn, arg);
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
};

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });

  await ev(([cx, cz]) => {
    const m = window.__mc;
    const p = m.player;
    p.flying = true;
    p.pos.x = cx * 16 + 8; p.pos.y = 108; p.pos.z = cz * 16 + 8;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.vel = new p.pos.constructor(0, 0, 0);
    p.yaw = 0; p.pitch = 60;
    m.daylightCycle = false;
    m.level.time = 4000;
  }, [CX, CZ]);
  await page.waitForFunction(([cx, cz]) => {
    const level = window.__mc.level;
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) if (!level.hasChunk(cx + dx, cz + dz)) return false;
    }
    return true;
  }, [CX, CZ], { timeout: 180000 });
  await waitTicks(page, 10);

  const result = await ev(([cx, cz]) => {
    const m = window.__mc;
    const blocks = {};
    const wanted = new Set([
      'spruce_planks', 'oak_fence', 'spruce_stairs', 'cauldron', 'crafting_table',
      'potted_red_mushroom', 'jigsaw',
    ]);
    for (let x = cx * 16 - 40; x <= cx * 16 + 40; x++) {
      for (let z = cz * 16 - 40; z <= cz * 16 + 40; z++) {
        for (let y = 60; y <= 120; y++) {
          const state = m.level.getBlockState(x, y, z);
          if (!state) continue;
          const name = m.mc.blockOf(state).name;
          if (wanted.has(name)) blocks[name] = (blocks[name] ?? 0) + 1;
        }
      }
    }
    const entities = {};
    for (const e of m.entityManager.getEntities()) {
      if (e.isRemoved()) continue;
      if (Math.abs(e.x - (cx * 16 + 8)) > 64 || Math.abs(e.z - (cz * 16 + 8)) > 64) continue;
      const name = e.type.name.replace(/^minecraft:/, '');
      entities[name] = (entities[name] ?? 0) + 1;
    }
    return { blocks, entities };
  }, [CX, CZ]);
  console.log('      swamp hut: ' + JSON.stringify(result));
  check('swamp hut shell is generated',
    (result.blocks.spruce_planks ?? 0) > 70 && (result.blocks.oak_fence ?? 0) >= 4
    && (result.blocks.spruce_stairs ?? 0) >= 24, result.blocks);
  check('swamp hut interior blocks are generated',
    (result.blocks.cauldron ?? 0) === 1 && (result.blocks.crafting_table ?? 0) === 1
    && (result.blocks.potted_red_mushroom ?? 0) === 1, result.blocks);
  check('witch and cat are spawned',
    (result.entities.witch ?? 0) >= 1 && (result.entities.cat ?? 0) >= 1, result.entities);
  check('no jigsaw blocks leak into the level', (result.blocks.jigsaw ?? 0) === 0, result.blocks);

  await ev(([cx, cz]) => {
    const m = window.__mc;
    const p = m.player;
    p.pos.x = cx * 16 + 4; p.pos.y = 112; p.pos.z = cz * 16 + 4;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.yaw = 0; p.pitch = 60;
  }, [CX, CZ]);
  await waitTicks(page, 20);
  savePng(await capture(page), 'shots/diag/swamp-hut.png');

  check('no template warnings', warnings.length === 0, warnings.slice(0, 3));
  check('no page errors', errors.length === 0, errors.slice(0, 3));
} finally {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  await browser.close();
  if (failed > 0) process.exitCode = 1;
}
