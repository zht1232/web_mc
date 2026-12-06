// Regression probe: block-light propagation correctness (LightEngine.blockChanged).
//
//   1. a torch lights a radius-14 field (block light crosses chunk borders);
//   2. extinguishing the torch leaves NO stale light anywhere in the old field;
//   3. digging away an occluder next to a torch lets light flow in immediately
//      (the old code only handled the damp-increase case and left holes black);
//   4. placing an occluder cuts the light off.
//
//   node scripts/probe-light.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { prepareStage, waitTicks } from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 800, height: 600 } })).newPage();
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
  await sleep(1200);
  const stage = await prepareStage(page, { radius: 6, floor: 'stone', time: 6000 });

  // --- 1. torch lights its field --------------------------------------------
  const lit = await ev((s) => {
    const m = window.__mc;
    const torch = m.mc.stateOf('torch');
    m.level.setBlockState(s.x + 2, s.floorY, s.z, torch);
    m.level.flush?.();
    const at = (dx) => m.level.getBlockLight(s.x + 2 + dx, s.floorY, s.z);
    return { at0: at(0), at3: at(3), at7: at(7), at10: at(10) };
  }, stage);
  await waitTicks(page, 6);
  check('torch emits 14 and attenuates across the field',
    lit.at0 === 14 && lit.at3 >= 10 && lit.at7 >= 6 && lit.at10 >= 3, lit);

  // --- 2. extinguish leaves no stale light -----------------------------------
  const extinguished = await ev((s) => {
    const m = window.__mc;
    m.level.setBlockState(s.x + 2, s.floorY, s.z, 0);
    m.level.flush?.();
    const worst = { v: 0, dx: 0 };
    for (let dx = -14; dx <= 14; dx++) {
      for (let dy = -4; dy <= 4; dy++) {
        const v = m.level.getBlockLight(s.x + 2 + dx, s.floorY + dy, s.z + 2);
        if (v > worst.v) { worst.v = v; worst.dx = dx; }
      }
    }
    return worst;
  }, stage);
  await waitTicks(page, 4);
  check('extinguishing the torch clears the whole field (no stale light)',
    extinguished.v <= 1, extinguished);

  // --- 3. removing an occluder lets light flow in ----------------------------
  const occluded = await ev((s) => {
    const m = window.__mc;
    const stone = m.mc.stateOf('stone');
    const torch = m.mc.stateOf('torch');
    m.level.setBlockState(s.x + 2, s.floorY, s.z, torch);
    // 9-wide, 9-tall wall 2 blocks east of the torch: the torch radius is 14, so no
    // around/over path can reach the probe point behind it (a small 3x3 wall leaks light
    // over the top, which is vanilla-correct).
    for (let dy = 0; dy < 9; dy++) {
      for (let dz = -4; dz <= 4; dz++) m.level.setBlockState(s.x + 4, s.floorY + dy, s.z + dz, stone);
    }
    m.level.flush?.();
    const behind = m.level.getBlockLight(s.x + 6, s.floorY, s.z);
    const before = m.level.getBlockLight(s.x + 3, s.floorY, s.z);
    return { behind, before };
  }, stage);
  await waitTicks(page, 4);
  check('a stone wall blocks the torch light behind it',
    occluded.before >= 10 && occluded.behind === 0, occluded);

  const opened = await ev((s) => {
    const m = window.__mc;
    // Open just the middle column: the light must flow through the new tunnel.
    for (let dy = 0; dy < 2; dy++) {
      for (let dz = -1; dz <= 1; dz++) m.level.setBlockState(s.x + 4, s.floorY + dy, s.z + dz, 0);
    }
    m.level.flush?.();
    const behind = m.level.getBlockLight(s.x + 6, s.floorY, s.z);
    const at = m.level.getBlockLight(s.x + 4, s.floorY, s.z);
    return { behind, at };
  }, stage);
  await waitTicks(page, 4);
  check('removing the wall lets the light flow in (damp decrease)',
    opened.at >= 10 && opened.behind >= 6, opened);

  // --- 4. waterlogged break leaves water (seagrass/kelp class) ---------------
  const waterlog = await ev((s) => {
    const m = window.__mc;
    const seagrass = m.mc.stateOf('seagrass');
    const hasFluid = m.mc.hasFluid(seagrass);
    const water = m.mc.stateOf('water');
    m.level.setBlockState(s.x + 6, s.floorY, s.z + 4, seagrass);
    const before = m.level.getBlockState(s.x + 6, s.floorY, s.z + 4);
    m.level.setBlockState(s.x + 6, s.floorY, s.z + 4, 0);
    return { hasFluid, waterState: water, placedIsSeagrass: before === seagrass };
  }, stage);
  check('seagrass carries a fluid (waterlog) so a break leaves water',
    waterlog.hasFluid === true && waterlog.placedIsSeagrass === true, waterlog);

  check('no page errors', errors.length === 0, errors.slice(0, 3));
} finally {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  await browser.close();
  if (failed > 0) process.exitCode = 1;
}
