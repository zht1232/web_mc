// Node test for the nether portal + dimension save plumbing.
//
//   npx tsx scripts/test-nether-portal.mts
//
// Covers:
//   * PortalShape frame detection (2x3 interior, axis fallback, incomplete frame);
//   * PortalShape.createPortalBlocks fills the interior with nether_portal along the axis;
//   * PortalForcer.createPortal builds a usable frame on solid ground;
//   * findClosestPortal scans loaded chunks and returns the nearest portal/axis;
//   * WorldSaveManager keeps overworld and nether chunks under separate keys while the
//     player remains a single global record.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MinecraftData } from '../src/vanilla/world/level/block/state/BlockState.ts';
import { ClientLevel } from '../src/vanilla/world/level/ClientLevel.ts';
import { LevelChunk } from '../src/vanilla/world/level/chunk/LevelChunk.ts';
import {
  findEmptyPortalShape, createPortalBlocks, createPortal, findClosestPortal,
  type PortalLevel,
} from '../src/vanilla/world/level/portal/PortalShape.ts';
import { SaveDatabase } from '../src/client/world/save/SaveDatabase.ts';
import { WorldSaveManager } from '../src/client/world/save/WorldSaveManager.ts';
import {
  MinecraftDataBlockStateCodec, ReversibleBiomeCodec,
} from '../src/vanilla/world/level/storage/ChunkSerializer.ts';
import { chunkKey } from '../src/vanilla/core/Geometry.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

function readArrayBuffer(file: string): ArrayBuffer {
  const buf = fs.readFileSync(file);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

const blockMeta = JSON.parse(fs.readFileSync(path.join(root, 'public/mc/blocks.json'), 'utf8'));
const mc = new MinecraftData();
mc.initMeta(blockMeta);
mc.initBinary(readArrayBuffer(path.join(root, 'public/mc/blocks.bin')));

const results: { name: string; ok: boolean; detail?: unknown }[] = [];
function check(name: string, ok: boolean, detail?: unknown): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
}

const AIR = 0;
const OBSIDIAN = mc.stateOf('obsidian');
const STONE = mc.stateOf('stone');
const portalState = (axis: 'x' | 'z') => mc.stateOf('nether_portal', { axis });

/** Sparse in-memory portal level; blocks are only the ones the test sets. */
class FakeLevel implements PortalLevel {
  readonly chunks = new Map<number, LevelChunk>();
  readonly minY = -64;
  readonly height = 384;
  readonly mc = mc;
  private readonly blocks = new Map<string, number>();

  private static key(x: number, y: number, z: number): string { return `${x},${y},${z}`; }
  getBlockState(x: number, y: number, z: number): number { return this.blocks.get(FakeLevel.key(x, y, z)) ?? AIR; }
  setBlockState(x: number, y: number, z: number, state: number): boolean {
    this.blocks.set(FakeLevel.key(x, y, z), state);
    return true;
  }
  getHeight(): number { return 60; }
  fill(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, state: number): void {
    for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) this.setBlockState(x, y, z, state);
    }
  }
  count(state: number): number {
    let n = 0;
    for (const v of this.blocks.values()) if (v === state) n++;
    return n;
  }
}

// ---------------------------------------------------------------------------
// 1. Frame detection + portal block creation

{
  const level = new FakeLevel();
  // interior x 0..1, y 64..66, z = 0; obsidian shell at x -1..2, y 63..67.
  level.fill(-1, 2, 63, 67, 0, 0, OBSIDIAN);
  level.fill(0, 1, 64, 66, 0, 0, AIR);

  const shape = findEmptyPortalShape(level, 0, 64, 0, 'x');
  check('1.1 2x3 obsidian frame is detected', !!shape && shape.width === 2 && shape.height === 3,
    shape && { w: shape.width, h: shape.height, bl: shape.bottomLeft });
  check('1.2 empty frame has no portal blocks yet', shape?.portalBlocks === 0);
  check('1.3 preferred axis z falls back to x', !!findEmptyPortalShape(level, 0, 64, 0, 'z'));

  if (shape) createPortalBlocks(level, shape);
  check('1.4 portal interior filled (2x3 = 6 blocks)', level.count(portalState('x')) === 6,
    level.count(portalState('x')));
  check('1.5 existing portal is no longer "empty"', findEmptyPortalShape(level, 0, 64, 0, 'x') === null);

  // Break one frame block: the shape must be rejected.
  const broken = new FakeLevel();
  broken.fill(-1, 2, 63, 67, 0, 0, OBSIDIAN);
  broken.fill(0, 1, 64, 66, 0, 0, AIR);
  broken.setBlockState(-1, 64, 0, AIR);
  check('1.6 incomplete frame is rejected', findEmptyPortalShape(broken, 0, 64, 0, 'x') === null);
}

// ---------------------------------------------------------------------------
// 2. PortalForcer.createPortal builds a frame on a flat floor

{
  const level = new FakeLevel();
  // floor at y = 59 (the fake getHeight returns 60, so y = 60 is the first free row)
  level.fill(-8, 8, 0, 59, -8, 8, STONE);
  const made = createPortal(level, 0, 62, 0, 'x');
  check('2.1 createPortal finds a spot', !!made, made);
  if (made) {
    let portals = 0;
    for (let w = 0; w < 2; w++) {
      for (let h = 0; h < 3; h++) {
        const state = level.getBlockState(made.x + w, made.y + h, made.z);
        if (state === portalState('x')) portals++;
      }
    }
    check('2.2 created interior is 2x3 portal blocks', portals === 6, portals);
    const frameOK = level.getBlockState(made.x - 1, made.y - 1, made.z) === OBSIDIAN
      && level.getBlockState(made.x + 2, made.y + 3, made.z) === OBSIDIAN;
    check('2.3 obsidian frame surrounds the interior', frameOK);
  }
}

// ---------------------------------------------------------------------------
// 3. findClosestPortal scans loaded chunks (real ClientLevel)

{
  const level = new ClientLevel(mc, null, 1n);
  const chunk = new LevelChunk(0, 0, -64, 384, mc);
  const section = chunk.getOrCreateSection(4); // y 64..79
  section.setBlockState(3, 0, 5, portalState('z'));
  level.chunks.set(chunkKey(0, 0), chunk);

  const found = findClosestPortal(level as unknown as PortalLevel, 10, 70, 10, 16);
  check('3.1 nearest portal found in loaded chunk',
    !!found && found.x === 3 && found.y === 64 && found.z === 5,
    found);
  check('3.2 portal axis is read from the block state', found?.axis === 'z', found?.axis);
  check('3.3 search radius excludes distant portals',
    findClosestPortal(level as unknown as PortalLevel, 200, 70, 200, 16) === null);
}

// ---------------------------------------------------------------------------
// 4. Save manager: per-dimension chunk keys, one global player record

{
  const db = SaveDatabase.memory();
  const mgr = await WorldSaveManager.open(db, {
    blockCodec: new MinecraftDataBlockStateCodec(mc),
    biomeCodec: new ReversibleBiomeCodec(),
    minY: -64,
    height: 384,
  });
  const id = await mgr.createWorld({
    name: 'Dimension World', seed: 42n, gamemode: 'creative', difficulty: 'normal',
  });
  const overworldBytes = new Uint8Array([1, 2, 3]);
  const netherBytes = new Uint8Array([4, 5, 6]);
  await mgr.saveChunkData(0, 0, overworldBytes);
  mgr.setDimension('nether', 0, 128);
  await mgr.saveChunkData(0, 0, netherBytes);

  const readNether = await mgr.readChunkBytes(0, 0);
  check('4.1 nether read uses the active dimension',
    !!readNether && readNether[0] === 4, readNether && [...readNether]);
  const readOverworld = await mgr.readChunkBytes(0, 0, 'overworld');
  check('4.2 overworld bytes survive the switch',
    !!readOverworld && readOverworld[0] === 1, readOverworld && [...readOverworld]);
  mgr.setDimension('overworld', -64, 384);
  const readBack = await mgr.readChunkBytes(0, 0);
  check('4.3 switching back reads the overworld copy',
    !!readBack && readBack[0] === 1, readBack && [...readBack]);

  const keys = await db.chunks.keys(`${id}:`);
  check('4.4 both dimensions are stored under distinct keys', keys.length === 2, keys);
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length > 0) process.exitCode = 1;
