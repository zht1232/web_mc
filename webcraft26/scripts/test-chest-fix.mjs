// Chest fix verification (model flip / lid animation / GUI two-strip background):
//   node scripts/test-chest-fix.mjs [--url http://127.0.0.1:5174]
// Places a chest in front of the player, captures:
//   1. closed chest 3D (model orientation + texture rows),
//   2. chest GUI open (two-strip background, slot alignment),
//   3. lid animating while the GUI is open (container screens do not pause the world),
//   4. lid closing after the GUI closes.
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import fs from 'node:fs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';
const outDir = 'shots/chest-fix';
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 1100, height: 700 } })).newPage();
page.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 300)));

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  await page.waitForTimeout(1500);

  const spot = await page.evaluate(() => {
    const m = window.__mc;
    const px = Math.floor(m.player.pos.x);
    const pz = Math.floor(m.player.pos.z);
    const baseY = Math.floor(m.player.pos.y);
    let gy = null;
    for (let y = baseY + 25; y >= baseY - 40; y--) {
      if (m.level.getBlockState(px, y, pz)) { gy = y; break; }
    }
    // a chest 3 blocks south of the player, on the ground
    const cx = px, cy = gy + 1, cz = pz + 3;
    m.level.setBlockState(cx, cy, cz, m.mc.stateOf('chest', { facing: 'north' }));
    // aim the camera at the chest
    const dx = cx + 0.5 - m.player.pos.x;
    const dz = cz + 0.5 - m.player.pos.z;
    const dy = (cy + 0.5) - (m.player.pos.y + 1.62);
    m.player.yaw = Math.atan2(-dx, -dz);
    m.player.pitch = Math.atan2(dy, Math.hypot(dx, dz));
    return { cx, cy, cz };
  });
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${outDir}/1-chest-closed.png` });

  // open the chest GUI through the real interaction path
  await page.evaluate((s) => { window.__mc.openBlockContainer('chest', s.cx, s.cy, s.cz); }, spot);
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${outDir}/2-chest-gui.png` });
  // lid should now be open (0.1/tick from 0 -> 1 reaches 1.0 in 10 ticks)
  const lidState = await page.evaluate((s) => {
    const m = window.__mc;
    const key = `${s.cx},${s.cy},${s.cz}`;
    const lid = m.chestLids?.get(key);
    return { open: lid?.open, should: lid?.should, screen: m.screens.current?.constructor?.name };
  }, spot);
  console.log('lid while GUI open:', JSON.stringify(lidState));
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${outDir}/3-chest-lid-open-behind-gui.png` });

  // close the GUI: the lid starts closing
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  await page.screenshot({ path: `${outDir}/4-chest-lid-closing.png` });
  const mid = await page.evaluate((s) => {
    const lid = window.__mc.chestLids?.get(`${s.cx},${s.cy},${s.cz}`);
    return { open: lid?.open, should: lid?.should };
  }, spot);
  console.log('lid mid-close:', JSON.stringify(mid));
  await page.waitForTimeout(1500);
  const done = await page.evaluate((s) => {
    const lid = window.__mc.chestLids?.get(`${s.cx},${s.cy},${s.cz}`);
    return { open: lid?.open, should: lid?.should };
  }, spot);
  console.log('lid after close:', JSON.stringify(done));
} finally {
  await browser.close();
}
console.log(`screenshots in webcraft26/${outDir}`);
