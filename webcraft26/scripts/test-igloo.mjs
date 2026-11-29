// Browser probe for igloos:
//
//   * igloo at chunk -12732,-11319 (seed 0x2602c0de): snow top with ice/red bed, the ladder
//     shaft + stone-brick laboratory, the caged villager + zombie villager and no structure
//     blocks leaking into the level.
//
//   node scripts/test-igloo.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { capture, savePng, waitTicks } from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';
const CX = -12732;
const CZ = -11319;

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
const errors = [];
const warnings = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 400)));
page.on('console', (m) => {
  if (m.type() === 'warning' && (m.text().includes('[structure]') || m.text().includes('[jigsaw]'))) {
    warnings.push(m.text().slice(0, 300));
  }
});
const ev = (fn, arg) => page.evaluate(fn, arg);
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
};

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });

  await ev(([cx, cz]) => {
    const m = window.__mc;
    const p = m.player;
    const x = cx * 16 + 8;
    const z = cz * 16 + 8;
    p.flying = true;
    p.pos.x = x; p.pos.y = 110; p.pos.z = z;
    p.prevPos.x = x; p.prevPos.y = 110; p.prevPos.z = z;
    p.vel = new p.pos.constructor(0, 0, 0);
    p.yaw = 0; p.pitch = 60;
    m.daylightCycle = false;
    m.level.time = 4000;
  }, [CX, CZ]);
  await page.waitForFunction(([cx, cz]) => {
    const level = window.__mc.level;
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) if (!level.hasChunk(cx + dx, cz + dz)) return false;
    }
    return true;
  }, [CX, CZ], { timeout: 180000 });
  await waitTicks(page, 10);

  const result = await ev(([cx, cz]) => {
    const m = window.__mc;
    const blocks = {};
    const wanted = new Set(['ice', 'red_bed', 'stone_bricks', 'ladder', 'structure_block', 'jigsaw']);
    for (let x = cx * 16 - 40; x <= cx * 16 + 40; x++) {
      for (let z = cz * 16 - 40; z <= cz * 16 + 40; z++) {
        for (let y = 40; y <= 130; y++) {
          const state = m.level.getBlockState(x, y, z);
          if (!state) continue;
          const name = m.mc.blockOf(state).name;
          if (wanted.has(name)) blocks[name] = (blocks[name] ?? 0) + 1;
        }
      }
    }
    const entities = {};
    for (const e of m.entityManager.getEntities()) {
      if (e.isRemoved()) continue;
      if (Math.abs(e.x - (cx * 16 + 8)) > 64 || Math.abs(e.z - (cz * 16 + 8)) > 64) continue;
      const name = e.type.name.replace(/^minecraft:/, '');
      entities[name] = (entities[name] ?? 0) + 1;
    }
    return { blocks, entities };
  }, [CX, CZ]);
  console.log('      igloo: ' + JSON.stringify(result));
  check('igloo top is generated',
    (result.blocks.ice ?? 0) >= 1 && (result.blocks.red_bed ?? 0) >= 1, result.blocks);
  check('igloo basement is generated',
    (result.blocks.stone_bricks ?? 0) > 40 && (result.blocks.ladder ?? 0) >= 1, result.blocks);
  check('laboratory villagers are spawned',
    (result.entities.villager ?? 0) >= 1 && (result.entities.zombie_villager ?? 0) >= 1, result.entities);
  check('no structure blocks leak into the level',
    (result.blocks.structure_block ?? 0) === 0 && (result.blocks.jigsaw ?? 0) === 0, result.blocks);

  await ev(([cx, cz]) => {
    const m = window.__mc;
    const p = m.player;
    p.pos.x = cx * 16 + 4; p.pos.y = 132; p.pos.z = cz * 16 + 5;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.yaw = 0; p.pitch = 85;
  }, [CX, CZ]);
  await waitTicks(page, 20);
  savePng(await capture(page), 'shots/diag/igloo.png');

  check('no template warnings', warnings.length === 0, warnings.slice(0, 3));
  check('no page errors', errors.length === 0, errors.slice(0, 3));
} finally {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  await browser.close();
  if (failed > 0) process.exitCode = 1;
}
