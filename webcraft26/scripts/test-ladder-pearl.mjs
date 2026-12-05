// Browser regression test for the traversal batch (GAP-AUDIT B1/B2):
//
//   * ladders/vines are climbable: forward or jump raises the player, back descends,
//     sneak holds position and idle stays put (LivingEntity.onClimbable);
//   * throwing an ender pearl teleports the owner to the impact point, applies 5
//     ender-pearl damage, consumes the item and starts the 20 tick item cooldown.
//
//   node scripts/test-ladder-pearl.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { prepareStage, waitTicks } from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
page.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 300)));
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
  await sleep(1200);
  const stage = await prepareStage(page, { radius: 10, floor: 'stone', time: 6000 });

  // ---- B2: ladder shaft ---------------------------------------------------
  const shaft = await ev((st) => {
    const m = window.__mc;
    m.entityManager.spawnInterval = 1e9;
    m.options.gamemode = 'survival';
    m.survival.gamemode = 'survival';
    m.player.flying = false;
    m.keys.clear();
    const x0 = st.x + 3, z0 = st.z + 3, y0 = st.floorY;
    // 1x1 shaft of stone with a ladder on the near wall; the ladder block shares the
    // player's column so onClimbable() sees it at the feet/body samples.
    for (let dy = 0; dy <= 5; dy++) {
      m.level.setBlockState(x0, y0 + dy, z0, m.mc.stateOf('ladder'));
      m.level.setBlockState(x0 - 1, y0 + dy, z0, m.mc.stateOf('stone'));
      m.level.setBlockState(x0 + 1, y0 + dy, z0, m.mc.stateOf('stone'));
      m.level.setBlockState(x0, y0 + dy, z0 - 1, m.mc.stateOf('stone'));
      m.level.setBlockState(x0, y0 + dy, z0 + 1, m.mc.stateOf('stone'));
    }
    const p = m.player;
    p.pos.x = x0 + 0.5; p.pos.y = y0; p.pos.z = z0 + 0.5;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.vel.x = 0; p.vel.y = 0; p.vel.z = 0;
    p.fallDistance = 0;
    p.yaw = 0; p.pitch = 0;
    return { x0, z0, y0 };
  }, stage);
  await waitTicks(page, 2);

  const climbStart = await ev(() => ({ y: window.__mc.player.pos.y, climbing: window.__mc.player.climbing }));
  await ev(() => { window.__mc.keys.add('KeyW'); });
  await waitTicks(page, 10);
  const climbUp = await ev(() => {
    const m = window.__mc;
    m.keys.delete('KeyW');
    return { y: m.player.pos.y, climbing: m.player.climbing };
  });
  check('the player detects the ladder as climbable', climbStart.climbing, climbStart);
  check('holding forward climbs ~0.2 blocks/tick', climbUp.y - climbStart.y > 1.5 && climbUp.y - climbStart.y < 2.7,
    { dy: climbUp.y - climbStart.y });

  await ev(() => { window.__mc.keys.add('ShiftLeft'); });
  await waitTicks(page, 6);
  const holdStart = await ev(() => {
    const m = window.__mc;
    m.keys.delete('ShiftLeft');
    return m.player.pos.y;
  });
  await waitTicks(page, 6);
  const holdEnd = await ev(() => window.__mc.player.pos.y);
  check('sneak holds position on the ladder', Math.abs(holdEnd - holdStart) < 0.02,
    { dy: holdEnd - holdStart });

  await ev(() => { window.__mc.keys.add('KeyS'); });
  await waitTicks(page, 5);
  const climbDown = await ev(() => {
    const m = window.__mc;
    m.keys.delete('KeyS');
    return m.player.pos.y;
  });
  check('holding back descends the ladder', holdEnd - climbDown > 0.5 && holdEnd - climbDown < 1.0,
    { dy: holdEnd - climbDown });

  await ev(() => {
    const m = window.__mc;
    m.keys.clear();
    m.player.pos.y = m.player.pos.y + 0.0;
  });
  await waitTicks(page, 5);
  const idle = await ev(() => window.__mc.player.pos.y);
  check('an idle player does not slide down the ladder', Math.abs(idle - climbDown) < 0.05,
    { dy: idle - climbDown });

  // ---- B1: ender pearl ----------------------------------------------------
  await ev((st) => {
    const m = window.__mc;
    m.keys.clear();
    m.survival.cooldowns.removeCooldown('minecraft:ender_pearl');
    const mod = { ItemStack: m.survival.inventory.getItem(0).constructor };
    const inv = m.survival.inventory;
    inv.setSelectedSlot(0);
    inv.setItem(0, new mod.ItemStack(m.survival.registry.byName('ender_pearl'), 16, {}));
    const p = m.player;
    p.pos.x = st.x + 0.5; p.pos.y = st.floorY; p.pos.z = st.z + 0.5;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.vel.x = 0; p.vel.y = 0; p.vel.z = 0;
    p.fallDistance = 0;
    p.yaw = 0; p.pitch = 50; // look down so the pearl lands inside the loaded stage
    p.onGround = true;
  }, stage);
  await waitTicks(page, 2);
  await ev(() => {
    const m = window.__mc;
    m.survival.hp = 20;
    m.survival.invulnerableTicks = 0;
    m.survival.hurtTicks = 0;
    m.player.fallDistance = 0;
  });
  const pearlStart = await ev(() => ({
    x: window.__mc.player.pos.x,
    z: window.__mc.player.pos.z,
    count: window.__mc.survival.inventory.getItem(0).count,
  }));
  await ev(() => { window.__mc.useItem(); });

  // The pearl lands within a couple of ticks; check while the 20 tick cooldown is live.
  await waitTicks(page, 4);
  const pearlEnd = await ev(() => {
    const m = window.__mc;
    const held = m.survival.inventory.getItem(0);
    return {
      x: m.player.pos.x, y: m.player.pos.y, z: m.player.pos.z,
      hp: m.survival.hp,
      count: held.count,
      cooldown: m.survival.cooldowns.isOnCooldown(held),
      pearls: m.entityManager.getEntities().filter((e) => e.getTypeName() === 'ender_pearl').length,
    };
  });
  const moved = Math.hypot(pearlEnd.x - pearlStart.x, pearlEnd.z - pearlStart.z);
  check('the pearl teleports the player to the impact point', moved > 0.5 && moved < 12, { moved });
  check('the pearl damage (5) is applied', pearlEnd.hp === 15, { hp: pearlEnd.hp });
  check('the thrown pearl is consumed', pearlEnd.count === pearlStart.count - 1,
    { before: pearlStart.count, after: pearlEnd.count });
  check('the pearl impact removes the projectile', pearlEnd.pearls === 0, { pearls: pearlEnd.pearls });
  check('the ender pearl starts its 20 tick cooldown', pearlEnd.cooldown, { cooldown: pearlEnd.cooldown });

  const blocked = await ev(() => {
    const m = window.__mc;
    const before = m.survival.inventory.getItem(0).count;
    m.useItem();
    return {
      pearls: m.entityManager.getEntities().filter((e) => e.getTypeName() === 'ender_pearl').length,
      count: m.survival.inventory.getItem(0).count,
      unchanged: m.survival.inventory.getItem(0).count === before,
    };
  });
  check('a pearl on cooldown does not throw again', blocked.pearls === 0 && blocked.unchanged, blocked);

  await waitTicks(page, 22);
  const expired = await ev(() => {
    const m = window.__mc;
    return !m.survival.cooldowns.isOnCooldown(m.survival.inventory.getItem(0));
  });
  check('the ender pearl cooldown expires after 20 ticks', expired, { expired });
} catch (err) {
  console.log('ERROR', err);
  results.push({ name: 'probe', ok: false });
} finally {
  console.log('');
  console.log(`Total: ${results.filter((x) => x.ok).length}/${results.length} PASS`);
  await browser.close();
  process.exit(results.every((x) => x.ok) ? 0 : 1);
}
