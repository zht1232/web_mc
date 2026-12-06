// Browser regression test for the chest rendering fix (GAP-AUDIT B7/E, user report
// 2026-12-06: chests were invisible in the world, blank in the inventory, and their
// GUI showed a bare item count without an icon):
//
//   * the chest block model is builtin/entity (noGeometry) — the section mesher collects
//     chest positions and ChestBlockEntityRenderer draws the vanilla model through the
//     entity batch (pixel diff around the placed chest must be non-zero);
//   * the chest item icon is baked from the 3D model (atlas cell must contain opaque
//     pixels — it used to be 0/1024);
//   * right-clicking the chest opens ChestScreen and the GUI renders slot rows.
//
//   node scripts/test-chest-render.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { savePng } from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 1100, height: 700 } })).newPage();
page.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 400)));
const sleep = (ms) => page.waitForTimeout(ms);
const ev = (fn, arg) => page.evaluate(fn, arg);
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
};

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  await sleep(1500);

  await ev(() => {
    const m = window.__mc;
    const p = m.player;
    m.renderer.shadersEnabled = false;
    m.renderer.shaderQuality = 'low';
    m.level.time = 6000;
    m.options.gamemode = 'creative';
    p.flying = true;
    p.vel.x = 0; p.vel.y = 0; p.vel.z = 0;
    const bx = Math.floor(p.pos.x), by = Math.floor(p.pos.y), bz = Math.floor(p.pos.z);
    p.pos.x = bx + 0.5; p.pos.y = by + 1.6; p.pos.z = bz + 2.5;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.yaw = 180; p.pitch = 6;
    window.__spot = { bx, by, bz, x: bx, y: by + 1, z: bz - 3 };
    // flatten the area so only the chest changes between the two shots
    for (let dx = -2; dx <= 2; dx++)
      for (let dy = -1; dy <= 3; dy++)
        for (let dz = -7; dz <= 2; dz++) m.level.setBlockState(bx + dx, by + dy, bz + dz, 0);
  });

  // ---- 1. world render: pixel diff with vs without the chest ----------------
  for (let i = 0; i < 300; i++) {
    if (await ev(() => window.__mc.renderer.pendingRebuilds) < 10) break;
    await sleep(200);
  }
  await sleep(600);
  const before = await page.screenshot();
  await ev((b) => {
    const m = window.__mc;
    const s = window.__spot;
    m.level.setBlockState(s.x, s.y, s.z, m.mc.stateOf(b));
  }, 'chest');
  for (let i = 0; i < 300; i++) {
    if (await ev(() => window.__mc.renderer.pendingRebuilds) < 10) break;
    await sleep(200);
  }
  await sleep(600);
  const after = await page.screenshot();
  savePng(after, 'shots/g1/test-chest-world.png');
  // exact check: count differing pixels via canvas draw of the two PNGs
  const px = await page.evaluate(async ({ aB64, bB64 }) => {
    const load = (b64) => new Promise((res) => {
      const img = new Image();
      img.onload = () => res(img);
      img.src = 'data:image/png;base64,' + b64;
    });
    const [ia, ib] = await Promise.all([load(aB64), load(bB64)]);
    const w = ia.width, h = ia.height;
    const ca = document.createElement('canvas'); ca.width = w; ca.height = h;
    const cb = document.createElement('canvas'); cb.width = w; cb.height = h;
    const xa = ca.getContext('2d'), xb = cb.getContext('2d');
    xa.drawImage(ia, 0, 0); xb.drawImage(ib, 0, 0);
    const da = xa.getImageData(0, 0, w, h).data;
    const db = xb.getImageData(0, 0, w, h).data;
    let diff = 0;
    for (let i = 0; i < da.length; i += 4) {
      if (Math.abs(da[i] - db[i]) > 8 || Math.abs(da[i + 1] - db[i + 1]) > 8 || Math.abs(da[i + 2] - db[i + 2]) > 8) diff++;
    }
    return { diff, total: w * h };
  }, { aB64: before.toString('base64'), bB64: after.toString('base64') });
  check('placed chest changes the rendered frame (visible in world)', px.diff > 3000, px);

  // ---- 2. inventory icon: atlas cell contains opaque pixels -----------------
  const icon = await ev(() => {
    const m = window.__mc;
    const icons = m.icons;
    const chestId = m.mc.items.findIndex((it) => it.name === 'chest');
    const cell = icons.cellOf[chestId];
    if (cell === undefined || cell < 0) return { cell: -1 };
    const cols = icons.atlasCols;
    const size = icons.cellSize;
    const x = (cell % cols) * size;
    const y = Math.floor(cell / cols) * size;
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const ctx = c.getContext('2d');
    ctx.drawImage(icons.canvas, x, y, size, size, 0, 0, size, size);
    const d = ctx.getImageData(0, 0, size, size).data;
    let opaque = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 16) opaque++;
    return { cell, opaquePx: opaque, totalPx: size * size };
  });
  check('chest icon cell has opaque pixels (3D model baked)', icon.opaquePx > 100, icon);

  // ---- 3. chest GUI opens and renders ---------------------------------------
  // aim the crosshair at the chest centre: dx 0, dy -1.16, dz -3.5 -> ~18 deg down
  const target = await ev(() => {
    const m = window.__mc;
    const s = window.__spot;
    const p = m.player;
    p.pos.x = s.bx + 0.5; p.pos.y = s.by + 1.6; p.pos.z = s.bz + 2.5;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.yaw = 180; p.pitch = 18;
    const hit = m.raycast(6);
    return hit ? m.mc.blockOf(m.level.getBlockState(hit.x, hit.y, hit.z)).name : null;
  });
  check('right click targets the chest', target === 'chest', String(target));
  await ev(() => window.__mc.useItem());
  await sleep(800);
  const screen = await ev(() => window.__mc.screens.current?.constructor?.name ?? 'null');
  check('ChestScreen opened', screen === 'ChestScreen', String(screen));
  savePng(await page.screenshot(), 'shots/g1/test-chest-gui.png');
  const menu = await ev(() => {
    const m = window.__mc;
    const menu = m.survival.activeMenu;
    return { slots: menu?.slots?.length ?? 0 };
  });
  check('chest menu has 27 chest slots + 36 player slots', menu.slots === 63, menu);

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nTotal: ${results.length - failed.length}/${results.length} PASS`);
  process.exit(failed.length ? 1 : 0);
} catch (e) {
  console.log('ERROR', String(e).slice(0, 600));
  try { await browser.close(); } catch { /* already closed */ }
  process.exit(2);
}
