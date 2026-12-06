// Browser regression test for the player projectile long tail (GAP-AUDIT A9):
//
//   * snowball: instant throw at 1.5 power, no item cooldown, consumed in survival;
//   * snowball hit deals 0 damage but knocks the mob back (vanilla hurt(0) knockback);
//   * experience bottle: lobbed with the 20° upward bias at 0.7 power, consumed;
//   * bottle break spawns one XP orb worth 3..11 that follows the player
//     (vanilla MAX_FOLLOW_DIST = 8) and gets picked up.
//
//   node scripts/test-projectiles.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { prepareStage, waitTicks, clearEntities } from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 1100, height: 700 } })).newPage();
page.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 400)));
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
  await sleep(1500);

  const stage = await prepareStage(page, { radius: 12, floor: 'stone', time: 6000 });
  const S = { px: stage.x + 0.5, py: stage.floorY, pz: stage.z + 0.5 };
  check('stage is built above the world', Number.isFinite(stage.floorY) && stage.floorY > 100, stage);

  // Equip the item, pose the player, and (optionally) use it in the same tick.
  const equip = (o) => ev((s) => {
    const m = window.__mc;
    const p = m.player;
    m.survival.gamemode = s.gamemode ?? 'survival';
    m.options.gamemode = s.gamemode ?? 'survival';
    p.pos.x = s.px; p.pos.y = s.py; p.pos.z = s.pz;
    p.prevPos.x = s.px; p.prevPos.y = s.py; p.prevPos.z = s.pz;
    p.yaw = 0;
    p.pitch = s.pitch ?? -6;
    p.vel = new p.pos.constructor(0, 0, 0);
    p.flying = false;
    m.survival.inventory.setSelectedSlot(0);
    const ItemStackCtor = m.survival.inventory.getItem(0).constructor;
    const def = s.item ? m.survival.registry.byName(s.item) : null;
    if (!def) throw new Error('item not in registry: ' + s.item);
    m.survival.inventory.setItem(0, new ItemStackCtor(def, s.count, {}));
    m.useCooldown = 0;
    if (s.use) {
      m.useItem();
      return {
        count: m.survival.inventory.getItem(0).count,
        uc: m.useCooldown,
        types: m.entityManager.getEntities().map((e) => e.type.name),
      };
    }
    return m.survival.inventory.getItem(0).count;
  }, { px: S.px, py: S.py, pz: S.pz, pitch: -6, ...o });

  // ---- snowball: flight, consumption, no cooldown --------------------------
  const t1 = await equip({ item: 'snowball', count: 16, use: true });
  check('snowball consumed one in survival', t1.count === 15, t1.count);
  check('snowball sets the useCooldown gate (no item cooldown)', t1.uc === 10, t1.uc);
  const itemCd = await ev(() => {
    const m = window.__mc;
    return m.survival.cooldowns.isOnCooldown(m.survival.inventory.getItem(0));
  });
  check('no Player.getCooldowns item cooldown for snowball', itemCd === false, itemCd);
  await waitTicks(page, 2); // spawnEntity inserts on the next tick
  const inFlight = await ev(() => window.__mc.entityManager.getEntities().map((e) => e.type.name));
  check('snowball entity is in flight', inFlight.includes('snowball'), inFlight);

  // ---- snowball hit: 0 damage + knockback ----------------------------------
  // A companion cow off the throw path walks under the same conditions as the hit
  // cow: its net displacement over the same window is the walk baseline the
  // knockback must clearly exceed (a lone assertion can be satisfied by walking).
  await clearEntities(page);
  const cows = await equip({ item: 'snowball', count: 16, use: false }).then(async () => {
    return ev((s) => {
      const m = window.__mc;
      const e = m.entityManager.spawn('cow', s.px, s.py, s.pz + 2);
      if (!e) throw new Error('failed to spawn cow');
      const e2 = m.entityManager.spawn('cow', s.px + 6, s.py, s.pz + 3);
      if (!e2) throw new Error('failed to spawn companion cow');
      for (const c of [e, e2]) {
        for (let i = 0; i < c.equipment.length; i++) c.equipment[i] = null;
        c.activeEffects.clear();
        c.hurtTime = 0;
      }
      m.useItem();
      return {
        id: e.id, health: e.health, dist: Math.hypot(e.x - s.px, e.z - s.pz),
        id2: e2.id, dist2: Math.hypot(e2.x - s.px, e2.z - s.pz),
      };
    }, { px: S.px, py: S.py, pz: S.pz });
  });
  await waitTicks(page, 30);
  const after = await ev((ids) => {
    const m = window.__mc;
    const read = (id) => {
      const e = m.entityManager.getEntities().find((t) => t.id === id);
      if (!e) return null;
      const p = m.player.pos;
      return { health: e.health, dead: e.isDead(), dx: Math.hypot(e.x - p.x, e.z - p.z) };
    };
    return { hit: read(ids.id), companion: read(ids.id2) };
  }, { id: cows.id, id2: cows.id2 });
  check('cow still alive with full health (0 damage)', after.hit && !after.hit.dead && after.hit.health === cows.health, { before: cows.health, after: after.hit });
  // compare net radial displacement gains (walk noise cancels between the two cows)
  const hitGain = after.hit ? after.hit.dx - cows.dist : 0;
  const companionGain = after.companion ? after.companion.dx - cows.dist2 : 0;
  check('knockback exceeds the companion walk baseline', after.hit && after.companion
    && hitGain > 0.4 && hitGain - companionGain > 0.3,
    { distStart: cows.dist, dxEnd: after.hit && after.hit.dx, hitGain,
      companion: after.companion && after.companion.dx, companionGain });
  const ballGone = await ev(() => !window.__mc.entityManager.getEntities().some((e) => e.type.name === 'snowball'));
  check('snowball discarded after impact', ballGone === true, ballGone);

  // ---- experience bottle: lob, orb value range, follow + pickup -------------
  await clearEntities(page);
  const t3 = await equip({ item: 'experience_bottle', count: 8, pitch: 10, use: true });
  check('experience bottle consumed one in survival', t3.count === 7, t3.count);
  // Poll until the orb appears (a fixed 12-tick wait races the bottle's arc); the
  // orb is caught within a few ticks of the break, before the pickup takes it.
  let orbs = [];
  for (let i = 0; i < 40 && orbs.length === 0; i++) {
    await waitTicks(page, 3);
    orbs = await ev(() => window.__mc.entityManager.getEntities()
      .filter((e) => e.type.name === 'experience_orb').map((e) => e.value));
  }
  const orbTotal = orbs.reduce((a, b) => a + b, 0);
  check('bottle break spawned an XP orb worth 3..13', orbTotal >= 3 && orbTotal <= 13, { orbs, orbTotal });
  await waitTicks(page, 150);
  const remaining = await ev(() => window.__mc.entityManager.getEntities()
    .filter((e) => e.type.name === 'experience_orb').length);
  check('orb followed the player (8-block radius) and was picked up', remaining === 0, remaining);

  // ---- creative mode: throws do not consume ---------------------------------
  const creative = await equip({ item: 'snowball', count: 3, gamemode: 'creative', use: true });
  check('creative throw keeps the stack', creative.count === 3, creative.count);

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nTotal: ${results.length - failed.length}/${results.length} PASS`);
  process.exit(failed.length ? 1 : 0);
} catch (e) {
  console.log('ERROR', String(e).slice(0, 600));
  try { await browser.close(); } catch { /* already closed */ }
  process.exit(2);
}
