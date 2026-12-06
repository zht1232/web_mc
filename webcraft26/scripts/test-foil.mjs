// Browser acceptance test for the enchanted foil / glint layer (GAP-AUDIT B8):
//
//   * ItemStack.hasFoil (ItemStack.java#L960-962): enchantment_glint_override
//     ?? Item.isFoil (an enchanted stack foils; plain items do not);
//   * the container screen / HUD hotbar draw the scrolled glint over the icon of a
//     foil stack (enchanted_glint_item.png, source-atop onto the icon's pixels);
//   * the glint scrolls over time (two captures of the same foil icon differ);
//   * non-foil icons are untouched by the overlay.
//
//   node scripts/test-foil.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { prepareStage, capture, diffPng, waitTicks } from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
page.on('pageerror', (e) => console.log('PAGEERR', String(e).slice(0, 400)));
const ev = (fn, arg) => page.evaluate(fn, arg);
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
};

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  await page.waitForTimeout(1200);

  // ---- hasFoil semantics (data layer) -----------------------------------------
  const foilSemantics = await ev(() => {
    const m = window.__mc;
    const C = m.survival.inventory.getItem(0).constructor;
    const sword = m.survival.registry.byName('diamond_sword');
    const plain = new C(sword, 1, {});
    const enchanted = new C(sword, 1, { enchantments: { sharpness: 3 } });
    const overriddenOff = new C(sword, 1, { enchantments: { sharpness: 3 }, enchantmentGlintOverride: false });
    const overriddenOn = new C(sword, 1, { enchantmentGlintOverride: true });
    return {
      plain: plain.hasFoil(), enchanted: enchanted.hasFoil(),
      overriddenOff: overriddenOff.hasFoil(), overriddenOn: overriddenOn.hasFoil(),
    };
  });
  check('hasFoil: enchanted stack foils, plain does not',
    foilSemantics.plain === false && foilSemantics.enchanted === true, foilSemantics);
  check('hasFoil: enchantment_glint_override wins over the enchantment set',
    foilSemantics.overriddenOff === false && foilSemantics.overriddenOn === true, foilSemantics);

  // ---- container screen: the foil icon differs from the plain one --------------
  const stage = await prepareStage(page, { radius: 8, floor: 'smooth_stone', time: 6000 });
  await ev(([x, y, z]) => {
    const m = window.__mc;
    const p = m.player;
    p.pos.x = x; p.pos.y = y; p.pos.z = z;
    p.vel = new p.pos.constructor(0, 0, 0);
  }, [stage.x + 0.5, stage.floorY, stage.z + 0.5]);

  // the glint texture loads lazily on the first drawFoil; force-load it and wait,
  // otherwise the first foil capture silently draws without the overlay
  await ev(() => {
    const m = window.__mc;
    m.icons.drawFoil(document.createElement('canvas').getContext('2d'), 1, 0, 0, 16);
  });
  await page.waitForFunction(() => window.__mc.icons.glintImage !== null, null, { timeout: 10000 });

  const slotPixel = { x: 0, y: 0, width: 10, height: 10 };
  const setSlot0 = (ench, openScreen = true) => ev((o) => {
    const m = window.__mc;
    const s = m.survival;
    s.gamemode = 'survival';
    m.options.gamemode = 'survival';
    const C = s.inventory.getItem(0).constructor;
    const def = s.registry.byName('diamond_sword');
    s.inventory.setItem(0, new C(def, 1, o.ench ? { enchantments: { sharpness: 3 } } : {}));
    if (o.openScreen && m.screens.current?.constructor?.name !== 'InventoryScreen') {
      m.screens.open('inventory');
    }
  }, { ench, openScreen });
  // capture the container-screen slot that holds the hotbar-0 stack (menu index 36 in
  // InventoryScreen) with the enchanted sword, then plain — the GUI behind the icon is
  // static, so the region diff isolates the glint.
  await setSlot0(true);
  const slotPos = await ev(() => {
    const m = window.__mc;
    const s = m.screens.current;
    const slot = s?.slots?.find((v) => v.index === 36);
    return {
      open: s?.constructor?.name,
      // GUI-logical slot position; the canvas draws it at (leftPos + x) * guiScale.
      x: slot?.x, y: slot?.y, leftPos: s?.leftPos, topPos: s?.topPos, sw: s?.width,
    };
  });
  check('the inventory screen opened with slot 36 laid out',
    slotPos.open === 'InventoryScreen' && slotPos.x !== undefined, slotPos);
  await waitTicks(page, 4);
  const canvas = await ev(() => {
    const c = document.querySelector('canvas');
    return { w: c?.width ?? 0, h: c?.height ?? 0 };
  });
  const scale = canvas.w / slotPos.sw;
  const region = {
    x: (slotPos.leftPos + slotPos.x - 4) * scale,
    y: (slotPos.topPos + slotPos.y - 4) * scale,
    width: 24 * scale, height: 24 * scale,
  };
  const foilShot = await capture(page, region);
  await setSlot0(false);
  await waitTicks(page, 4);
  const plainShot = await capture(page, region);
  const foilDiff = diffPng(foilShot, plainShot);
  check('the enchanted icon renders differently from the plain one (glint layer)', foilDiff.changed > 100,
    { changed: foilDiff.changed, bbox: foilDiff.bbox });

  // ---- the glint scrolls: the same foil icon changes over time -----------------
  await setSlot0(true);
  await waitTicks(page, 4);
  const scrollA = await capture(page, region);
  await page.waitForTimeout(500);
  const scrollB = await capture(page, region);
  const scrollDiff = diffPng(scrollA, scrollB);
  check('the glint scrolls over time on the same foil icon', scrollDiff.changed > 60,
    { changed: scrollDiff.changed, bbox: scrollDiff.bbox });

  // ---- HUD hotbar: foil stack in the hotbar shows the glint --------------------
  await ev(() => { window.__mc.screens.close(); });
  await waitTicks(page, 4);
  await setSlot0(true, false);
  await waitTicks(page, 4);
  // Hud.extractItemHotbar: hotbar slot i at (center - 90 + i*20 + 2, H - 16 - 3).
  const hud = await ev(() => {
    const canvas = document.querySelector('canvas');
    return { w: canvas?.width ?? 0, h: canvas?.height ?? 0 };
  });
  // Hud draws in GUI-logical pixels: hotbar slot 0 at (W/2 - 88, H - 19) logical,
  // scaled to canvas pixels by the same guiScale as the container screens.
  const guiScale = hud.w / slotPos.sw;
  const hudRegion = {
    x: hud.w / 2 - 88 * guiScale,
    y: hud.h - 19 * guiScale,
    width: 24 * guiScale, height: 24 * guiScale,
  };
  const hudFoil = await capture(page, hudRegion);
  await setSlot0(false);
  await waitTicks(page, 4);
  const hudPlain = await capture(page, hudRegion);
  const hudDiff = diffPng(hudFoil, hudPlain);
  check('the HUD hotbar draws the glint over the foil stack', hudDiff.changed > 100,
    { changed: hudDiff.changed, bbox: hudDiff.bbox });

  check('no page errors', (await ev(() => window.__mc.__pageErrors ?? [])).length === 0, undefined);

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nTotal: ${results.length - failed.length}/${results.length} PASS`);
  process.exit(failed.length ? 1 : 0);
} catch (e) {
  console.log('ERROR', String(e).slice(0, 600));
  try { await browser.close(); } catch { /* already closed */ }
  process.exit(2);
}
