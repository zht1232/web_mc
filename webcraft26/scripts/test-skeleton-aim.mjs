// Browser probe for skeleton ranged attacks:
//
//   * MobSensing.hasLineOfSight: a stone wall between the skeleton and its target
//     stops the bow (no arrow entities), removing it lets the skeleton shoot;
//   * AbstractSkeleton.performRangedAttack: the arrow is lofted (+0.2 * horizontal
//     distance), so vy > 0 on a level 11-block shot.
//
//   node scripts/test-skeleton-aim.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { prepareStage, waitTicks } from './lib/stage.mjs';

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
  const stage = await prepareStage(page, { radius: 12, floor: 'smooth_stone', time: 6000 });
  const { x: bx, z: bz, floorY } = stage;

  const setup = await ev(([x, y, z]) => {
    const m = window.__mc;
    m.survival.gamemode = 'creative';
    m.options.gamemode = 'creative';
    // A 5x3 stone wall at x, between the skeleton (west) and the cow (east).
    for (let dy = 0; dy < 3; dy++) {
      for (let dz = -2; dz <= 2; dz++) m.level.setBlockState(x, y + dy, z + dz, m.mc.stateOf('stone'));
    }
    const sk = m.entityManager.spawn('skeleton', x - 5.5, y + 1, z + 0.5);
    sk.x = x - 5.5; sk.y = y + 1; sk.z = z + 0.5;
    sk.xo = sk.x; sk.yo = sk.y; sk.zo = sk.z;
    sk.yaw = 90; sk.yRotO = 90; sk.yBodyRot = 90; sk.yBodyRotO = 90;
    const cow = m.entityManager.spawn('cow', x + 5.5, y + 1, z + 0.5);
    cow.x = x + 5.5; cow.y = y + 1; cow.z = z + 0.5;
    cow.xo = cow.x; cow.yo = cow.y; cow.zo = cow.z;
    cow.tick = () => {};
    sk.setTarget(cow);
    return { skId: sk.id, cowId: cow.id, at: { x, y, z } };
  }, [bx, floorY, bz]);
  await waitTicks(page, 60);

  const arrowsBehindWall = await ev(() => window.__mc.entityManager.getEntities()
    .filter((e) => e.getTypeName() === 'arrow').length);
  check('a stone wall blocks the skeleton\'s line of sight (no arrows)', arrowsBehindWall === 0,
    { arrowsBehindWall });

  await ev((p) => {
    const m = window.__mc;
    for (let dy = 0; dy < 3; dy++) {
      for (let dz = -2; dz <= 2; dz++) m.level.setBlockState(p.x, p.y + dy, p.z + dz, 0);
    }
  }, setup.at);
  // Poll while the arrows are in flight: an arrow that hits the frozen cow is removed on
  // impact, so a single check 60 ticks later can miss it.
  let shot = [];
  for (let i = 0; i < 30; i++) {
    await waitTicks(page, 2);
    const arrows = await ev(() => {
      const list = window.__mc.entityManager.getEntities().filter((e) => e.getTypeName() === 'arrow');
      return list.map((a) => ({ vy: a.vy, vx: a.vx, vz: a.vz }));
    });
    if (arrows.length > 0) { shot = arrows; break; }
  }
  check('removing the wall lets the skeleton shoot', shot.length > 0, { arrows: shot.length });
  check('the arrow is lofted upward over the horizontal distance',
    shot.length > 0 && shot.some((a) => a.vy > 0.1), shot.slice(0, 3));

  check('no page errors', errors.length === 0, errors.slice(0, 3));
} finally {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  await browser.close();
  if (failed > 0) process.exitCode = 1;
}
