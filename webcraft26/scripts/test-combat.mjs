// Browser regression test for the melee/bow combat pipeline (GAP-AUDIT A1-A6):
//
//   * attack charge (Player.attackStrengthTicker) scales damage 0.2 -> 1;
//   * per-material sword/axe/pickaxe/shovel/trident/mace damage;
//   * Sharpness / Smite / Bane of Arthropods;
//   * critical hits (falling) x1.5;
//   * sweeping Edge hits mobs around the target;
//   * Knockback and Fire Aspect;
//   * melee consumes weapon durability;
//   * bow Power / Punch / Flame and the HUD attack indicator state.
//
//   node scripts/test-combat.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { prepareStage, waitTicks } from './lib/stage.mjs';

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
const near = (a, b, eps = 0.05) => Math.abs(a - b) <= eps;

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  await sleep(1500);

  const stage = await prepareStage(page, { radius: 12, floor: 'stone', time: 6000 });
  const { x: bx, z: bz, floorY } = stage;
  check('stage is built above the world', Number.isFinite(floorY) && floorY > 100, stage);

  // One synchronous swing: spawn target(s), pose the player, set the charge, attack.
  // Everything runs inside a single page.evaluate so no game tick can move the mobs
  // between spawning, aiming and the hit (fully deterministic damage numbers).
  const swing = (opts) => ev((o) => {
    const m = window.__mc;
    const p = m.player;
    for (const e of m.entityManager.getEntities()) e.remove();

    m.survival.gamemode = 'survival';
    m.options.gamemode = 'survival';

    p.flying = false;
    p.sneaking = false;
    p.sprinting = !!o.sprint;
    p.pos.x = o.px;
    p.pos.y = o.py;
    p.pos.z = o.pz;
    p.prevPos.x = o.px; p.prevPos.y = o.py; p.prevPos.z = o.pz;
    p.yaw = 0;
    p.pitch = o.pitch ?? 0;
    p.vel = new p.pos.constructor(0, 0, 0);
    p.onGround = o.onGround !== false;
    p.fallDistance = o.fallDistance ?? 0;

    m.survival.inventory.setSelectedSlot(0);
    const ItemStackCtor = m.survival.inventory.getItem(0).constructor;
    const components = o.enchant ? { enchantments: { ...o.enchant } } : {};
    if (o.damage !== undefined) components.damage = o.damage;
    const item = o.item ? m.survival.registry.byName(o.item) : null;
    m.survival.inventory.setItem(0, new ItemStackCtor(item, item ? 1 : 0, components));

    m.player.attackStrengthTicker = o.ticker ?? 40;
    m.attackCooldown = 0;
    m.useCooldown = 0;

    const targets = (o.targets ?? [{ type: 'zombie', dx: 0, dz: 2 }]).map((t) => {
      const e = m.entityManager.spawn(t.type ?? 'zombie',
        o.px + (t.dx ?? 0), o.py, o.pz + (t.dz ?? 2));
      if (!e) throw new Error('failed to spawn ' + t.type);
      for (let i = 0; i < e.equipment.length; i++) e.equipment[i] = null;
      e.activeEffects.clear();
      e.hurtTime = 0;
      return { e, health: e.health, x: e.x, z: e.z };
    });

    m.attack();
    const held = m.survival.inventory.getItem(0);
    return {
      targets: targets.map((t) => ({
        damage: t.health - t.e.health,
        vz: t.e.vz,
        vx: t.e.vx,
        fire: t.e.fireTicks,
        dead: t.e.isDead(),
      })),
      durability: held.components.damage ?? 0,
      count: held.count,
    };
  }, { px: bx + 0.5, py: floorY, pz: bz + 0.5, ...opts });

  const healthDamage = (r) => r.targets[0].damage;

  // ---- A2: per-material weapon damage -------------------------------------
  const swordExpected = {
    wooden_sword: 4, stone_sword: 5, iron_sword: 6, diamond_sword: 7, netherite_sword: 8,
  };
  for (const [item, expected] of Object.entries(swordExpected)) {
    const r = await swing({ item, ticker: 40 });
    check(`${item} deals ${expected}`, near(healthDamage(r), expected), r.targets[0]);
  }
  const axeExpected = { wooden_axe: 7, stone_axe: 9, iron_axe: 9, netherite_axe: 10 };
  for (const [item, expected] of Object.entries(axeExpected)) {
    const r = await swing({ item, ticker: 40 });
    check(`${item} deals ${expected}`, near(healthDamage(r), expected), r.targets[0]);
  }
  for (const [item, expected] of [['trident', 9], ['mace', 6], ['wooden_pickaxe', 2], ['diamond_shovel', 5.5]]) {
    const r = await swing({ item, ticker: 40 });
    check(`${item} deals ${expected}`, near(healthDamage(r), expected), r.targets[0]);
  }
  const bare = await swing({ item: null, ticker: 40 });
  check('bare hand deals 1', near(healthDamage(bare), 1), bare.targets[0]);

  // ---- A1: attack charge curve -------------------------------------------
  const at = (ticker) => swing({ item: 'iron_sword', ticker });
  const chargeCases = [
    [0, 6 * 0.2],
    [6, 6 * (0.2 + 0.8 * (6 / 12.5) ** 2)],
    [13, 6],
  ];
  for (const [ticker, expected] of chargeCases) {
    const r = await at(ticker);
    check(`charge ${ticker}t scales iron sword to ${expected.toFixed(2)}`,
      near(healthDamage(r), expected, 0.06), { got: healthDamage(r), expected });
  }
  const axeHalf = await swing({ item: 'wooden_axe', ticker: 13 });
  check('axe cooldown is longer than a sword (13t = 52%)',
    near(healthDamage(axeHalf), 7 * (0.2 + 0.8 * (13 / 25) ** 2), 0.06), axeHalf.targets[0]);

  // ---- A3: combat enchantments -------------------------------------------
  const sharp = await swing({ item: 'iron_sword', ticker: 40, enchant: { sharpness: 5 } });
  check('Sharpness V adds 3 damage (6 -> 9)', near(healthDamage(sharp), 9), sharp.targets[0]);

  const smite = await swing({ item: 'iron_sword', ticker: 40, enchant: { smite: 5 } });
  check('Smite V adds 12.5 vs undead (6 -> 18.5)', near(healthDamage(smite), 18.5), smite.targets[0]);

  const baneZombie = await swing({ item: 'iron_sword', ticker: 40, enchant: { bane_of_arthropods: 5 } });
  check('Bane of Arthropods V does nothing to a zombie', near(healthDamage(baneZombie), 6), baneZombie.targets[0]);

  const baneSpider = await swing({
    item: 'iron_sword', ticker: 40, enchant: { bane_of_arthropods: 1 }, pitch: 20,
    targets: [{ type: 'spider', dx: 0, dz: 2 }],
  });
  check('Bane of Arthropods I adds 2.5 vs a spider (6 -> 8.5)', near(healthDamage(baneSpider), 8.5), baneSpider.targets[0]);

  const knock = await swing({ item: 'wooden_sword', ticker: 40, enchant: { knockback: 2 } });
  check('Knockback II pushes the target harder (vz > 0.9)',
    knock.targets[0].vz > 0.9, { vz: knock.targets[0].vz });

  const fire = await swing({ item: 'wooden_sword', ticker: 40, enchant: { fire_aspect: 2 } });
  check('Fire Aspect II sets the target on fire for 160 ticks',
    fire.targets[0].fire === 160, { fire: fire.targets[0].fire });

  // ---- A4: critical -------------------------------------------------------
  const crit = await swing({ item: 'iron_sword', ticker: 40, onGround: false, fallDistance: 0.5, pitch: 8 });
  check('falling critical hit multiplies damage by 1.5 (6 -> 9)', near(healthDamage(crit), 9), crit.targets[0]);
  const noFall = await swing({ item: 'iron_sword', ticker: 40, onGround: false, fallDistance: 0, pitch: 8 });
  check('airborne without fall distance is not a critical', near(healthDamage(noFall), 6), noFall.targets[0]);

  // ---- A5: sweeping -------------------------------------------------------
  const sweep = await swing({
    item: 'iron_sword', ticker: 40,
    targets: [{ type: 'zombie', dx: 0, dz: 2 }, { type: 'zombie', dx: 0.9, dz: 2.2 }],
  });
  check('sweep hits the second mob for 1', near(sweep.targets[1].damage, 1), sweep.targets);
  const sweepEdge = await swing({
    item: 'iron_sword', ticker: 40, enchant: { sweeping_edge: 3 },
    targets: [{ type: 'zombie', dx: 0, dz: 2 }, { type: 'zombie', dx: 0.9, dz: 2.2 }],
  });
  check('Sweeping Edge III raises sweep damage (1 + 0.75*6 = 5.5)',
    near(sweepEdge.targets[1].damage, 5.5), sweepEdge.targets);

  // ---- A6: durability -----------------------------------------------------
  const durable = await swing({ item: 'diamond_sword', ticker: 40 });
  check('a melee hit costs 1 durability', durable.durability === 1, { damage: durable.durability });
  const broken = await swing({ item: 'diamond_sword', ticker: 40, damage: 1561 });
  check('the last durability point breaks the stack', broken.count === 0, broken);

  // ---- A3 (bow): Power / Punch / Flame ------------------------------------
  const bow = await ev((st) => {
    const m = window.__mc;
    for (const e of m.entityManager.getEntities()) e.remove();
    const p = m.player;
    m.options.gamemode = 'creative';
    m.survival.gamemode = 'creative';
    m.mouseLocked = true;
    p.flying = false;
    p.pos.x = st.x + 0.5; p.pos.y = st.floorY; p.pos.z = st.z + 0.5;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.yaw = 0; p.pitch = 0;
    p.vel = new p.pos.constructor(0, 0, 0);
    const ItemStackCtor = m.survival.inventory.getItem(0).constructor;
    const item = m.survival.registry.byName('bow');
    const enchanted = new ItemStackCtor(item, 1, { enchantments: { power: 5, punch: 2, flame: 1 } });
    m.survival.inventory.setSelectedSlot(0);
    m.survival.inventory.setItem(0, enchanted);

    const zed = m.entityManager.spawn('zombie', p.pos.x, p.pos.y, p.pos.z + 3);
    for (let i = 0; i < zed.equipment.length; i++) zed.equipment[i] = null;

    m.bowCharging = true;
    m.bowCharge = 20;
    m.releaseBow();
    m.entityManager.flushSpawns();
    const arrow = m.entityManager.getEntities().find((e) => e.getTypeName() === 'arrow');
    const shot = arrow ? { damage: arrow.damage, knockback: arrow.knockback, flame: arrow.flame } : null;
    if (arrow) {
      for (let i = 0; i < 3 && !arrow.isRemoved(); i++) arrow.tick();
    }
    return {
      shot,
      zombieDamage: 20 - zed.health,
      zombieFire: zed.fireTicks,
    };
  }, stage);
  check('Power V bow arrow damage is 14 (crit 9 * 1.5)',
    bow.shot && bow.shot.damage === 14, bow.shot);
  check('Punch II / Flame are copied to the arrow',
    bow.shot && bow.shot.knockback === 2 && bow.shot.flame === true, bow.shot);
  check('the arrow hit burns the target (Flame) and deals damage',
    bow.zombieDamage > 0 && bow.zombieFire === 100, { damage: bow.zombieDamage, fire: bow.zombieFire });

  // ---- A1 (HUD): charge ticks up and the HUD indicator tracks it ----------
  await ev(() => {
    const m = window.__mc;
    m.options.gamemode = 'survival';
    m.survival.gamemode = 'survival';
    const ItemStackCtor = m.survival.inventory.getItem(0).constructor;
    m.survival.inventory.setSelectedSlot(0);
    m.survival.inventory.setItem(0, new ItemStackCtor(m.survival.registry.byName('iron_sword'), 1, {}));
    m.player.attackStrengthTicker = 0;
  });
  await waitTicks(page, 6);
  const hud = await ev(() => ({
    scale: window.__mc.player.getAttackStrengthScale(12.5),
    sig: window.__mc.hudSignature,
  }));
  check('attack strength recharges over ticks (6/12.5 ~ 0.48)',
    hud.scale > 0.3 && hud.scale < 0.7, { scale: hud.scale });
  check('the HUD attack indicator state includes the charge',
    typeof hud.sig === 'string' && hud.sig.includes('atk:') && !hud.sig.includes('atk:undefined'),
    hud.sig ? hud.sig.slice(-60) : hud.sig);
} catch (err) {
  console.log('ERROR', err);
  results.push({ name: 'probe', ok: false });
} finally {
  console.log('');
  console.log(`Total: ${results.filter((x) => x.ok).length}/${results.length} PASS`);
  await browser.close();
  process.exit(results.every((x) => x.ok) ? 0 : 1);
}
