// Opt-in persistence diagnostics. Never open or modify a user's world.
// Run: node --import tsx --test scripts/audit/save-checks.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { SaveDatabase } from '../../src/client/world/save/SaveDatabase.ts';
import { WorldSaveManager } from '../../src/client/world/save/WorldSaveManager.ts';
import { LevelChunk } from '../../src/vanilla/world/level/chunk/LevelChunk.ts';
import { ChunkSerializer } from '../../src/vanilla/world/level/storage/ChunkSerializer.ts';

async function fixture() {
  const db = SaveDatabase.memory();
  const manager = await WorldSaveManager.open(db, { minY: 0, height: 32 });
  const id = await manager.createWorld({ name: 'audit', seed: 42n, gameMode: 'creative', difficulty: 'normal' });
  return { db, manager, id };
}

// Pause after serialization, not for a guessed number of milliseconds. A second
// save must retain the newer edit whether it went into the first batch or not.
for (const y of [18, 3]) {
  test(`U-044 in-flight edit: ${y === 3 ? 'same section' : 'other section control'}`, async () => {
    const { db, manager, id } = await fixture();
    const mc = { isAir: state => state === 0 };
    const chunk = new LevelChunk(0, 0, 0, 32, mc);
    const level = { chunks: new Map([[0, chunk]]), time: 50, gameTime: 50 };
    chunk.setBlockState(1, 2, 1, 7);
    const put = db.chunks.putBatch.bind(db.chunks);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let pending = false;
    db.chunks.putBatch = async entries => { pending = true; await gate; return put(entries); };
    const first = manager.flushDirty(level, null, 1000);
    try {
      assert.ok(pending, 'fixture must reach putBatch before the second edit');
      chunk.setBlockState(2, y, 1, 9);
    } finally {
      release();
      db.chunks.putBatch = put;
    }
    assert.equal(await first, 1);
    const second = await manager.flushDirty(level, null, 1000);
    const reader = await WorldSaveManager.open(db, { minY: 0, height: 32 });
    await reader.loadWorld(id);
    const bytes = await reader.readChunkBytes(0, 0);
    assert.ok(bytes);
    const restored = ChunkSerializer.fromBytes(bytes, mc, reader.codecOpts);
    assert.equal(restored.getBlockState(1, 2, 1), 7);
    assert.equal(restored.getBlockState(2, y, 1), 9, `second write count: ${second}`);
  });
}

test('U-049 world export/import preserves pet and villager snapshots', async () => {
  const { manager, id } = await fixture();
  const pos = { x: 1, y: 2, z: 3, health: 10 };
  const pets = [{ ...pos, type: 'cat', sitting: true, owner: 'audit' }];
  const villagers = [{ ...pos, villagerType: 'plains', profession: 'farmer', professionLevel: 1,
    xp: 0, jobSite: null, offers: [] }];
  await manager.savePets(pets);
  await manager.saveVillagers(villagers);
  const before = await manager.loadWorld(id);
  assert.deepEqual(before.pets, pets);
  assert.deepEqual(before.villagers, villagers);
  const bundle = await manager.exportWorld(id);
  const target = await WorldSaveManager.open(SaveDatabase.memory());
  const imported = await target.importWorld(Uint8Array.from(bundle).buffer);
  const after = await target.loadWorld(imported);
  assert.equal(after.level.getCompound('Data').getLong('RandomSeed'), 42n);
  assert.deepEqual([after.pets, after.villagers], [pets, villagers]);
});
