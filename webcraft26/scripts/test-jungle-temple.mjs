// Browser probe for jungle temples:
//
//   * jungle temple at chunk -3435,146 (seed 0x2602c0de): cobblestone/mossy body, stairs,
//     tripwire + dispenser traps, hidden sticky-piston room and two chests, no jigsaw leaks.
//
//   node scripts/test-jungle-temple.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { capture, savePng, waitTicks } from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';
const CX = 400;
const CZ = -3949;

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
    p.pos.x = cx * 16 + 8; p.pos.y = 92; p.pos.z = cz * 16 + 8;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.vel = new p.pos.constructor(0, 0, 0);
    p.yaw = 0; p.pitch = 45;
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
      'cobblestone', 'mossy_cobblestone', 'cobblestone_stairs', 'chest', 'dispenser',
      'tripwire_hook', 'tripwire', 'sticky_piston', 'chiseled_stone_bricks', 'vine',
      'jigsaw', 'structure_block',
    ]);
    for (let x = cx * 16 - 40; x <= cx * 16 + 40; x++) {
      for (let z = cz * 16 - 40; z <= cz * 16 + 40; z++) {
        for (let y = 40; y <= 100; y++) {
          const state = m.level.getBlockState(x, y, z);
          if (!state) continue;
          const name = m.mc.blockOf(state).name;
          if (wanted.has(name)) blocks[name] = (blocks[name] ?? 0) + 1;
        }
      }
    }
    return blocks;
  }, [CX, CZ]);
  console.log('      temple blocks: ' + JSON.stringify(result));
  check('temple stone body is generated',
    (result.cobblestone ?? 0) + (result.mossy_cobblestone ?? 0) > 400
    && (result.cobblestone_stairs ?? 0) >= 10, result);
  check('tripwire/dispenser traps are generated',
    (result.tripwire_hook ?? 0) >= 4 && (result.tripwire ?? 0) >= 5
    && (result.dispenser ?? 0) >= 2, result);
  check('hidden piston room and chests are generated',
    (result.sticky_piston ?? 0) >= 3 && (result.chiseled_stone_bricks ?? 0) >= 3
    && (result.chest ?? 0) >= 2, result);
  check('no jigsaw/structure blocks leak',
    (result.jigsaw ?? 0) === 0 && (result.structure_block ?? 0) === 0, result);

  await ev(([cx, cz]) => {
    const m = window.__mc;
    const p = m.player;
    p.pos.x = cx * 16 + 26; p.pos.y = 88; p.pos.z = cz * 16 + 26;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.yaw = 135; p.pitch = 32;
  }, [CX, CZ]);
  await waitTicks(page, 20);
  savePng(await capture(page), 'shots/diag/jungle-temple.png');

  check('no template warnings', warnings.length === 0, warnings.slice(0, 3));
  check('no page errors', errors.length === 0, errors.slice(0, 3));
} finally {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  await browser.close();
  if (failed > 0) process.exitCode = 1;
}
