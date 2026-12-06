// Regression probe: does a light source actually reach the RENDERED frame?
//
// probe-light.mjs checks the stored light values only. This one closes the loop:
// build a sealed dark room at midnight, screenshot it, place a torch, screenshot,
// remove the torch, screenshot. The lit frame must be measurably brighter around
// the torch and the frame must return to the dark baseline (i.e. the section mesh
// is rebuilt when LightEngine changes the light, including across chunk borders).
//
//   node scripts/probe-light-render.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { prepareStage, frameCamera, waitTicks, capture, readPng } from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 900, height: 640 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 400)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ev = (fn, arg) => page.evaluate(fn, arg);
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
};

/** Mean luminance of the central rectangle of a PNG buffer. */
function meanLuma(buffer, rect) {
  const png = readPng(buffer);
  let sum = 0, n = 0;
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const i = (y * png.width + x) * 4;
      sum += 0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2];
      n++;
    }
  }
  return sum / n;
}

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  await sleep(1200);
  // y=240 keeps the arena far above the world, so no terrain leaks in. Midnight.
  const stage = await prepareStage(page, {
    radius: 4, floor: 'stone', time: 18000, y: 240,
  });
  // prepareStage's camera option is in absolute world coordinates, but the arena is built
  // around the player's column, so place the camera from the returned stage coordinates.
  await frameCamera(page, {
    x: stage.x + 0.5, y: stage.floorY + 1.8, z: stage.z + 2.5, yaw: 180, pitch: 18,
  });

  // Seal the arena: walls + ceiling of stone, one 3x3 room around the camera.
  await ev((s) => {
    const m = window.__mc;
    const stone = m.mc.stateOf('stone');
    const bx = s.x, bz = s.z, fy = s.floorY;
    for (let dy = 0; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        m.level.setBlockState(bx + dx, fy + dy, bz - 4, stone); // north wall
        m.level.setBlockState(bx + dx, fy + dy, bz + 4, stone); // south wall
      }
      for (let dz = -4; dz <= 4; dz++) {
        m.level.setBlockState(bx - 4, fy + dy, bz + dz, stone); // west wall
        m.level.setBlockState(bx + 4, fy + dy, bz + dz, stone); // east wall
      }
    }
    for (let dx = -4; dx <= 4; dx++) {
      for (let dz = -4; dz <= 4; dz++) m.level.setBlockState(bx + dx, fy + 5, bz + dz, stone);
    }
    m.setShaders(true);
    m.level.time = 18000;
    m.daylightCycle = false;
    m.level.setRainOverride(0);
    m.level.flush?.();
  }, stage);
  await waitTicks(page, 8);

  const clip = { x: 250, y: 160, width: 400, height: 300 };
  const dark = await capture(page, clip);
  const darkLuma = meanLuma(dark, { x: 0, y: 0, width: 400, height: 300 });

  // Torch on the floor 2.5 blocks in front of the camera, in the middle of the view.
  await ev((s) => {
    const m = window.__mc;
    m.level.setBlockState(s.x, s.floorY, s.z, m.mc.stateOf('torch'));
    m.level.flush?.();
  }, stage);
  await waitTicks(page, 8);
  const lit = await capture(page, clip);
  const litLuma = meanLuma(lit, { x: 0, y: 0, width: 400, height: 300 });

  await ev((s) => {
    const m = window.__mc;
    m.level.setBlockState(s.x, s.floorY, s.z, 0);
    m.level.flush?.();
  }, stage);
  await waitTicks(page, 8);
  const relit = await capture(page, clip);
  const relitLuma = meanLuma(relit, { x: 0, y: 0, width: 400, height: 300 });

  // The shader pipeline lifts pure black a little (ambient + exposure), so "dark" is a
  // relative baseline, not 0. 26 vs 62 in the lit frame is the meaningful gap.
  check('sealed midnight room renders dark', darkLuma < 35, { darkLuma: +darkLuma.toFixed(2) });
  check('placing a torch brightens the rendered frame', litLuma > darkLuma + 8,
    { darkLuma: +darkLuma.toFixed(2), litLuma: +litLuma.toFixed(2) });
  check('removing the torch returns the frame to the dark baseline', relitLuma < darkLuma + 4,
    { darkLuma: +darkLuma.toFixed(2), relitLuma: +relitLuma.toFixed(2) });
  check('no page errors', errors.length === 0, errors.slice(0, 3));
} finally {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  await browser.close();
  if (failed > 0) process.exitCode = 1;
}
