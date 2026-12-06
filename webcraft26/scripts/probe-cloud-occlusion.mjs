// Regression probe: volumetric clouds must NOT composite over terrain or the hand.
//
// The cloud composite (CLOUD_FRAG) terminates the slab march against
// min(postHandDepth, preHandDepth). The hand pass clears the shared depth buffer (vanilla
// GameRenderer.renderLevel), so neither copy alone is complete; if the composite ever reads
// only one of them, every non-hand pixel reads as sky and the clouds paint over the world.
//
// Scenario A: camera at player level inside a closed stone-wall ring — every pixel is terrain.
//   Clouds ON vs OFF must differ by ~0 pixels (occlusion works).
// Scenario B: camera looking up from below the deck — the sky band must differ (clouds alive).
//
//   node scripts/probe-cloud-occlusion.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { prepareStage, capture, readPng, savePng, waitTicks } from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 400)));
page.on('console', (msg) => {
  if (msg.type() === 'error' && /shader|webgl|program|cloud/i.test(msg.text())) {
    errors.push(msg.text().slice(0, 400));
  }
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ev = (fn, arg) => page.evaluate(fn, arg);
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
};
const diffCount = (a, b, y0, y1) => {
  let changed = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < a.width; x++) {
      const p = (y * a.width + x) * 4;
      total++;
      if (Math.abs(a.data[p] - b.data[p]) > 16
        || Math.abs(a.data[p + 1] - b.data[p + 1]) > 16
        || Math.abs(a.data[p + 2] - b.data[p + 2]) > 16) changed++;
    }
  }
  return { changed, total };
};

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  await sleep(1200);

  await ev(() => {
    const m = window.__mc;
    m.renderer.shadersEnabled = true;
    m.renderer.post.setQuality('high');
    m.renderer.swayEnabled = false;
    m.renderer.post.cloudsEnabled = true;
    m.renderer.post.cloudsStrength = 1;
    m.level.time = 6000;
  });

  // --- Scenario A: enclosed wall ring, whole frame is terrain -----------------
  const stage = await prepareStage(page, {
    y: 90,
    radius: 6,
    floor: 'stone',
    time: 6000,
    camera: { yaw: 0, pitch: 8, fov: 75 },
  });
  await ev((s) => {
    const m = window.__mc;
    // Ring wall 8 blocks out, 30 tall: every ray at pitch +8 hits stone, no sky.
    for (let d = -14; d <= 14; d++) {
      for (let h = 0; h <= 30; h++) {
        m.level.setBlockState(s.x + d, s.floorY + h, s.z + 8, 1);
        m.level.setBlockState(s.x + d, s.floorY + h, s.z - 8, 1);
        m.level.setBlockState(s.x + 8, s.floorY + h, s.z + d, 1);
        m.level.setBlockState(s.x - 8, s.floorY + h, s.z + d, 1);
      }
    }
    const p = m.player;
    p.flying = true;
    p.pos.x = s.x + 0.5;
    p.pos.y = s.floorY + 2;
    p.pos.z = s.z + 0.5;
    p.prevPos.x = p.pos.x;
    p.prevPos.y = p.pos.y;
    p.prevPos.z = p.pos.z;
    p.yaw = 0;
    p.pitch = 8;
    p.vel = new p.pos.constructor(0, 0, 0);
  }, stage);
  await waitTicks(page, 10);
  await sleep(400);

  const wallInfo = await ev(() => {
    const m = window.__mc;
    return { clouds: m.renderer.post.stats.clouds, glError: m.renderer.post.stats.lastGlError };
  });
  check('cloud pass active with terrain filling the frame', wallInfo.clouds === true && wallInfo.glError === 0, wallInfo);

  const wallOn = readPng(await capture(page, stage.clip));
  savePng(await capture(page), 'shots/diag/occlusion-wall-on.png');
  await ev(() => { window.__mc.renderer.post.cloudsStrength = 0; });
  await waitTicks(page, 4);
  const wallOff = readPng(await capture(page, stage.clip));
  savePng(await capture(page), 'shots/diag/occlusion-wall-off.png');
  await ev(() => { window.__mc.renderer.post.cloudsStrength = 1; });

  const wallDiff = diffCount(wallOn, wallOff, 0, wallOn.height);
  check('clouds do not composite over terrain (occlusion fix)',
    wallDiff.changed / Math.max(1, wallDiff.total) < 0.02, wallDiff);

  // --- Scenario B: looking up from below the deck, sky band shows clouds -------
  await ev((s) => {
    const m = window.__mc;
    const p = m.player;
    p.pos.y = s.floorY + 40;
    p.prevPos.y = p.pos.y;
    p.pitch = -35;
  }, stage);
  await waitTicks(page, 10);
  await sleep(400);

  const skyOn = readPng(await capture(page, stage.clip));
  savePng(await capture(page), 'shots/diag/occlusion-sky-on.png');
  await ev(() => { window.__mc.renderer.post.cloudsStrength = 0; });
  await waitTicks(page, 4);
  const skyOff = readPng(await capture(page, stage.clip));
  await ev(() => { window.__mc.renderer.post.cloudsStrength = 1; });

  const skyDiff = diffCount(skyOn, skyOff, 0, Math.floor(skyOn.height * 0.4));
  check('clouds remain visible in the sky band (not killed by the fix)',
    skyDiff.changed / Math.max(1, skyDiff.total) > 0.05, skyDiff);

  check('no shader/page errors', errors.length === 0, errors.slice(0, 3));
} finally {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  await browser.close();
  if (failed > 0) process.exitCode = 1;
}
