// Browser regression test for the nether dimension batch (GAP-AUDIT §I.6):
//
//   * flint & steel inside an obsidian frame fills the interior with nether_portal;
//   * the survival portal delay is 80 ticks (creative is instant);
//   * entering the portal switches to a 0..128 nether level generated from the nether
//     noise settings (netherrack, bedrock floor/roof, nether biomes, return portal);
//   * the return portal brings the player back to the overworld frame and restores the
//     384-tall level.
//
//   node scripts/test-nether-portal-browser.mjs [--url http://127.0.0.1:5175]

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
  const stage = await prepareStage(page, { radius: 10, floor: 'stone', time: 6000, y: 70 });

  // ---- ignite the frame ----------------------------------------------------
  const frame = await ev((st) => {
    const m = window.__mc;
    m.entityManager.spawnInterval = 1e9;
    m.options.gamemode = 'creative';
    m.survival.gamemode = 'creative';
    m.player.flying = true;
    m.keys.clear();
    const x0 = st.x + 2, z0 = st.z + 2, y0 = st.floorY;
    const obsidian = m.mc.stateOf('obsidian');
    const air = 0;
    // interior x0..x0+1, y0..y0+2, frame one block around it
    for (let dx = -1; dx <= 2; dx++) {
      for (let dy = -1; dy <= 3; dy++) {
        const edge = dx === -1 || dx === 2 || dy === -1 || dy === 3;
        m.level.setBlockState(x0 + dx, y0 + dy, z0, edge ? obsidian : air);
      }
    }
    // click the bottom frame block with flint & steel (face 1 = up)
    m.igniteBlock({ x: x0, y: y0 - 1, z: z0, face: 1 });
    let portals = 0;
    for (let dx = 0; dx <= 1; dx++) {
      for (let dy = 0; dy <= 2; dy++) {
        const state = m.level.getBlockState(x0 + dx, y0 + dy, z0);
        if (m.mc.blockOf(state).name === 'nether_portal') portals++;
      }
    }
    return { x0, y0, z0, portals };
  }, stage);
  check('flint & steel fills the obsidian frame with 6 portal blocks', frame.portals === 6, frame);

  // Persist the hand-built frame in the overworld before leaving; the reload check below
  // expects to find the same portal after the nether save is restored.
  const overworldSaved = await ev(async () => {
    const m = window.__mc;
    const n = await m.saveManager.flushAll(m.level, m.player, m.playerExtra(), 5000);
    return { n, keys: [...m.saveManager.savedKeys].filter((k) => k.includes(':overworld:')).length };
  });
  check('overworld frame chunks are persisted before switching',
    overworldSaved.n > 0 && overworldSaved.keys > 0, overworldSaved);

  // ---- survival wait is 80 ticks ------------------------------------------
  await ev((f) => {
    const m = window.__mc;
    m.options.gamemode = 'survival';
    m.survival.gamemode = 'survival';
    m.player.flying = false;
    m.portalCooldown = 0;
    m.portalTicks = 0;
    const p = m.player;
    p.pos.x = f.x0 + 0.5; p.pos.y = f.y0 + 0.05; p.pos.z = f.z0 + 0.5;
    p.prevPos.x = p.pos.x; p.prevPos.y = p.pos.y; p.prevPos.z = p.pos.z;
    p.vel.x = 0; p.vel.y = 0; p.vel.z = 0;
  }, frame);
  await waitTicks(page, 20);
  const early = await ev(() => window.__mc.dimension);
  check('survival player is not teleported after 1 second', early === 'overworld', early);

  await page.waitForFunction(() => window.__mc.dimension === 'nether', null, { timeout: 20000 })
    .catch(() => {});
  const inNether = await ev((f) => {
    const m = window.__mc;
    const p = m.player;
    const bx = Math.floor(p.pos.x), bz = Math.floor(p.pos.z);
    let netherrack = 0;
    let bedrockBottom = 0;
    let bedrockTop = 0;
    for (let y = 0; y < m.level.height; y++) {
      const name = m.mc.blockOf(m.level.getBlockState(bx, y, bz)).name;
      if (name === 'netherrack') netherrack++;
      if (y === 0 && name === 'bedrock') bedrockBottom = 1;
      if (y === m.level.height - 2 && name === 'bedrock') bedrockTop = 1;
    }
    const biomeId = m.level.getBiome(bx, Math.floor(p.pos.y), bz);
    const biome = Object.values(m.worldgenData.biomes).find((b) => b.id === biomeId);
    const biomeName = biome?.name?.replace(/^minecraft:/, '') ?? null;
    // closest return portal to the player (the destination frame we just arrived in)
    let nearest = Infinity;
    for (const chunk of m.level.chunks.values()) {
      for (const section of chunk.sections) {
        if (!section) continue;
        section.states.forEach((i, state) => {
          if (!state || m.mc.blockOf(state).name !== 'nether_portal') return;
          const wx = chunk.x * 16 + (i & 15);
          const wy = section.sectionY * 16 + ((i >> 8) & 15);
          const wz = chunk.z * 16 + ((i >> 4) & 15);
          nearest = Math.min(nearest, Math.hypot(wx - p.pos.x, wy - p.pos.y, wz - p.pos.z));
        });
      }
    }
    return {
      dimension: m.dimension,
      minY: m.level.minY,
      height: m.level.height,
      y: p.pos.y,
      netherrack,
      bedrockBottom,
      bedrockTop,
      biome: biomeName ?? null,
      nearestPortal: Number.isFinite(nearest) ? nearest : null,
      original: f,
    };
  }, frame);
  check('portal switched to the nether dimension', inNether.dimension === 'nether', inNether.dimension);
  check('nether level is 0..128 tall', inNether.minY === 0 && inNether.height === 128,
    { minY: inNether.minY, height: inNether.height });
  check('player landed inside the nether column', inNether.y >= 1 && inNether.y < 128, inNether.y);
  check('nether terrain is netherrack', inNether.netherrack > 20, inNether.netherrack);
  check('bedrock floor and roof are generated',
    inNether.bedrockBottom === 1 && inNether.bedrockTop === 1,
    { bottom: inNether.bedrockBottom, top: inNether.bedrockTop });
  check('player stands in a nether biome',
    typeof inNether.biome === 'string' && [
      'nether_wastes', 'soul_sand_valley', 'crimson_forest', 'warped_forest', 'basalt_deltas',
    ].includes(inNether.biome), inNether.biome);
  check('a return portal was built near the destination',
    inNether.nearestPortal !== null && inNether.nearestPortal < 24, inNether.nearestPortal);

  // ---- save in the nether, reload, and boot back into the nether ----------
  const netherSaved = await ev(async () => {
    const m = window.__mc;
    const n = await m.saveManager.flushAll(m.level, m.player, m.playerExtra(), 5000);
    return {
      n,
      extra: m.playerExtra().dimension,
      netherKeys: [...m.saveManager.savedKeys].filter((k) => k.includes(':nether:')).length,
    };
  });
  check('nether chunks and player dimension are persisted',
    netherSaved.n > 0 && netherSaved.extra === 'nether' && netherSaved.netherKeys > 0, netherSaved);

  await page.reload({ waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => window.__mc?.running === true, null, { timeout: 120000 });
  await sleep(1200);
  const restored = await ev(() => {
    const m = window.__mc;
    const p = m.player;
    const bx = Math.floor(p.pos.x), bz = Math.floor(p.pos.z);
    let netherrack = 0;
    for (let y = 0; y < m.level.height; y++) {
      if (m.mc.blockOf(m.level.getBlockState(bx, y, bz)).name === 'netherrack') netherrack++;
    }
    return { dimension: m.dimension, height: m.level.height, y: p.pos.y, netherrack };
  });
  check('reloading a nether save restores the nether dimension',
    restored.dimension === 'nether' && restored.height === 128,
    { dimension: restored.dimension, height: restored.height });
  check('reloaded player is still inside the nether world',
    restored.y > 0 && restored.y < 128 && restored.netherrack > 10, restored);
  const reloadedPortal = await ev(() => {
    const m = window.__mc;
    const p = m.player;
    let nearby = 0;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 3; dy++) {
        for (let dz = -2; dz <= 2; dz++) {
          const state = m.level.getBlockState(
            Math.floor(p.pos.x) + dx, Math.floor(p.pos.y) + dy, Math.floor(p.pos.z) + dz);
          if (state && m.mc.blockOf(state).name === 'nether_portal') nearby++;
        }
      }
    }
    return { inside: m.insidePortalBlock(), nearby, ticks: m.portalTicks };
  });
  check('reloaded player stands inside the saved return portal',
    !!reloadedPortal.inside && reloadedPortal.nearby > 0, reloadedPortal);
  // The player spawned inside the persisted return portal; make the trip home.
  await ev(() => {
    const m = window.__mc;
    m.options.gamemode = 'creative';
    m.survival.gamemode = 'creative';
    m.portalCooldown = 0;
    m.portalTicks = 0;
    m.player.vel.x = 0; m.player.vel.y = 0; m.player.vel.z = 0;
  });

  // ---- return through the portal ------------------------------------------
  await ev(() => {
    const m = window.__mc;
    m.options.gamemode = 'creative';
    m.survival.gamemode = 'creative';
    m.portalCooldown = 0;
    m.portalTicks = 0;
    m.player.vel.x = 0; m.player.vel.y = 0; m.player.vel.z = 0;
  });
  await page.waitForFunction(() => window.__mc.dimension === 'overworld', null, { timeout: 20000 })
    .catch(() => {});
  const back = await ev((f) => {
    const m = window.__mc;
    return {
      dimension: m.dimension,
      height: m.level.height,
      x: m.player.pos.x,
      z: m.player.pos.z,
      expectedX: f.x0 + 0.5,
      expectedZ: f.z0 + 0.5,
      portal: (() => {
        for (let dx = -2; dx <= 3; dx++) {
          for (let dz = -2; dz <= 2; dz++) {
            if (m.mc.blockOf(m.level.getBlockState(f.x0 + dx, f.y0, f.z0 + dz)).name === 'nether_portal') {
              return true;
            }
          }
        }
        return false;
      })(),
    };
  }, frame);
  check('return portal restores the overworld dimension', back.dimension === 'overworld', back.dimension);
  check('overworld height is back to 384', back.height === 384, back.height);
  check('player returns near the original frame',
    Math.hypot(back.x - back.expectedX, back.z - back.expectedZ) < 12,
    { x: back.x, z: back.z, expected: [back.expectedX, back.expectedZ] });
  check('the original overworld portal still exists', back.portal);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length > 0) process.exitCode = 1;
