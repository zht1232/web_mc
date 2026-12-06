// Browser acceptance test for the FireSystem wiring (GAP-AUDIT B6):
//
//   * FlintAndSteelItem.useOn -> Game.igniteBlock: BaseFireBlock.canBePlacedAt gate,
//     BaseFireBlock.getState placement, FireBlock.onPlace scheduleTick;
//   * FireSystem.tick() runs from the game loop (Game.tick -> fire.tick()): with a
//     forced-spread random stub the fire spreads into the empty cells beside a planks
//     platform and burns out the planks (real 20 Hz rounds, 30 + nextInt(10) apart);
//   * Level.precipitationAt rain gate: with raining + nextFloat 0 the fire extinguishes;
//   * igniting mid air with no support and no flammable neighbour places nothing.
//
//   node scripts/test-fire-browser.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 1100, height: 700 } })).newPage();
page.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 400)));
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
};

// Helpers run in the page: terrain probe, floating planks platform, fire count.
const probe = (o) => page.evaluate((o) => {
  const m = window.__mc;
  const px = Math.floor(m.player.pos.x) + (o.dx ?? 0);
  const pz = Math.floor(m.player.pos.z) + (o.dz ?? 0);
  const baseY = Math.floor(m.player.pos.y);
  let gy = null;
  for (let y = baseY + 25; y >= baseY - 40; y--) {
    if (m.level.getBlockState(px, y, pz)) { gy = y; break; }
  }
  if (gy === null) throw new Error('no terrain under the player');
  m.options.gamemode = 'creative';
  m.survival.gamemode = 'creative';
  const py = gy + 8; // platform floats above the terrain so spread cells stay air
  const planks = m.mc.stateOf('oak_planks');
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      m.level.setBlockState(px + dx, py, pz + dz, planks);
      m.level.setBlockState(px + dx, py + 1, pz + dz, 0);
      m.level.setBlockState(px + dx, py + 2, pz + dz, 0);
    }
  }
  return { px, pz, py };
}, o);

const ignite = (o) => page.evaluate((o) => {
  const m = window.__mc;
  m.igniteBlock({ x: o.x, y: o.y, z: o.z, face: 1 });
  const state = m.level.getBlockState(o.x, o.y + 1, o.z);
  return {
    placed: state !== 0 ? m.mc.blockOf(state).name : 'air',
    scheduled: m.fire.scheduled.size,
  };
}, o);

const countFire = (o) => page.evaluate((o) => {
  const m = window.__mc;
  let fires = 0;
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      for (let dy = -2; dy <= 2; dy++) {
        const st = m.level.getBlockState(o.px + dx, o.py + dy, o.pz + dz);
        if (st && m.mc.blockOf(st).name === 'fire') fires++;
      }
    }
  }
  return fires;
}, o);

// FireSystem random stubs, installed inside the page (functions do not survive
// the playwright evaluate boundary): "large" rolls clamp to the bound (n - 1) so a
// scheduled delay 30 + nextInt(10) stays sane while every odds roll still fails.
const setRandom = (mode) => page.evaluate((mode) => {
  window.__mc.fire.hooks.random = {
    noSpread: { nextInt: (n) => Math.min(999999, n - 1), nextFloat: () => 1 },
    forceSpread: { nextInt: () => 0, nextFloat: () => 1 },
    rainExtinguish: { nextInt: (n) => Math.min(999999, n - 1), nextFloat: () => 0 },
  }[mode];
}, mode);

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  await page.waitForTimeout(1200);

  // 1. mid-air ignite with no support and no flammable neighbour places nothing
  const airSpot = await probe({ dx: 4, dz: 0 });
  await setRandom('noSpread');
  const refused = await ignite({ x: airSpot.px, y: airSpot.py + 4, z: airSpot.pz });
  check('1.1 igniting mid air (no support, no flammable neighbour) places nothing',
    refused.placed === 'air', refused);

  // 2. flint & steel on the platform schedules a FireBlock tick (onPlace) and survives
  const plat = await probe({ dx: 0, dz: 0 });
  const lit = await ignite({ x: plat.px, y: plat.py, z: plat.pz });
  check('2.1 igniteBlock places fire on the planks platform',
    lit.placed === 'fire', lit);
  check('2.2 FireBlock.onPlace scheduled a tick (30 + nextInt(10) rounds out)',
    lit.scheduled >= 1, lit);

  // 3. the game loop drives FireSystem.tick: forced spread + burnout grows the fire
  await setRandom('forceSpread');
  await page.waitForTimeout(6500); // >= 3 fire rounds (30-39 ticks apart, 20 Hz)
  const fires = await countFire(plat);
  check('3.1 the live game loop spreads fire beyond the ignition cell (fire count > 3)',
    fires > 3, { fires });
  // cleanup: clear the burnt-out platform area
  await page.evaluate((o) => {
    const m = window.__mc;
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        for (let dy = -2; dy <= 3; dy++) {
          const st = m.level.getBlockState(o.px + dx, o.py + dy, o.pz + dz);
          if (st && (m.mc.blockOf(st).name === 'fire' || m.mc.blockOf(st).name === 'oak_planks')) {
            m.level.setBlockState(o.px + dx, o.py + dy, o.pz + dz, 0);
          }
        }
      }
    }
  }, plat);

  // 4. rain extinguish through the real weather state
  const plat2 = await probe({ dx: -4, dz: 4 });
  await setRandom('noSpread');
  const lit2 = await ignite({ x: plat2.px, y: plat2.py, z: plat2.pz });
  check('4.1 second platform ignites', lit2.placed === 'fire', lit2);
  await page.evaluate(() => {
    window.__mc.level.setWeatherState({ raining: true, thundering: false, rainTime: 6000, thunderTime: 12000 });
  });
  await setRandom('rainExtinguish');
  await page.waitForTimeout(4000); // first fire round arrives within ~2 s
  const afterRain = await page.evaluate((o) => {
    const m = window.__mc;
    const st = m.level.getBlockState(o.px, o.py + 1, o.pz);
    m.level.setWeatherState({ raining: false, thundering: false, rainTime: 12000, thunderTime: 12000 });
    return st !== 0 ? m.mc.blockOf(st).name : 'air';
  }, plat2);
  check('4.2 rain extinguishes the fire (precipitationAt gate)', afterRain === 'air', afterRain);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length > 0) process.exit(1);
