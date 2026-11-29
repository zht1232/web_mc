// Browser probe for the non-village jigsaw structures:
//
//   * pillager outpost at chunk -370,-184 (seed 0x2602c0de): watchtower planks/cobblestone,
//     white wall banners, the caged iron golem entity and no jigsaw blocks;
//   * trail ruins at chunk -774,-727: mud brick / terracotta ruins and no jigsaw blocks.
//
//   node scripts/test-jigsaw-structures.mjs [--url http://127.0.0.1:5174]
import { chromium } from 'playwright';
import { launchOptions } from './lib/browser.mjs';
import { capture, savePng, waitTicks } from './lib/stage.mjs';

const args = process.argv.slice(2);
const urlArg = args.indexOf('--url');
const base = urlArg >= 0 ? args[urlArg + 1] : 'http://127.0.0.1:5174';
const OUTPOST = { cx: -370, cz: -184, y: 95 };
const TRAIL = { cx: -774, cz: -727, y: 118 };

const browser = await chromium.launch(launchOptions());
const page = await (await browser.newContext({ viewport: { width: 1000, height: 700 } })).newPage();
const errors = [];
const warnings = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 400)));
page.on('console', (m) => {
  if (m.type() === 'warning' && (m.text().includes('[jigsaw]') || m.text().includes('[structure]'))) {
    warnings.push(m.text().slice(0, 300));
  }
});
const ev = (fn, arg) => page.evaluate(fn, arg);
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
};

/** Flies to a structure, waits for its chunks and returns block/entity counts. */
async function visit(structure, radius = 4) {
  await ev(([cx, cz, y]) => {
    const m = window.__mc;
    const p = m.player;
    const x = cx * 16 + 8;
    const z = cz * 16 + 8;
    p.flying = true;
    p.pos.x = x; p.pos.y = y; p.pos.z = z;
    p.prevPos.x = x; p.prevPos.y = y; p.prevPos.z = z;
    p.vel = new p.pos.constructor(0, 0, 0);
    p.yaw = 0; p.pitch = 35;
    m.daylightCycle = false;
    m.level.time = 4000;
  }, [structure.cx, structure.cz, structure.y]);
  await page.waitForFunction(([cx, cz, r]) => {
    const level = window.__mc.level;
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) if (!level.hasChunk(cx + dx, cz + dz)) return false;
    }
    return true;
  }, [structure.cx, structure.cz, radius], { timeout: 180000 });
  await waitTicks(page, 10);
  return ev(([cx, cz]) => {
    const m = window.__mc;
    const blocks = {};
    const wanted = new Set([
      'dark_oak_planks', 'mossy_cobblestone', 'cobblestone', 'white_wall_banner',
      'mud_bricks', 'blue_terracotta', 'yellow_terracotta', 'red_terracotta', 'jigsaw',
    ]);
    for (let x = cx * 16 - 64; x <= cx * 16 + 64; x++) {
      for (let z = cz * 16 - 64; z <= cz * 16 + 64; z++) {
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
      if (Math.abs(e.x - (cx * 16 + 8)) > 96 || Math.abs(e.z - (cz * 16 + 8)) > 96) continue;
      const name = e.type.name.replace(/^minecraft:/, '');
      entities[name] = (entities[name] ?? 0) + 1;
    }
    return { blocks, entities };
  }, [structure.cx, structure.cz]);
}

try {
  await page.goto(`${base}/?play&perf=0`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });

  const loaded = await ev(() => {
    const m = window.__mc;
    return {
      jigsaw: !!m.generator?.jigsawStructureGenerator,
      workers: m.chunkProvider?.workerCount ?? -1,
      fallback: m.chunkProvider?.fallbackReason ?? '?',
    };
  });
  check('main thread created the jigsaw structures generator', loaded.jigsaw, loaded);
  check('chunk workers run with the jigsaw generator', loaded.workers > 0 && loaded.fallback === '', loaded);

  const outpost = await visit(OUTPOST);
  console.log('      outpost: ' + JSON.stringify(outpost));
  check('outpost watchtower is generated',
    (outpost.blocks.dark_oak_planks ?? 0) > 100
    && (outpost.blocks.mossy_cobblestone ?? 0) + (outpost.blocks.cobblestone ?? 0) > 50
    && (outpost.blocks.white_wall_banner ?? 0) >= 1, outpost.blocks);
  check('outpost cage iron golem is spawned', (outpost.entities.iron_golem ?? 0) >= 1, outpost.entities);
  check('no jigsaw blocks leak into the outpost', (outpost.blocks.jigsaw ?? 0) === 0, outpost.blocks);
  await ev(([cx, cz]) => {
    const m = window.__mc;
    const p = m.player;
    p.pos.x = cx * 16 - 8; p.pos.y = 114; p.pos.z = cz * 16 + 8;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.yaw = 0; p.pitch = 78;
  }, [OUTPOST.cx, OUTPOST.cz]);
  await waitTicks(page, 20);
  savePng(await capture(page), 'shots/diag/outpost.png');

  const trail = await visit(TRAIL);
  console.log('      trail ruins: ' + JSON.stringify(trail));
  check('trail ruins are generated', (trail.blocks.mud_bricks ?? 0) > 50, trail.blocks);
  check('no jigsaw blocks leak into the trail ruins', (trail.blocks.jigsaw ?? 0) === 0, trail.blocks);
  await ev(([cx, cz]) => {
    const m = window.__mc;
    const p = m.player;
    p.pos.x = cx * 16 - 8; p.pos.y = 145; p.pos.z = cz * 16 + 8;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.yaw = 0; p.pitch = 78;
  }, [TRAIL.cx, TRAIL.cz]);
  await waitTicks(page, 20);
  savePng(await capture(page), 'shots/diag/trail-ruins.png');

  check('no unknown template blocks were warned about', warnings.length === 0, warnings.slice(0, 3));
  check('no page errors', errors.length === 0, errors.slice(0, 3));
} finally {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  await browser.close();
  if (failed > 0) process.exitCode = 1;
}
