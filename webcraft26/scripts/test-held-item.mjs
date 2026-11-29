// Browser probe for the mob held-item pass (ItemInHandLayer):
//
//   * a skeleton with a bow submits exactly one held item per frame
//     (`HeldItemRenderer.lastHeldCount`), drawn from the real item model;
//   * clearing the main hand removes it (no stale hand model, no second copy);
//   * restoring the bow brings it back.
//
//   node scripts/test-held-item.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { prepareStage, capture, diffPng, waitTicks } from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 400)));
const ev = (fn, arg) => page.evaluate(fn, arg);
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
};

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  const stage = await prepareStage(page, {
    radius: 8, floor: 'smooth_stone', time: 6000,
    camera: { yaw: 180, pitch: 4, fov: 55 },
  });
  const { x: bx, z: bz, floorY } = stage;
  // Camera three blocks in front of the skeleton (prepareStage keeps the yaw).
  await ev(([x, y, z]) => {
    const m = window.__mc;
    const p = m.player;
    p.pos.x = x; p.pos.y = y; p.pos.z = z;
    p.prevPos.x = x; p.prevPos.y = y; p.prevPos.z = z;
    p.vel = new p.pos.constructor(0, 0, 0);
  }, [bx + 0.5, floorY + 1.35, bz + 3.0]);

  const spawned = await ev(([x, y, z]) => {
    const m = window.__mc;
    const e = m.entityManager.spawn('skeleton', x + 0.5, y + 1, z + 0.5);
    e.x = x + 0.5; e.y = y + 1; e.z = z + 0.5;
    e.xo = e.x; e.yo = e.y; e.zo = e.z;
    e.goalSelector?.removeAllGoals(() => true);
    e.targetSelector?.removeAllGoals(() => true);
    e.setAggressive?.(true);
    e.yaw = 0; e.yRotO = 0; e.yBodyRot = 0; e.yBodyRotO = 0; e.yHeadRot = 0; e.yHeadRotO = 0;
    e.pitch = 0; e.xRotO = 0;
    return { id: e.id, main: e.getMainHandItem?.() };
  }, [bx, floorY, bz]);
  check('the skeleton spawned with a bow in the main hand',
    spawned.main?.id === 'minecraft:bow', spawned);
  await waitTicks(page, 8);
  const before = await capture(page, { x: 300, y: 100, width: 400, height: 420 });
  const withBow = await ev(() => window.__mc.heldItemRenderer?.lastHeldCount ?? -1);
  check('the held-item pass submits exactly one item for the bow', withBow === 1, { withBow });

  // Clear the main hand: the item model must disappear (and nothing else takes its place).
  await ev((id) => {
    const m = window.__mc;
    const e = m.entityManager.getEntities().find((x) => x.id === id);
    if (e) e.equipment[0] = null; // EquipmentSlot.MAINHAND.index = 0
  }, spawned.id);
  await waitTicks(page, 6);
  const after = await capture(page, { x: 300, y: 100, width: 400, height: 420 });
  const withoutBow = await ev(() => window.__mc.heldItemRenderer?.lastHeldCount ?? -1);
  const diff = diffPng(before, after);
  check('clearing the main hand stops the held-item draw', withoutBow === 0, { withoutBow });
  check('removing the bow changes the rendered pixels', diff.changed > 300, {
    changed: diff.changed, bbox: diff.bbox,
  });

  // Restore the bow.
  await ev((id) => {
    const m = window.__mc;
    const e = m.entityManager.getEntities().find((x) => x.id === id);
    if (e) e.equipment[0] = { id: 'minecraft:bow', count: 1 };
  }, spawned.id);
  await waitTicks(page, 6);
  const restored = await ev(() => window.__mc.heldItemRenderer?.lastHeldCount ?? -1);
  check('restoring the bow draws the item model again', restored === 1, { restored });

  check('no page errors', errors.length === 0, errors.slice(0, 3));
} finally {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  await browser.close();
  if (failed > 0) process.exitCode = 1;
}
