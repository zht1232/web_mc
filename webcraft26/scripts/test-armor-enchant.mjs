// Browser regression test for the damage-path armor enchantments (GAP-AUDIT B11a):
//
//   * Protection IV scales damage by (1 - 16/25) after armor absorption;
//   * Fire Protection III applies only to fire sources (EPF 2 x level);
//   * Feather Falling III applies only to fall damage (EPF 3 x level);
//   * Projectile Protection II applies only to projectile hits (is_projectile);
//   * starvation keeps taking the enchantment reduction (vanilla magic-absorb order);
//   * Thorns rolls 15% x level per armor piece: attacker takes 1..5, piece -2 durability.
//
//   node scripts/test-armor-enchant.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 1100, height: 700 } })).newPage();
page.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 400)));
const sleep = (ms) => page.waitForTimeout(ms);
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
};
const near = (a, b, eps = 0.011) => Math.abs(a - b) <= eps;

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  await sleep(1500);

  // Sync harness: equip armor (optional enchant map), reset i-frames + hp, hit, return hp loss.
  // Everything runs inside one evaluate so no game tick can move state between steps.
  const hit = (o) => page.evaluate((o) => {
    const m = window.__mc;
    const s = m.survival;
    s.gamemode = 'survival';
    m.options.gamemode = 'survival';
    // diamond armor set: defense 20, toughness 8 (CombatRules inputs)
    const pieces = { 36: 'diamond_boots', 37: 'diamond_leggings', 38: 'diamond_chestplate', 39: 'diamond_helmet' };
    const ench = o.ench ?? null;
    for (const [slot, name] of Object.entries(pieces)) {
      const def = m.survival.registry.byName(name);
      const C = m.survival.inventory.getItem(Number(slot)).constructor;
      m.survival.inventory.setItem(Number(slot), new C(def, 1, ench ? { enchantments: { ...ench } } : {}));
    }
    m.survival.hp = 20;
    m.survival.invulnerableTicks = 0;
    const orig = Math.random;
    if (o.randSeq) {
      let i = 0;
      Math.random = () => (i < o.randSeq.length ? o.randSeq[i++] : 0.5);
    }
    s.damage(o.amount, o.source, o.projectile ? { projectile: true } : undefined);
    Math.random = orig;
    return { before: 20, after: m.survival.health, loss: 20 - m.survival.health };
  }, o);

  const origRandom = null; // (restored inside each evaluate)

  // ---- Protection IV: EPF 16 -> x(1 - 16/25) = 0.36 ------------------------
  const hpBase = await hit({ amount: 10, source: 'mob' });
  check('diamond set absorbs 10 mob damage to 3.0', near(hpBase.loss, 3.0), hpBase);
  const prot = await hit({ amount: 10, source: 'mob', ench: { protection: 4 } });
  check('Protection IV scales 3.0 by (1-16/25) = 1.08', near(prot.loss, 1.08), prot);

  // ---- Fire Protection III: EPF 6 on fire only -----------------------------
  const fire = await hit({ amount: 10, source: 'fire' });
  const fireProt = await hit({
    amount: 10, source: 'fire',
    ench: { fire_protection: 3 },
  });
  // same map on every piece -> EPF 6 per piece x 4 pieces = 24 -> capped 20
  check('Fire Protection III (all pieces, EPF 24 -> capped 20) scales by 0.2',
    near(fireProt.loss, fire.loss * 0.2, 0.005), { fire: fire.loss, fireProt: fireProt.loss });

  // ---- Feather Falling III: EPF 9 per piece on fall -------------------------
  const fall = await page.evaluate(() => {
    const m = window.__mc;
    const s = m.survival;
    s.gamemode = 'survival';
    m.options.gamemode = 'survival';
    m.survival.hp = 20;
    m.survival.invulnerableTicks = 0;
    const d0 = 20 - s.health; s.fallDamage(10); const l0 = 20 - s.health; m.survival.hp = 20;
    m.survival.invulnerableTicks = 0;
    // feather_falling III on the boots only: EPF 9 (feather_falling.json base 3.0)
    const C2 = m.survival.inventory.getItem(36).constructor;
    const boots = m.survival.registry.byName('diamond_boots');
    m.survival.inventory.setItem(36, new C2(boots, 1, { enchantments: { feather_falling: 3 } }));
    m.survival.hp = 20;
    m.survival.invulnerableTicks = 0;
    s.fallDamage(10);
    const l1 = 20 - m.survival.health;
    return { l0, l1 };
  });
  check('Feather Falling III (EPF 9) scales the fall loss by 0.64',
    near(fall.l1, fall.l0 * (1 - 9 / 25), 0.02), fall);

  // Projectile Protection II on all 4 pieces: EPF = 2 (mult) x 2 (level) x 4 = 16
  const proj = await hit({ amount: 10, source: 'skeleton', ench: { projectile_protection: 2 } });
  const projMarked = await hit({
    amount: 10, source: 'skeleton', projectile: true,
    ench: { projectile_protection: 2 },
  });
  check('Projectile Protection II needs a projectile hit to apply',
    near(proj.loss, 3.0, 0.02) && near(projMarked.loss, 3.0 * (1 - 16 / 25), 0.01),
    { unmarked: proj.loss, marked: projMarked.loss });

  // ---- starvation keeps the enchantment reduction (vanilla order) ----------
  const starve = await hit({ amount: 10, source: 'starve', ench: { protection: 4 } });
  check('starvation still scales by Protection IV (vanilla magic-absorb order)',
    near(starve.loss, 10 * (1 - 16 / 25), 0.01), starve);

  // ---- Thorns: attacker takes 1..5, the rolled piece takes 2 durability ----
  const thorns = await page.evaluate(() => {
    const m = window.__mc;
    const s = m.survival;
    s.gamemode = 'survival';
    m.options.gamemode = 'survival';
    const C = m.survival.inventory.getItem(38).constructor;
    const chest = m.survival.registry.byName('diamond_chestplate');
    // only the chest (with thorns III): the other slots get a real EMPTY stack so the
    // zombie hit lands unarmoured and the expected damage is exact
    m.survival.inventory.setItem(38, new C(chest, 1, { enchantments: { thorns: 3 }, damage: 0 }));
    for (const slot of [36, 37, 39]) m.survival.inventory.setItem(slot, C.EMPTY);
    m.survival.hp = 20;
    m.survival.invulnerableTicks = 0;
    const zombie = m.entityManager.spawn('zombie', m.player.pos.x + 2, m.player.pos.y, m.player.pos.z);
    const before = zombie.health;
    const durBefore = m.survival.inventory.getItem(38).components.damage ?? 0;
    // fixed rolls: 0.1 < 0.45 (thorns III chance) -> hit; 0.0 -> thorns damage 1
    const orig = Math.random;
    Math.random = () => 0.1;
    m.entityManager.getPlayerTarget().hurt(4, zombie);
    Math.random = orig;
    const after = zombie.health;
    const durAfter = m.survival.inventory.getItem(38).components.damage ?? 0;
    zombie.remove();
    return { before, after, thornsDmg: before - after, durBefore, durAfter, hp: m.survival.health };
  });
  check('Thorns III rolls a hit: attacker takes thorns damage (1..5)',
    thorns.thornsDmg >= 1 && thorns.thornsDmg <= 5, thorns);
  check('the rolled chest piece takes hurtArmor(1) + thorns(2) durability', thorns.durAfter - thorns.durBefore === 3,
    { before: thorns.durBefore, after: thorns.durAfter });
  // chest defense 8 / toughness 2 -> armor absorb: 4 x (1 - (8-1)/25) = 2.976
  check('the player took the zombie hit through the chest armour (2.976)',
    near(20 - thorns.hp, 2.976, 0.01), { hp: thorns.hp });

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nTotal: ${results.length - failed.length}/${results.length} PASS`);
  process.exit(failed.length ? 1 : 0);
} catch (e) {
  console.log('ERROR', String(e).slice(0, 600));
  try { await browser.close(); } catch { /* already closed */ }
  process.exit(2);
}
