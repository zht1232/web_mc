// Diagnostic: what still moves in the frozen stage? (3 captures, pairwise diffs)
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { prepareStage, capture, waitTicks } from './lib/stage.mjs';
import fs from 'fs';
import { PNG } from 'pngjs';

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
try {
  await page.goto('http://127.0.0.1:5174/?play&perf=0', { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  await new Promise((r) => setTimeout(r, 1200));
  const stage = await prepareStage(page, { radius: 16, floor: 'stone', time: 6000 });
  await page.evaluate(() => {
    const m = window.__mc;
    m.renderer.swayEnabled = false;
    m.renderer.post.cloudsEnabled = false;
    m.renderer.cloudShadowsEnabled = false;
    m.renderer.post.taaOff = true;
    m.renderer.post.cloudShadowsEnabled = false; // in case it lives on post
  });
  await waitTicks(page, 6);
  const state = await page.evaluate(() => {
    const m = window.__mc;
    return {
      sway: m.renderer.swayEnabled,
      clouds: m.renderer.post.cloudsEnabled,
      cshadowRenderer: m.renderer.cloudShadowsEnabled,
      cshadowPost: m.renderer.post.cloudShadowsEnabled,
      taa: m.renderer.post.taaOff,
      time: m.level.time,
    };
  });
  console.log('state', JSON.stringify(state));
  const shots = [];
  for (let i = 0; i < 3; i++) {
    await waitTicks(page, 4);
    shots.push(await capture(page, stage.clip));
  }
  const pngs = shots.map((b) => PNG.sync.read(b));
  fs.writeFileSync('shots/diag/frozen0.png', shots[0]);
  fs.writeFileSync('shots/diag/frozen1.png', shots[1]);
  for (let i = 1; i < pngs.length; i++) {
    let n = 0;
    const bands = {};
    for (let y = 0; y < pngs[i].height; y++) for (let x = 0; x < pngs[i].width; x++) {
      const p = (y * pngs[i].width + x) * 4;
      if (Math.abs(pngs[i].data[p] - pngs[i-1].data[p]) > 40
        || Math.abs(pngs[i].data[p+1] - pngs[i-1].data[p+1]) > 40
        || Math.abs(pngs[i].data[p+2] - pngs[i-1].data[p+2]) > 40) {
        n++;
        const k = Math.floor(x / 60) * 60 + ',' + Math.floor(y / 40) * 40;
        bands[k] = (bands[k] || 0) + 1;
      }
    }
    console.log(`pair ${i - 1}->${i} changed=${n}`, Object.entries(bands).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, c]) => k + ':' + c).join('  '));
  }
} finally { await browser.close(); }
