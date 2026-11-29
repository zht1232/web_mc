// Browser probe for shipwrecks:
//
//   * ocean shipwreck at chunk -707,-512 (seed 0x2602c0de): hull planks + chests, no structure or
//     jigsaw blocks leaking into the level.
//
//   node scripts/test-shipwreck.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { capture, savePng, waitTicks } from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';
const CX = -707;
const CZ = -512;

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
    p.pos.x = cx * 16 + 8; p.pos.y = 54; p.pos.z = cz * 16 + 8;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.vel = new p.pos.constructor(0, 0, 0);
    p.yaw = 0; p.pitch = 25;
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
    const planks = new Set([
      'oak_planks', 'spruce_planks', 'birch_planks', 'jungle_planks', 'acacia_planks',
      'dark_oak_planks', 'mangrove_planks', 'cherry_planks', 'bamboo_planks', 'pale_oak_planks',
    ]);
    for (let x = cx * 16 - 40; x <= cx * 16 + 40; x++) {
      for (let z = cz * 16 - 40; z <= cz * 16 + 40; z++) {
        for (let y = 20; y <= 90; y++) {
          const state = m.level.getBlockState(x, y, z);
          if (!state) continue;
          const name = m.mc.blockOf(state).name;
          if (planks.has(name)) blocks.planks = (blocks.planks ?? 0) + 1;
          else if (name === 'chest') blocks.chest = (blocks.chest ?? 0) + 1;
          else if (name === 'jigsaw') blocks.jigsaw = (blocks.jigsaw ?? 0) + 1;
          else if (name === 'structure_block') blocks.structure_block = (blocks.structure_block ?? 0) + 1;
        }
      }
    }
    return blocks;
  }, [CX, CZ]);
  console.log('      shipwreck blocks: ' + JSON.stringify(result));
  check('shipwreck hull is generated', (result.planks ?? 0) > 100, result);
  check('shipwreck chests are present', (result.chest ?? 0) >= 1, result);
  check('no structure/jigsaw blocks leak',
    (result.jigsaw ?? 0) === 0 && (result.structure_block ?? 0) === 0, result);

  await ev(([cx, cz]) => {
    const m = window.__mc;
    const p = m.player;
    p.pos.x = cx * 16 + 22; p.pos.y = 55; p.pos.z = cz * 16 + 22;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.yaw = 135; p.pitch = 30;
  }, [CX, CZ]);
  await waitTicks(page, 20);
  savePng(await capture(page), 'shots/diag/shipwreck.png');

  check('no template warnings', warnings.length === 0, warnings.slice(0, 3));
  check('no page errors', errors.length === 0, errors.slice(0, 3));
} finally {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  await browser.close();
  if (failed > 0) process.exitCode = 1;
}
