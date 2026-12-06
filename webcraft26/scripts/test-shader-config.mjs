// Browser regression test for the shader-pack config screen (ShaderConfigScreen).
//
//   1. Video settings has exactly one entry point ("光影包配置") and no inline shader
//      quality/master toggle (those used to be duplicated);
//   2. the entry point opens ShaderConfigScreen;
//   3. the screen exposes the master toggle + quality cycle, and flipping the toggle
//      reaches the live renderer and GameOptions;
//   4. the quality cycle reaches renderer.shaderQuality.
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
