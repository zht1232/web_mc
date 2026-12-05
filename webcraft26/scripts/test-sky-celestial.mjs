// Browser probe for the GAP-AUDIT §C lighting batch:
//   C1 procedural sun (SUN_MOON_STYLE 2): soft disc + atmospheric glow feeding bloom
//   C2 procedural moon: surface noise + phase crescent + halo
//   C3 CLOUD_SHADOWS: the cloud deck darkens the direct sun term on terrain
//
//   node scripts/test-sky-celestial.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import {
  prepareStage, capture, readPng, savePng, waitTicks, diffPng,
} from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 400)));
page.on('console', (msg) => {
  if (msg.type() === 'error' && /shader|webgl|program|uniform|sampler/i.test(msg.text())) {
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

/** Mean / max luminance and near-white pixel count for a PNG. */
function lumStats(png, rect = null) {
  const img = Buffer.isBuffer(png) ? readPng(png) : png;
  const r = rect ?? { x: 0, y: 0, width: img.width, height: img.height };
  let sum = 0, max = 0, bright = 0, n = 0;
  for (let y = r.y; y < r.y + r.height; y++) {
    for (let x = r.x; x < r.x + r.width; x++) {
      const i = (y * img.width + x) * 4;
      const l = 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
      sum += l; n++;
      if (l > max) max = l;
      if (l > 240) bright++;
    }
  }
  return { mean: +(sum / Math.max(1, n)).toFixed(2), max: +max.toFixed(1), bright, pixels: n };
}

/** Number of pixels below / above a luminance cut inside a rect. */
function maskSpread(png, rect, cut = 200) {
  const img = Buffer.isBuffer(png) ? readPng(png) : png;
  let dark = 0, light = 0;
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const i = (y * img.width + x) * 4;
      const l = img.data[i];
      if (l < cut) dark++; else light++;
    }
  }
  return { dark, light };
}

async function configureSky(time) {
  await ev((t) => {
    const m = window.__mc;
    m.level.time = t;
    m.level.gameTime = 0;           // full moon (phase 0) for the night captures
    m.renderer.shadersEnabled = true;
    m.renderer.post.setQuality('high');
    m.renderer.swayEnabled = false;
    m.renderer.post.volumetricEnabled = false;
    m.renderer.post.cloudsEnabled = false;
    m.renderer.debugMode = 0;
    m.daylightCycle = false;
  }, time);
  await waitTicks(page, 8);
  await sleep(500);
}

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  await sleep(1200);

  // ---------------------------------------------------------------- C1 sun
  const sunStage = await prepareStage(page, {
    y: 240, radius: 6, clear: 8, time: 6000,
    camera: { yaw: 0, pitch: -78, fov: 75 },
  });
  await configureSky(6000);
  await ev(() => { window.__mc.skyRenderer.celestialStyle = 'procedural'; });

  const info = await ev(() => ({
    style: window.__mc.skyRenderer.celestialStyle,
    noise: !!window.__mc.skyRenderer.noiseTexture,
    glError: window.__mc.renderer.post.stats.lastGlError,
    shaders: window.__mc.renderer.shadersEnabled,
  }));
  check('C1 sky renderer exposes procedural style + noise', info.style === 'procedural' && info.noise, info);

  const sunRect = { x: 300, y: 60, width: 400, height: 360 };
  const procSun = await capture(page, sunStage.clip);
  savePng(procSun, 'shots/diag/sky-c1-sun-procedural.png');
  const procSunStats = lumStats(procSun, sunRect);

  await ev(() => { window.__mc.skyRenderer.celestialStyle = 'textured'; });
  await waitTicks(page, 4);
  await sleep(300);
  const texSun = await capture(page, sunStage.clip);
  savePng(texSun, 'shots/diag/sky-c1-sun-textured.png');
  const texSunStats = lumStats(texSun, sunRect);

  const sunDiff = diffPng(procSun, texSun);
  check('C1 procedural sun renders (differs from vanilla quad)', sunDiff.changed > 400,
    { changed: sunDiff.changed, proc: procSunStats, textured: texSunStats });
  check('C1 sun disk/glow is bright (HDR bloom source)', procSunStats.max > 200 && procSunStats.bright > 40,
    procSunStats);

  // ---------------------------------------------------------------- C2 moon
  await ev(() => { window.__mc.skyRenderer.celestialStyle = 'procedural'; });
  await prepareStage(page, {
    y: 240, radius: 6, clear: 8, time: 18000,
    camera: { yaw: 0, pitch: -78, fov: 75 },
  });
  await configureSky(18000);
  await ev(() => { window.__mc.skyRenderer.celestialStyle = 'procedural'; });

  const moonRect = { x: 300, y: 60, width: 400, height: 360 };
  const procMoon = await capture(page, sunStage.clip);
  savePng(procMoon, 'shots/diag/sky-c2-moon-procedural.png');
  const procMoonStats = lumStats(procMoon, moonRect);

  await ev(() => { window.__mc.skyRenderer.celestialStyle = 'textured'; });
  await waitTicks(page, 4);
  await sleep(300);
  const texMoon = await capture(page, sunStage.clip);
  savePng(texMoon, 'shots/diag/sky-c2-moon-textured.png');
  const moonDiff = diffPng(procMoon, texMoon);
  check('C2 procedural moon/phase/halo renders (differs from vanilla phases)', moonDiff.changed > 200,
    { changed: moonDiff.changed, proc: procMoonStats });

  // Phase 2 (half moon): the crescent cutter must reduce the lit area markedly vs the full moon.
  await ev(() => {
    window.__mc.skyRenderer.celestialStyle = 'procedural';
    window.__mc.level.gameTime = 24000 * 2;
  });
  await waitTicks(page, 4);
  await sleep(300);
  const halfMoon = await capture(page, sunStage.clip);
  savePng(halfMoon, 'shots/diag/sky-c2-moon-phase2.png');
  const halfMoonStats = lumStats(halfMoon, moonRect);
  check('C2 moon phase crescent reduces the lit area', halfMoonStats.bright < procMoonStats.bright * 0.85,
    { full: procMoonStats.bright, phase2: halfMoonStats.bright });
  await ev(() => { window.__mc.level.gameTime = 0; });

  // ------------------------------------------------------ C3 cloud shadows
  // A large smooth-stone deck at y=150 below the 192-block cloud layer, camera looking straight
  // down: the whole frame is uniform lit stone, so cloud cover reads as dark blotches. The deck
  // never casts onto itself, so the shadow-map term stays lit and only the cloud term varies.
  const spawn = await ev(() => ({ x: Math.round(window.__mc.player.pos.x), z: Math.round(window.__mc.player.pos.z) }));
  const groundStage = await prepareStage(page, {
    x: spawn.x, z: spawn.z,
    y: 150, radius: 40, clear: 2, floor: 'smooth_stone', time: 6000,
    camera: { y: 190, pitch: 88, fov: 100 },
  });
  await configureSky(6000);
  await ev(() => {
    const m = window.__mc;
    m.skyRenderer.celestialStyle = 'procedural';
    m.renderer.cloudShadowsEnabled = true;
    m.renderer.post.taaOff = true;
    m.renderer.debugMode = 15;
  });

  // Cloud blobs are thousands of blocks wide, so the arena may sit under clear sky. The shadow
  // sample is translated by the wind clock (1 block/s), so scan it until a cloud covers the deck.
  const maskImg0 = readPng(await capture(page, groundStage.clip));
  const rect = { x: 0, y: 0, width: maskImg0.width, height: maskImg0.height };
  let wind = 0;
  let spread = { dark: 0, light: 0 };
  for (let w = 0; w <= 3600; w += 120) {
    await ev((v) => { window.__mc.renderer.cloudShadowWind = v; }, w);
    await sleep(140);
    const png = await capture(page, groundStage.clip);
    const s = maskSpread(png, rect, 150);
    if (s.dark > spread.dark) { spread = s; wind = w; }
    if (s.dark > 500) break;
  }
  await ev((v) => { window.__mc.renderer.cloudShadowWind = v; }, wind);
  await waitTicks(page, 4);
  await sleep(300);
  const maskPng = await capture(page, groundStage.clip);
  savePng(maskPng, 'shots/diag/sky-c3-cloudshadow-mask.png');
  check('C3 cloud shadow mask reaches the ground', spread.dark > 500, { wind, ...spread });

  await ev(() => { window.__mc.renderer.debugMode = 0; });
  await waitTicks(page, 4);
  await sleep(300);
  const shadowsOn = await capture(page, groundStage.clip);
  savePng(shadowsOn, 'shots/diag/sky-c3-cloudshadow-on.png');

  await ev(() => { window.__mc.renderer.cloudShadowsEnabled = false; });
  await waitTicks(page, 4);
  await sleep(300);
  const shadowsOff = await capture(page, groundStage.clip);
  savePng(shadowsOff, 'shots/diag/sky-c3-cloudshadow-off.png');

  const shadowDiff = diffPng(shadowsOn, shadowsOff);
  check('C3 cloud shadows darken terrain (A/B on/off)', shadowDiff.changed > 200,
    { changed: shadowDiff.changed, bbox: shadowDiff.bbox });

  const onStats = lumStats(shadowsOn, rect);
  const offStats = lumStats(shadowsOff, rect);
  check('C3 cloudy ground is darker than clear ground', onStats.mean < offStats.mean - 0.2,
    { on: onStats.mean, off: offStats.mean });

  const glError = await ev(() => window.__mc.renderer.post.stats.lastGlError);
  check('no WebGL error after sky/cloud passes', glError === 0, { glError });
  check('no shader/page errors', errors.length === 0, errors.slice(0, 3));
} catch (e) {
  console.error('PROBE ERROR', e);
  results.push({ name: 'probe completed', ok: false });
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
