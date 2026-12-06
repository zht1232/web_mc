// Browser acceptance test for the consumable eating animation (GAP-AUDIT B5):
//
//   * Consumable.startConsuming: right-clicking edible food starts a 32-tick hold
//     (consume_seconds 1.6s) without immediately consuming or feeding;
//   * releasing the button early cancels without consuming (releaseUsingItem);
//   * swapping the held stack cancels;
//   * completing applies FoodData.eat, consumes one, triggers consume_item, and
//     plays the completion + burp sounds;
//   * bite sounds fire only after 7 consumed ticks and only every 4th remaining tick
//     (Consumable.shouldEmitParticlesAndSounds): 6 bites over a full hold;
//   * canAlwaysEat food eats at full hunger; plain food does not;
//   * creative mode eats without consuming.
//
//   node scripts/test-eating.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { waitTicks } from './lib/stage.mjs';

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

// Setup + (optional) right click + state read runs atomically inside one evaluate so
// the game's own tick loop cannot race the assertion.
const startEat = (o) => page.evaluate((o) => {
  const m = window.__mc;
  const s = m.survival;
  s.gamemode = o.creative ? 'creative' : 'survival';
  m.options.gamemode = o.creative ? 'creative' : 'survival';
  s.food.setFoodLevel(o.hunger);
  const C = s.inventory.getItem(0).constructor;
  const def = s.registry.byName(o.item);
  s.inventory.setItem(0, new C(def, o.count ?? 8, {}));
  s.inventory.setSelectedSlot(0);
  m.useCooldown = 0;
  m.mouseLocked = true;
  m.rightMouseDown = o.hold ?? false;
  m.__eatLog = [];
  m.__advLog = [];
  m.sounds.play = (...a) => { m.__eatLog.push(a[0]); };
  m.advancements.trigger = (k) => { m.__advLog.push(k); };
  if (o.use) m.useItem();
  return {
    remaining: m.eatingRemaining,
    count: s.inventory.getItem(0).count,
    hunger: s.hunger,
  };
}, o);

const state = () => page.evaluate(() => {
  const m = window.__mc;
  return {
    remaining: m.eatingRemaining,
    count: m.survival.inventory.getItem(0).count,
    hunger: m.survival.hunger,
    sounds: (m.__eatLog ?? []).slice(),
    adv: (m.__advLog ?? []).slice(),
  };
});

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  await page.waitForTimeout(1200);

  // ---- start: the 32-tick hold begins, nothing consumed yet -------------------
  const st0 = await startEat({ item: 'apple', hunger: 15, use: true });
  check('right-click starts a 32-tick eat without consuming',
    st0.remaining === 32 && st0.count === 8 && st0.hunger === 15, st0);

  // ---- early release cancels without consuming --------------------------------
  await startEat({ item: 'apple', hunger: 15, hold: true, use: true });
  const st1 = await page.evaluate(() => {
    const m = window.__mc;
    m.eatingRemaining = 20;
    m.rightMouseDown = false;
    m.updateEating();
    return { remaining: m.eatingRemaining, count: m.survival.inventory.getItem(0).count, hunger: m.survival.hunger };
  });
  check('releasing early cancels: stack kept, hunger untouched',
    st1.remaining === 0 && st1.count === 8 && st1.hunger === 15, st1);

  // ---- swapping the held stack cancels ----------------------------------------
  await startEat({ item: 'apple', hunger: 15, hold: true, use: true });
  const st2 = await page.evaluate(() => {
    const m = window.__mc;
    m.eatingRemaining = 25;
    const C = m.survival.inventory.getItem(0).constructor;
    m.survival.inventory.setItem(0, new C(m.survival.registry.byName('dirt'), 8, {}));
    m.updateEating();
    return { remaining: m.eatingRemaining };
  });
  check('swapping the held stack cancels the eat', st2.remaining === 0, st2);

  // ---- bite sound cadence over a full completion (game-loop driven) -----------
  await startEat({ item: 'apple', hunger: 15, hold: true, use: true });
  await waitTicks(page, 33);
  const st3 = await state();
  const bites = st3.sounds.filter((n) => n === 'entity.generic.eat').length;
  check('completing eats: hunger +4 (apple), one consumed',
    st3.hunger === 19 && st3.count === 7, st3);
  check('bite sounds: 6 bites + 2 completion sounds + the burp last',
    bites === 8 && st3.sounds[st3.sounds.length - 1] === 'entity.player.burp',
    { bites, tail: st3.sounds.slice(-4) });
  check('the consume_item advancement fired', st3.adv.includes('consume_item'), st3.adv);

  // ---- canAlwaysEat eats at full hunger; plain food refuses -------------------
  const st4 = await startEat({ item: 'golden_apple', hunger: 20, hold: true, use: true });
  check('canAlwaysEat food starts eating at full hunger', st4.remaining === 32, st4);
  await waitTicks(page, 33);
  const st4b = await state();
  check('golden apple completes and consumes', st4b.remaining === 0 && st4b.count === 7, st4b);

  const st5 = await startEat({ item: 'apple', hunger: 20, use: true });
  check('plain food at full hunger is refused',
    st5.remaining === 0 && st5.count === 8 && st5.hunger === 20, st5);

  // ---- dried kelp uses its own consume_seconds (0.8 s = 16 ticks) --------------
  const kelp = await startEat({ item: 'dried_kelp', hunger: 10, hold: true, use: true });
  check('dried_kelp starts a 16-tick eat (Consumables.java 0.8 s)', kelp.remaining === 16, kelp);
  await waitTicks(page, 17);
  const kelpDone = await state();
  check('dried_kelp completes and consumes', kelpDone.remaining === 0 && kelpDone.count === 7, kelpDone);

  // ---- creative mode eats without consuming -----------------------------------
  await startEat({ item: 'apple', hunger: 10, hold: true, use: true, creative: true });
  await waitTicks(page, 33);
  const st6 = await state();
  check('creative mode eats without consuming',
    st6.remaining === 0 && st6.hunger === 14 && st6.count === 8, st6);

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nTotal: ${results.length - failed.length}/${results.length} PASS`);
  process.exit(failed.length ? 1 : 0);
} catch (e) {
  console.log('ERROR', String(e).slice(0, 600));
  try { await browser.close(); } catch { /* already closed */ }
  process.exit(2);
}
