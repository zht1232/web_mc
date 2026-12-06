// Browser acceptance test for bone meal crop fertilizing (GAP-AUDIT B3):
//
//   * BoneMealItem.useOn -> growCrop (BoneMealItem.java#L64-79): a bonemealable crop
//     consumes one bone meal; CropBlock (CropBlock.java#L174-198):
//     isValidBonemealTarget = !isMaxAge, isBonemealSuccess = true, growCrops adds
//     Mth.nextInt(random, 2, 5) clamped to maxAge (wheat/carrots/potatoes 7, beetroots 3);
//   * a max-age crop is NOT a valid target: no growth, no consumption;
//   * non-crop blocks are not valid targets;
//   * creative mode does not consume.
//
//   node scripts/test-bone-meal.mjs [--url http://127.0.0.1:5174]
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

// Harness: build farmland + crop at the player's own column (materialized sections),
// hand bone meal, stub survival.random.nextDouble, call the useOn path, restore.
const fertilize = (o) => page.evaluate((o) => {
  const m = window.__mc;
  const p = m.player;
  const mc = m.survival.mc;
  const px = Math.floor(p.pos.x);
  const pz = Math.floor(p.pos.z);
  const baseY = Math.floor(p.pos.y);
  // terrain top at the player's column
  let gy = null;
  for (let y = baseY + 25; y >= baseY - 40; y--) {
    const st = m.level.getBlockState(px, y, pz);
    if (st) { gy = y; break; }
  }
  if (gy === null) throw new Error('no terrain under the player');
  m.options.gamemode = o.creative ? 'creative' : 'survival';
  m.survival.gamemode = o.creative ? 'creative' : 'survival';
  // flat patch: farmland at the surface, the crop one above (vanilla farmland height)
  m.level.setBlockState(px, gy, pz, mc.stateOf('farmland', { moisture: '7' }));
  m.level.setBlockState(px, gy + 1, pz, mc.stateOf(o.crop, { age: String(o.age) }));
  const gotAge = mc.getProp(m.level.getBlockState(px, gy + 1, pz), 'age');
  if (gotAge !== String(o.age)) throw new Error(`crop setup failed: want age ${o.age}, got ${gotAge}`);
  // hand bone meal in the selected slot
  const C = m.survival.inventory.getItem(0).constructor;
  const boneDef = m.survival.registry.byName('bone_meal');
  m.survival.inventory.setItem(0, new C(boneDef, 64, {}));
  const before = m.survival.inventory.getItem(0).count;
  // stub the growth roll (restored afterwards)
  const orig = m.survival.random.nextDouble.bind(m.survival.random);
  m.survival.random.nextDouble = () => o.rand;
  const applied = m.useBoneMeal({ x: px, y: gy + 1, z: pz });
  m.survival.random.nextDouble = orig;
  const after = m.survival.inventory.getItem(0).count;
  const finalAge = mc.getProp(m.level.getBlockState(px, gy + 1, pz), 'age');
  // reset the patch to solid ground for later cases
  m.level.setBlockState(px, gy + 1, pz, 0);
  m.level.setBlockState(px, gy, pz, mc.stateOf('dirt'));
  return { applied, before, after, finalAge };
}, o);

// Non-crop target: no farmland needed, just solid ground.
const refuseStone = () => page.evaluate(() => {
  const m = window.__mc;
  const p = m.player;
  const mc = m.survival.mc;
  const px = Math.floor(p.pos.x);
  const pz = Math.floor(p.pos.z);
  const baseY = Math.floor(p.pos.y);
  let gy = null;
  for (let y = baseY + 25; y >= baseY - 40; y--) {
    const st = m.level.getBlockState(px, y, pz);
    if (st) { gy = y; break; }
  }
  m.options.gamemode = 'survival';
  m.survival.gamemode = 'survival';
  const C = m.survival.inventory.getItem(0).constructor;
  const boneDef = m.survival.registry.byName('bone_meal');
  m.survival.inventory.setItem(0, new C(boneDef, 64, {}));
  const before = m.survival.inventory.getItem(0).count;
  const applied = m.useBoneMeal({ x: px, y: gy, z: pz });
  const after = m.survival.inventory.getItem(0).count;
  return { applied, before, after };
});

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  await page.waitForTimeout(1500);

  // wheat age 0 + roll 0.0 -> +2 (Mth.nextInt(2,5) lower bound)
  const low = await fertilize({ crop: 'wheat', age: 0, rand: 0.0 });
  check('wheat age 0 + roll 0.0 grows to age 2 and consumes one', low.applied && low.finalAge === '2' && low.after === 63, low);
  // roll 0.999 -> +5 upper bound
  const high = await fertilize({ crop: 'wheat', age: 0, rand: 0.999 });
  check('wheat age 0 + roll 0.999 grows to age 5', high.applied && high.finalAge === '5', high);
  // clamp at max age
  const clamp = await fertilize({ crop: 'wheat', age: 6, rand: 0.999 });
  check('wheat age 6 clamps to max age 7', clamp.applied && clamp.finalAge === '7', clamp);
  // max age is not a valid target: no growth, no consumption
  const full = await fertilize({ crop: 'wheat', age: 7, rand: 0.0 });
  check('max-age wheat refuses bone meal without consuming', !full.applied && full.finalAge === '7' && full.after === 64, full);
  // beetroots: BeetrootBlock.getBonemealAgeIncrease = super / 3 (int division, 0 or 1)
  const beet = await fertilize({ crop: 'beetroots', age: 0, rand: 0.0 });
  check('beetroots age 0 + roll 0.0: base 2 / 3 = 0, consumed but no growth',
    beet.applied && beet.finalAge === '0' && beet.after === 63, beet);
  const beetHigh = await fertilize({ crop: 'beetroots', age: 2, rand: 0.999 });
  check('beetroots age 2 + roll 0.999: base 5 / 3 = 1, clamps to max age 3',
    beetHigh.applied && beetHigh.finalAge === '3', beetHigh);
  // carrots
  const carrots = await fertilize({ crop: 'carrots', age: 3, rand: 0.0 });
  check('carrots age 3 + roll 0.0 grows to age 5', carrots.applied && carrots.finalAge === '5', carrots);
  // creative mode: grows but does not consume
  const creative = await fertilize({ crop: 'wheat', age: 0, rand: 0.0, creative: true });
  check('creative mode grows without consuming', creative.applied && creative.finalAge === '2' && creative.after === 64, creative);
  // non-crop block: not a valid target
  const stone = await refuseStone();
  check('bone meal refuses non-crop blocks without consuming', !stone.applied && stone.after === 64, stone);

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nTotal: ${results.length - failed.length}/${results.length} PASS`);
  process.exit(failed.length ? 1 : 0);
} catch (e) {
  console.log('ERROR', String(e).slice(0, 600));
  try { await browser.close(); } catch { /* already closed */ }
  process.exit(2);
}
