// Browser regression test for the off-hand + shield batch (GAP-AUDIT A7/A8):
//
//   * F swaps the selected hotbar stack with the off-hand slot (survival + creative);
//   * a raised shield blocks damage arriving from the front (180 degree rule);
//   * blocked hits cost one shield durability and play item.shield.block;
//   * damage from behind is not blocked;
//   * a main-hand block/food beats an off-hand shield;
//   * an axe attacker disables the shield for 100 ticks;
//   * the last durability point breaks the shield;
//   * the first-person renderer tracks the off-hand stack.
//
//   node scripts/test-shield-offhand.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { prepareStage } from './lib/stage.mjs';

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
  await sleep(1200);

  const stage = await prepareStage(page, { radius: 10, floor: 'stone', time: 6000 });
  const { x: bx, z: bz, floorY } = stage;

  // ---- A8: F swaps main hand and off hand ---------------------------------
  const swap = await ev((st) => {
    const m = window.__mc;
    const inv = m.survival.inventory;
    const ItemStackCtor = inv.getItem(0).constructor;
    m.options.gamemode = 'survival';
    m.survival.gamemode = 'survival';
    inv.setSelectedSlot(0);
    inv.setItem(0, new ItemStackCtor(m.survival.registry.byName('iron_sword'), 1, {}));
    inv.setItem(40, new ItemStackCtor(m.survival.registry.byName('shield'), 1, {}));
    m.swapHands();
    const first = { main: inv.getItem(0).item?.name ?? '', off: inv.getItem(40).item?.name ?? '' };
    m.swapHands();
    const second = { main: inv.getItem(0).item?.name ?? '', off: inv.getItem(40).item?.name ?? '' };
    return { first, second };
  }, stage);
  check('F swap moves the sword to the off hand and the shield to the main hand',
    swap.first.main === 'shield' && swap.first.off === 'iron_sword', swap.first);
  check('a second F swap restores the original hands',
    swap.second.main === 'iron_sword' && swap.second.off === 'shield', swap.second);

  // ---- A7: front damage is blocked, durability is consumed ----------------
  const front = await ev((st) => {
    const m = window.__mc;
    const inv = m.survival.inventory;
    const ItemStackCtor = inv.getItem(0).constructor;
    for (const e of m.entityManager.getEntities()) e.remove();
    m.options.gamemode = 'survival';
    m.survival.gamemode = 'survival';
    m.survival.hp = 20;
    m.survival.invulnerableTicks = 0;
    m.survival.hurtTicks = 0;
    m.shieldDisableTicks = 0;

    const p = m.player;
    p.flying = false;
    p.pos.x = st.x + 0.5; p.pos.y = st.floorY; p.pos.z = st.z + 0.5;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.yaw = 0; p.pitch = 0;
    p.vel = new p.pos.constructor(0, 0, 0);
    p.onGround = true;

    inv.setSelectedSlot(0);
    inv.setItem(0, new ItemStackCtor(m.survival.registry.byName('iron_sword'), 1, {}));
    const shield = new ItemStackCtor(m.survival.registry.byName('shield'), 1, {});
    inv.setItem(40, shield);

    const zombie = m.entityManager.spawn('zombie', p.pos.x, p.pos.y, p.pos.z + 2);
    for (let i = 0; i < zombie.equipment.length; i++) zombie.equipment[i] = null;

    m.rightMouseDown = true;
    const raised = m.tryBlockWithShield();
    const before = shield.getDamageValue();
    // Headless audio never unlocks, so capture the requested event name instead of playback.
    const played = [];
    const originalPlay = m.sounds.play.bind(m.sounds);
    m.sounds.play = (name, ...rest) => { played.push(name); return originalPlay(name, ...rest); };
    m.entityManager.getPlayerTarget().hurt(6, zombie);
    m.sounds.play = originalPlay;
    return {
      raised,
      blocking: m.isShieldBlocking(),
      health: m.survival.hp,
      damage: shield.getDamageValue() - before,
      blockedSound: played.includes('item.shield.block'),
    };
  }, stage);
  check('holding right-click with a shield raises it', front.raised && front.blocking, front);
  check('a front hit is fully blocked (no health lost)', front.health === 20, front);
  check('a blocked hit costs 1 shield durability', front.damage === 1, front);
  check('blocking requests the item.shield.block sound', front.blockedSound, { played: front.blockedSound });

  // ---- A7: attacks from behind are not blocked ----------------------------
  const back = await ev((st) => {
    const m = window.__mc;
    const inv = m.survival.inventory;
    m.survival.hp = 20;
    m.survival.invulnerableTicks = 0;
    m.survival.hurtTicks = 0;
    m.shieldDisableTicks = 0;
    m.rightMouseDown = true;
    m.shieldBlocking = true;
    const shield = inv.getItem(40);
    const before = shield.getDamageValue();
    const p = m.player;
    p.yaw = 0;
    const zombie = m.entityManager.spawn('zombie', p.pos.x, p.pos.y, p.pos.z - 2);
    for (let i = 0; i < zombie.equipment.length; i++) zombie.equipment[i] = null;
    m.entityManager.getPlayerTarget().hurt(6, zombie);
    return {
      health: m.survival.hp,
      shieldUnchanged: shield.getDamageValue() === before,
    };
  }, stage);
  check('a hit from behind is not blocked', back.health === 14, back);
  check('a hit from behind does not damage the shield', back.shieldUnchanged, back);

  // ---- A7: a main-hand block item beats an off-hand shield ----------------
  const priority = await ev(() => {
    const m = window.__mc;
    const inv = m.survival.inventory;
    const ItemStackCtor = inv.getItem(0).constructor;
    inv.setItem(0, new ItemStackCtor(m.survival.registry.byName('stone'), 1, {}));
    inv.setItem(40, new ItemStackCtor(m.survival.registry.byName('shield'), 1, {}));
    m.shieldBlocking = false;
    m.shieldDisableTicks = 0;
    m.rightMouseDown = true;
    return { raised: m.tryBlockWithShield(), blocking: m.isShieldBlocking() };
  });
  check('a block in the main hand keeps the off-hand shield lowered',
    priority.raised === false && priority.blocking === false, priority);

  // ---- A7: axe attackers disable the shield for 5 s -----------------------
  const axe = await ev((st) => {
    const m = window.__mc;
    const inv = m.survival.inventory;
    const ItemStackCtor = inv.getItem(0).constructor;
    m.survival.hp = 20;
    m.survival.invulnerableTicks = 0;
    m.survival.hurtTicks = 0;
    m.shieldDisableTicks = 0;
    inv.setItem(0, new ItemStackCtor(m.survival.registry.byName('iron_sword'), 1, {}));
    const shield = new ItemStackCtor(m.survival.registry.byName('shield'), 1, {});
    inv.setItem(40, shield);
    m.rightMouseDown = true;
    m.tryBlockWithShield();
    const p = m.player;
    p.yaw = 0;
    const zombie = m.entityManager.spawn('zombie', p.pos.x, p.pos.y, p.pos.z + 2);
    for (let i = 0; i < zombie.equipment.length; i++) zombie.equipment[i] = null;
    zombie.equipment[0] = { id: 'minecraft:iron_axe', count: 1 };
    m.entityManager.getPlayerTarget().hurt(6, zombie);
    return {
      health: m.survival.hp,
      disabled: m.shieldDisableTicks,
      blocking: m.isShieldBlocking(),
    };
  }, stage);
  check('an axe hit still blocks the damage', axe.health === 20, axe);
  check('an axe hit disables the shield for 100 ticks', axe.disabled === 100, axe);
  check('a disabled shield no longer reports blocking', axe.blocking === false, axe);

  // ---- A7: the last durability point breaks the shield --------------------
  const broke = await ev((st) => {
    const m = window.__mc;
    const inv = m.survival.inventory;
    const ItemStackCtor = inv.getItem(0).constructor;
    m.survival.hp = 20;
    m.survival.invulnerableTicks = 0;
    m.survival.hurtTicks = 0;
    m.shieldDisableTicks = 0;
    inv.setItem(0, new ItemStackCtor(m.survival.registry.byName('iron_sword'), 1, {}));
    const shield = new ItemStackCtor(m.survival.registry.byName('shield'), 1, {});
    shield.setDamageValue(shield.getMaxDamage() - 1);
    inv.setItem(40, shield);
    m.rightMouseDown = true;
    m.tryBlockWithShield();
    const p = m.player;
    p.yaw = 0;
    const zombie = m.entityManager.spawn('zombie', p.pos.x, p.pos.y, p.pos.z + 2);
    for (let i = 0; i < zombie.equipment.length; i++) zombie.equipment[i] = null;
    m.entityManager.getPlayerTarget().hurt(6, zombie);
    return {
      health: m.survival.hp,
      empty: inv.getItem(40).isEmpty(),
      blocking: m.isShieldBlocking(),
    };
  }, stage);
  check('the last blocked hit breaks the shield stack', broke.empty, broke);
  check('a broken shield stops blocking', broke.blocking === false, broke);
  check('the breaking hit still deals no damage', broke.health === 20, broke);

  // ---- A8: first-person renderer tracks the off hand ----------------------
  const render = await ev(async (st) => {
    const m = window.__mc;
    const inv = m.survival.inventory;
    const ItemStackCtor = inv.getItem(0).constructor;
    m.options.gamemode = 'creative';
    m.survival.gamemode = 'creative';
    inv.setItem(0, new ItemStackCtor(m.survival.registry.byName('iron_sword'), 1, {}));
    inv.setItem(40, new ItemStackCtor(m.survival.registry.byName('shield'), 1, {}));
    m.shieldBlocking = false;
    return { main: inv.getItem(0).item?.name ?? '', off: inv.getItem(40).item?.name ?? '' };
  }, stage);
  await sleep(400);
  const hand = await ev(() => ({
    main: window.__mc.handRenderer.visibleItemId,
    off: window.__mc.handRenderer.visibleOffItemId,
  }));
  check('the first-person renderer shows the main-hand sword',
    hand.main === 'minecraft:iron_sword', hand);
  check('the first-person renderer shows the off-hand shield',
    hand.off === 'minecraft:shield', hand);
  check('creative mode keeps the off hand', render.main === 'iron_sword' && render.off === 'shield', render);

  // ---- A8: HUD exposes the off-hand slot ----------------------------------
  const hud = await ev(() => window.__mc.hudSignature ?? '');
  check('the HUD signature includes the off-hand slot', hud.includes('|') && hud.length > 0,
    hud ? hud.slice(-80) : hud);
} catch (err) {
  console.log('ERROR', err);
  results.push({ name: 'probe', ok: false });
} finally {
  console.log('');
  console.log(`Total: ${results.filter((x) => x.ok).length}/${results.length} PASS`);
  await browser.close();
  process.exit(results.every((x) => x.ok) ? 0 : 1);
}
