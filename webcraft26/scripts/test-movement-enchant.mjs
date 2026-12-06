// Browser acceptance test for the movement / air-supply enchantments (GAP-AUDIT B11b):
//
//   * Respiration III (oxygen_bonus = 3, head slot): air is consumed only when
//     random.nextDouble() < 1/(bonus+1)  (LivingEntity.decreaseAirSupply);
//   * Depth Strider III: vanilla travelInWater model - thrust 0.02 interpolated
//     toward getSpeed()=0.1 by waterWalker (x0.5 off ground), slowDown 0.8 toward
//     0.54600006 (equilibrium 0.08 without the enchantment);
//   * Soul sand baseline: block speed factor 0.4 compounds with ground friction
//     (equilibrium = 0.2794 * accel, ~23% of walk);
//   * Soul Speed III: movement_speed +0.0405+0.0105*(L-1) AND movement_efficiency +1
//     cancels the 0.4 factor -> full walk-equilibrium speed x 1.615 on soul sand;
//   * Swift Sneak III: sneaking_speed 0.3 + 0.15*3 -> sneak equilibrium 0.75 * walk;
//   * Infinity (ammo_use set 0): plain arrows free, tipped arrows still consumed.
//
// Arena notes: the level streams chunks around the camera, and setBlockState
// silently no-ops in non-materialized sections - so every measurement is two-phase:
// phase A anchors the player (and camera) on the local surface, phase B (after the
// game loop has ticked there) builds a flat arena at/below the lowest local terrain
// top, verifies it block-by-block along the walk path (loud failure), and only then
// runs the manual Player.tick loop.
//
//   node scripts/test-movement-enchant.mjs [--url http://127.0.0.1:5174]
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
const near = (a, b, eps = 0.01) => Math.abs(a - b) <= eps;

const SKIP_SRC = `new Set(['air', 'water', 'lava', 'short_grass', 'tall_grass', 'fern', 'large_fern',
  'snow', 'snow_layer', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant', 'vine', 'torch',
  'rail', 'redstone_wire', 'sweet_berry_bush', 'dead_bush', 'dandelion', 'poppy', 'pink_petals',
  'moss_carpet', 'glows_lichen', 'sea_pickle', 'pointed_dripstone', 'lily_pad'])`;

// Build a flat arena / pool around the player's current column and measure the
// average horizontal speed over ticks 15..30 of a manually-driven Player.tick loop
// (one synchronous evaluate so the game's own rAF loop cannot interleave).
const measureArena = async (o) => {
  // phase A: anchor the player on the local surface so the camera settles there
  const site = await page.evaluate((skipSrc) => {
    const m = window.__mc;
    const p = m.player;
    const mc = m.survival.mc;
    const SKIP = eval(skipSrc);
    const px = Math.floor(p.pos.x);
    const pz = Math.floor(p.pos.z);
    const baseY = Math.floor(p.pos.y);
    let ys = null;
    for (let y = baseY + 25; y >= baseY - 40; y--) {
      const st = m.level.getBlockState(px, y, pz);
      if (st) {
        const n = mc.blockOf(st).name;
        if (!SKIP.has(n) && !n.endsWith('_leaves')) { ys = y; break; }
      }
    }
    if (ys === null) throw new Error('no terrain under the player');
    m.options.gamemode = 'creative'; // no damage while the camera settles
    p.pos.x = px + 0.5; p.pos.y = ys + 1; p.pos.z = pz + 0.5;
    p.vel.x = 0; p.vel.y = 0; p.vel.z = 0;
    p.flying = false; p.sprinting = false;
    return { px, pz, ys };
  }, SKIP_SRC);
  await page.waitForTimeout(500);
  // phase B: build + verify + measure with the camera settled at the arena level
  return page.evaluate((o) => {
    const m = window.__mc;
    const p = m.player;
    const mc = m.survival.mc;
    const { px, pz } = o.site;
    const nameAt = (x, y, z) => {
      const st = m.level.getBlockState(x, y, z);
      return st ? mc.blockOf(st).name : 'air';
    };
    const SKIP = eval(o.skipSrc);
    const baseY = Math.floor(p.pos.y);
    // footprint covers the walk (direction follows the camera yaw)
    const X0 = -6, X1 = 6, Z0 = -3, Z1 = 12;
    let gy = 999;
    for (let x = X0; x <= X1; x++) {
      for (let z = Z0; z <= Z1; z++) {
        for (let y = baseY + 25; y >= baseY - 40; y--) {
          const n = nameAt(px + x, y, pz + z);
          if (!SKIP.has(n) && !n.endsWith('_leaves')) { gy = Math.min(gy, y); break; }
        }
      }
    }
    if (gy === 999) throw new Error('no terrain found around the arena');
    // floor at/below every column's own terrain top; pool digs 3 below it
    for (let x = X0; x <= X1; x++) {
      for (let z = Z0; z <= Z1; z++) {
        const wx = px + x;
        const wz = pz + z;
        if (o.kind === 'water') {
          m.level.setBlockState(wx, gy - 3, wz, mc.stateOf('stone'));
          m.level.setBlockState(wx, gy - 2, wz, mc.stateOf('water'));
          m.level.setBlockState(wx, gy - 1, wz, mc.stateOf('water'));
          m.level.setBlockState(wx, gy, wz, mc.stateOf('water'));
        } else {
          m.level.setBlockState(wx, gy, wz, mc.stateOf(o.kind));
        }
        for (let y = gy + 1; y <= gy + 6; y++) m.level.setBlockState(wx, y, wz, 0);
      }
    }
    // loud verification along the walk direction (camera yaw)
    const rad = p.yaw * Math.PI / 180;
    const dx = Math.sin(rad);
    const dz = Math.cos(rad);
    for (const d of [0, 4, 8, 12]) {
      const cx = px + Math.round(dx * d);
      const cz = pz + Math.round(dz * d);
      const wants = o.kind === 'water'
        ? [['stone', gy - 3], ['water', gy]]
        : [[o.kind, gy]];
      for (const [want, y] of wants) {
        const got = nameAt(cx, y, cz);
        if (got !== want) throw new Error(`arena build failed at (${cx},${y},${cz}): want ${want}, got ${got}`);
      }
    }
    const C = m.survival.inventory.getItem(36).constructor;
    const bootsDef = m.survival.registry.byName('diamond_boots');
    m.survival.inventory.setItem(36, new C(bootsDef, 1,
      o.boots ? { enchantments: { ...o.boots } } : {}));
    if (o.legs) {
      const legsDef = m.survival.registry.byName('diamond_leggings');
      m.survival.inventory.setItem(37, new C(legsDef, 1, { enchantments: { ...o.legs } }));
    }
    // the enchantment fields are normally wired by Game before player.tick; the
    // manual loop below bypasses that, so set them exactly as Game.ts does
    p.depthStrider = o.boots?.depth_strider ?? 0;
    p.soulSpeedLevel = o.boots?.soul_speed ?? 0;
    p.swiftSneak = o.legs?.swift_sneak ?? 0;
    p.pos.x = px + 0.5;
    p.pos.y = gy + (o.kind === 'water' ? -2 : 1);
    p.pos.z = pz + 0.5;
    p.vel.x = 0; p.vel.y = 0; p.vel.z = 0;
    p.flying = false; p.sprinting = false;
    const input = { forward: 1, strafe: 0, jump: false, sneak: !!o.sneak, sprint: !!o.sprint, jumpPressed: false };
    const speeds = [];
    for (let t = 0; t < 31; t++) {
      p.tick(m.level, input);
      speeds.push(Math.hypot(p.vel.x, p.vel.z));
    }
    const slice = speeds.slice(15, 31);
    return { avg: slice.reduce((a, b) => a + b, 0) / slice.length, gy, px, pz };
  }, { ...o, site, skipSrc: SKIP_SRC });
};

// Respiration: drive SurvivalState.tick directly with underwater=true and a stubbed
// nextDouble (restored afterwards).
const respiration = (o) => page.evaluate((o) => {
  const m = window.__mc;
  const s = m.survival;
  s.gamemode = 'survival';
  const C = s.inventory.getItem(39).constructor;
  if (o.level) {
    const def = s.registry.byName('diamond_helmet');
    s.inventory.setItem(39, new C(def, 1, { enchantments: { respiration: o.level } }));
  } else {
    s.inventory.setItem(39, C.EMPTY);
  }
  s.air = 300;
  const orig = s.random.nextDouble.bind(s.random);
  s.random.nextDouble = () => o.rand;
  for (let i = 0; i < 10; i++) s.tick({ underwater: true, jumped: false, sprint: false, swam: false });
  s.random.nextDouble = orig;
  return s.air;
}, o);

// Infinity: charge the held bow and call the release path directly.
const shoot = (o) => page.evaluate((o) => {
  const m = window.__mc;
  const s = m.survival;
  s.gamemode = 'survival';
  m.options.gamemode = 'survival';
  const C = s.inventory.getItem(0).constructor;
  const bowDef = s.registry.byName('bow');
  s.inventory.setItem(0, new C(bowDef, 1, o.infinity ? { enchantments: { infinity: 1 } } : {}));
  const def = s.registry.byName(o.tipped ? 'tipped_arrow' : 'arrow');
  s.inventory.setItem(1, new C(def, 64, o.tipped ? { potion: 'swiftness' } : {}));
  const before = s.inventory.getItem(1).count;
  m.bowCharging = true;
  m.bowCharge = 20;
  m.mouseLocked = true;
  m.releaseBow();
  m.bowCharging = false;
  return { before, after: s.inventory.getItem(1).count };
}, o);

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  await page.waitForTimeout(1500);

  // ---- regressions: normal ground must be untouched by the new speed factor ----
  const walk = (await measureArena({ kind: 'stone' })).avg;
  check('walk equilibrium on stone stays 0.2159', near(walk, 0.2159), walk);
  const sneak0 = (await measureArena({ kind: 'stone', sneak: true })).avg;
  check('sneak without swift_sneak stays 0.3 * walk (0.0648)', near(sneak0, 0.06477, 0.006), sneak0);

  // ---- Swift Sneak III: sneaking_speed 0.3 + 0.45 -> 0.75 * walk ---------------
  const sneak3 = (await measureArena({ kind: 'stone', sneak: true, legs: { swift_sneak: 3 } })).avg;
  check('Swift Sneak III sneaks at 0.75 * walk (0.1619)', near(sneak3, 0.16193), sneak3);

  // ---- soul sand baseline: block speed factor 0.4 ------------------------------
  const soulBase = (await measureArena({ kind: 'soul_sand' })).avg;
  check('soul sand baseline slows to 0.2794 * accel (0.0501)', near(soulBase, 0.05014, 0.006), soulBase);

  // ---- Soul Speed III: efficiency cancels the factor + movement_speed bonus ----
  const soul3 = (await measureArena({ kind: 'soul_sand', boots: { soul_speed: 3 } })).avg;
  check('Soul Speed III on soul sand runs at walk * 1.615 (0.3487)', near(soul3, 0.34868), soul3);

  // the boost must NOT persist after landing on normal ground
  const stone3 = (await measureArena({ kind: 'stone', boots: { soul_speed: 3 } })).avg;
  check('Soul Speed III is inactive on stone (0.2159)', near(stone3, 0.2159), stone3);

  // ---- water travel (the test player stands on the pool floor: waterWalker x1) --
  const water0 = (await measureArena({ kind: 'water' })).avg;
  check('swim equilibrium without Depth Strider is 0.08', near(water0, 0.08), water0);
  const waterDs3 = (await measureArena({ kind: 'water', boots: { depth_strider: 3 } })).avg;
  check('Depth Strider III on the floor reaches 0.1203', near(waterDs3, 0.12026), waterDs3);

  // ---- Respiration -------------------------------------------------------------
  const airKeep = await respiration({ level: 3, rand: 0.9 });
  check('Respiration III keeps air when nextDouble >= 1/4', airKeep === 300, airKeep);
  const airUse = await respiration({ level: 3, rand: 0.0 });
  check('Respiration III consumes air when nextDouble < 1/4', airUse === 290, airUse);
  const airNoEnch = await respiration({ level: 0, rand: 0.9 });
  check('without respiration the air always decreases', airNoEnch === 290, airNoEnch);

  // ---- Infinity ----------------------------------------------------------------
  const plain = await shoot({ infinity: false });
  check('bow without infinity consumes an arrow', plain.before === 64 && plain.after === 63, plain);
  const inf = await shoot({ infinity: true });
  check('Infinity leaves plain arrows unconsumed', inf.before === 64 && inf.after === 64, inf);
  const tip = await shoot({ infinity: true, tipped: true });
  check('Infinity still consumes tipped arrows', tip.before === 64 && tip.after === 63, tip);

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nTotal: ${results.length - failed.length}/${results.length} PASS`);
  process.exit(failed.length ? 1 : 0);
} catch (e) {
  console.log('ERROR', String(e).slice(0, 600));
  try { await browser.close(); } catch { /* already closed */ }
  process.exit(2);
}
