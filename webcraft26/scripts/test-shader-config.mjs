// Browser regression test for the shader-pack config screen (ShaderConfigScreen).
//
//   1. Video settings has exactly one entry point ("光影包配置") and no inline shader
//      quality/master toggle (those used to be duplicated);
//   2. the entry point opens ShaderConfigScreen;
//   3. the screen exposes the master toggle + quality cycle, and flipping the toggle
//      reaches the live renderer and GameOptions;
//   4. the quality cycle reaches renderer.shaderQuality;
//   5. the remaining seven rows (celestial/clouds/sim-distance cycles + cloud-shadows/
//      volumetric/reflection/sway checkboxes) persist through the shared options object
//      and reach the live renderer (N-audit follow-up #6).
//
//   node scripts/test-shader-config.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { prepareStage } from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';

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
  await prepareStage(page, { radius: 8, floor: 'stone' });

  const video = await ev(() => {
    const m = window.__mc;
    m.screens.open('video');
    const s = m.screens.current;
    return {
      screen: s?.constructor?.name,
      buttons: s.children.filter((c) => c.constructor?.name === 'Button').map((c) => c.message),
      cycles: s.children.filter((c) => c.constructor?.name === 'CycleButton').map((c) => c.message),
      checkboxes: s.children.filter((c) => c.constructor?.name === 'Checkbox').map((c) => c.message),
    };
  });
  const packEntry = video.buttons.filter((b) => String(b).includes('光影包'));
  check('video settings has one shader-pack entry point and no duplicate shader rows',
    video.screen === 'VideoSettingsScreen' && packEntry.length === 1
    && !video.cycles.some((l) => String(l).includes('光影画质') || String(l).includes('画质档位'))
    && !video.checkboxes.some((l) => String(l).trim() === '光影'),
    video);

  const opened = await ev(() => {
    const m = window.__mc;
    const s = m.screens.current;
    const entry = s.children.find((c) => c.constructor?.name === 'Button' && String(c.message).includes('光影包'));
    entry?.onPress?.();
    const next = m.screens.current;
    return {
      screen: next?.constructor?.name,
      cycles: next?.children.filter((c) => c.constructor?.name === 'CycleButton').map((c) => c.message),
      checkboxes: next?.children.filter((c) => c.constructor?.name === 'Checkbox').map((c) => c.message),
    };
  });
  check('the entry point opens ShaderConfigScreen with master toggle + quality cycle',
    opened.screen === 'ShaderConfigScreen'
    && opened.checkboxes.some((l) => String(l).trim() === '光影')
    && opened.cycles.some((l) => String(l).includes('光影画质') || String(l).includes('画质档位')),
    opened);

  const toggled = await ev(() => {
    const m = window.__mc;
    const s = m.screens.current;
    const find = (needle) => s.children.find(
      (c) => c.constructor?.name === 'Checkbox' && String(c.message).trim() === needle,
    );
    const shaders = find('光影');
    shaders?.setSelected(false);
    const off = {
      renderer: m.renderer.shadersEnabled,
      option: m.options.shaders,
      selected: shaders?.selected,
    };
    shaders?.setSelected(true);
    return {
      off,
      on: { renderer: m.renderer.shadersEnabled, option: m.options.shaders },
    };
  });
  check('the master toggle reaches the live renderer and GameOptions.shaders',
    toggled.off.renderer === false && toggled.off.option === false && toggled.off.selected === false
    && toggled.on.renderer === true && toggled.on.option === true,
    toggled);

  const quality = await ev(() => {
    const m = window.__mc;
    const s = m.screens.current;
    const cycle = s.children.find(
      (c) => c.constructor?.name === 'CycleButton'
        && (String(c.message).includes('画质档位') || String(c.message).includes('光影画质')),
    );
    cycle?.setValue?.('medium');
    return { renderer: m.renderer.shaderQuality, option: m.options.shaderQuality };
  });
  check('the quality cycle reaches renderer.shaderQuality',
    quality.renderer === 'medium' && quality.option === 'medium', quality);

  // N-audit follow-up #6: the remaining seven rows persist through the shared options
  // object (deps.options == window.__mc.options) and reach the live renderer via the
  // Game.onOptionChange wiring. Widget order follows addOptions(): cycles are
  // [画质, 日月样式, 云, 模拟距离], checkboxes are [光影, 云影, 体积光, 水面反射, 植被摆动].
  const rows = await ev(() => {
    const m = window.__mc;
    const s = m.screens.current;
    const cycles = s.children.filter((c) => c.constructor?.name === 'CycleButton');
    const boxes = s.children.filter((c) => c.constructor?.name === 'Checkbox');
    const [, celestial, clouds, sim] = cycles;
    const [, shadows, shafts, refl, sway] = boxes;
    celestial?.setValue?.('procedural');
    clouds?.setValue?.('fast');
    sim?.setValue?.(16);
    shadows?.setSelected(false);
    shafts?.setSelected(false);
    refl?.setSelected(false);
    sway?.setSelected(false);
    return {
      structure: { cycles: cycles.length, boxes: boxes.length },
      labels: { celestial: celestial?.message, clouds: clouds?.message, sim: sim?.message,
        shadows: shadows?.message, shafts: shafts?.message, refl: refl?.message, sway: sway?.message },
      celestial: { option: m.options.celestialStyle, renderer: m.skyRenderer?.celestialStyle },
      clouds: { option: m.options.cloudsQuality, renderer: m.cloudRenderer?.quality },
      simDistance: { option: m.options.simDistance, renderer: m.entityManager?.simDistance },
      cloudShadows: { option: m.options.cloudShadows, renderer: m.renderer?.cloudShadowsEnabled },
      volumetricLight: { option: m.options.volumetricLight, renderer: m.renderer?.post?.volumetricEnabled },
      skyReflection: { option: m.options.skyReflection, renderer: m.renderer?.skyReflectionEffects },
      vegetationSway: { option: m.options.vegetationSway, renderer: m.renderer?.swayEnabled },
    };
  });
  check('shader config screen has the expected 4 cycles + 5 checkboxes', rows.structure.cycles === 4 && rows.structure.boxes === 5,
    rows.structure);
  check('celestial style persists and reaches skyRenderer', rows.celestial.option === 'procedural' && rows.celestial.renderer === 'procedural', rows.celestial);
  check('cloud quality persists and reaches cloudRenderer', rows.clouds.option === 'fast' && rows.clouds.renderer === 'fast', rows.clouds);
  check('sim distance persists and reaches entityManager', rows.simDistance.option === 16 && rows.simDistance.renderer === 16, rows.simDistance);
  check('cloud shadows persists and reaches the terrain shader', rows.cloudShadows.option === false && rows.cloudShadows.renderer === false, rows.cloudShadows);
  check('volumetric light persists and reaches the post pipeline', rows.volumetricLight.option === false && rows.volumetricLight.renderer === false, rows.volumetricLight);
  check('sky reflection persists and reaches the water shader', rows.skyReflection.option === false && rows.skyReflection.renderer === false, rows.skyReflection);
  check('vegetation sway persists and reaches the renderer', rows.vegetationSway.option === false && rows.vegetationSway.renderer === false, rows.vegetationSway);

  check('no page errors', errors.length === 0, errors.slice(0, 3));
} catch (err) {
  console.log('ERROR', err);
  results.push({ name: 'probe', ok: false });
} finally {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  await browser.close();
  if (failed > 0) process.exitCode = 1;
}
