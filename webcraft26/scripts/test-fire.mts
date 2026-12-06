// Node unit test for the FireSystem port of FireBlock (GAP-AUDIT B6).
//
//   npx tsx scripts/test-fire.mts
//
// Every case drives FireSystem directly with a policy-based RandomSource stand-in keyed
// by the random bound, so the branches of FireBlock.tick (age growth, rain extinguish,
// burnout, 3x6x3 spread, age-15 extinguish, infiniburn) are forced deterministically.
// The flammable table is the real 26.2 bootStrap data baked into FireSystem; block
// states come from the baked public/mc registry.
//
// Random bounds used by FireBlock.tick:
//   10   schedule delay (30 + nextInt(10))
//   3    age growth (nextInt(3) / 2)
//   4    age-15 extinguish roll
//   300  side burnout chance | spread rate for yy == 3
//   250  below/above burnout chance
//   100  spread rate (yy <= 1) | 200 for yy == 2
//   5    burnout/spread new-age delta (nextInt(5) / 4)
//   age+10 burnout replace roll (< 5 replaces with fire, else removes)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MinecraftData } from '../src/vanilla/world/level/block/state/BlockState.ts';
import type { ClientLevel } from '../src/vanilla/world/level/ClientLevel.ts';
import { FireSystem, type FireHooks } from '../src/vanilla/world/fire/FireSystem.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

function readArrayBuffer(file: string): ArrayBuffer {
  const buf = fs.readFileSync(file);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

const mc = new MinecraftData();
mc.initMeta(JSON.parse(fs.readFileSync(path.join(root, 'public/mc/blocks.json'), 'utf8')));
mc.initBinary(readArrayBuffer(path.join(root, 'public/mc/blocks.bin')));

const results: { name: string; ok: boolean; detail?: unknown }[] = [];
function check(name: string, ok: boolean, detail?: unknown): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
}

const AIR = 0;
const STONE = mc.stateOf('stone');
const PLANKS = mc.stateOf('oak_planks');
const LEAVES = mc.stateOf('oak_leaves');
const TNT = mc.stateOf('tnt');
const SOUL_SAND = mc.stateOf('soul_sand');
const NETHERRACK = mc.stateOf('netherrack');
const fireOf = (age: number) => mc.stateOf('fire', { age: String(age) });

/** Sparse in-memory level: only the blocks the test sets. */
class FakeLevel {
  private readonly blocks = new Map<string, number>();
  raining = false;
  private static key(x: number, y: number, z: number): string { return `${x},${y},${z}`; }
  isRaining(): boolean { return this.raining; }
  getBlockState(x: number, y: number, z: number): number {
    return this.blocks.get(FakeLevel.key(x, y, z)) ?? AIR;
  }
  setBlockState(x: number, y: number, z: number, state: number): void {
    this.blocks.set(FakeLevel.key(x, y, z), state);
  }
}

/**
 * Policy-based RandomSource stand-in: for each bound a value (or a per-call sequence)
 * decides what the roll returns; unlisted bounds fall back to "large" = "no" for every
 * bound FireBlock.tick uses. nextFloat is a plain list (rain gate only).
 */
class ScriptedRandom {
  /** bound -> fixed value | per-call sequence (index n returns values[n % len]). */
  policies = new Map<number, number | number[]>();
  floats: number[] = [];
  nextInt(n: number): number {
    const p = this.policies.get(n);
    if (p === undefined) return Math.min(999999, n - 1);
    if (typeof p === 'number') return Math.min(p, n - 1);
    return Math.min(p[this.call++ % p.length], n - 1);
  }
  private call = 0;
  nextFloat(): number {
    return this.floats.length > 0 ? this.floats.shift()! : 1;
  }
}

interface Case {
  level: FakeLevel;
  fire: FireSystem;
  random: ScriptedRandom;
  primed: { x: number; y: number; z: number }[];
}

function makeCase(setup: (level: FakeLevel) => void, spreadAround = true): Case {
  const level = new FakeLevel();
  setup(level);
  const random = new ScriptedRandom();
  const primed: { x: number; y: number; z: number }[] = [];
  const hooks: FireHooks = {
    setBlock: (x, y, z, state) => level.setBlockState(x, y, z, state),
    primeTnt: (x, y, z) => {
      level.setBlockState(x, y, z, AIR);
      primed.push({ x, y, z });
    },
    isRainingAt: () => level.raining,
    canSpreadFireAround: () => spreadAround,
    difficultyId: () => 2, // Difficulty.NORMAL.getId()
    isInfiniburn: (state) => {
      const name = mc.blockOf(state).name;
      return name === 'netherrack' || name === 'magma_block';
    },
    random,
  };
  const fire = new FireSystem(level as unknown as ClientLevel, mc, hooks);
  return { level, fire, random, primed };
}

const stateAt = (level: FakeLevel, x: number, y: number, z: number) => level.getBlockState(x, y, z);
const nameAt = (level: FakeLevel, x: number, y: number, z: number) =>
  stateAt(level, x, y, z) === AIR ? 'air' : mc.blockOf(stateAt(level, x, y, z)).name;
const propOf = (state: number, prop: string) => mc.getProp(state, prop);

/** Advances `now` by n rounds; the scheduled delay is 30 + nextInt(10), so acting on a
 *  policy-10=0 schedule needs at least 30 rounds per round of FireBlock.tick. */
const runTicks = (fire: FireSystem, n: number) => { for (let i = 0; i < n; i++) fire.tick(); };

// ---------------------------------------------------------------------------
// 1. Placement states (BaseFireBlock.getState / FireBlock.getStateForPlacement)

{
  const c = makeCase((l) => l.setBlockState(0, -1, 0, STONE));
  const s = c.fire.igniteState(0, 0, 0);
  check('1.1 fire on a sturdy floor: default state (age 0, no side props)',
    s === mc.stateOf('fire'), { got: s, want: mc.stateOf('fire') });

  const c2 = makeCase((l) => l.setBlockState(1, 0, 0, PLANKS));
  const s2 = c2.fire.igniteState(0, 0, 0);
  check('1.2 fire floating next to planks: east prop true, age 0',
    propOf(s2, 'east') === 'true' && propOf(s2, 'age') === '0',
    { east: propOf(s2, 'east'), age: propOf(s2, 'age') });

  const c3 = makeCase((l) => l.setBlockState(0, -1, 0, SOUL_SAND));
  const s3 = c3.fire.igniteState(0, 0, 0);
  check('1.3 soul sand below -> soul fire', mc.blockOf(s3).name === 'soul_fire',
    mc.blockOf(s3).name);
}

// ---------------------------------------------------------------------------
// 2. updateShape (onNeighborChanged): survival + side-prop recompute

{
  // 2.1 floating fire with no flammable neighbour is removed on any neighbour change
  const c = makeCase((l) => l.setBlockState(0, 0, 0, fireOf(0)));
  c.fire.onNeighborChanged(0, 1, 0);
  check('2.1 unsupported fire is removed by updateShape', nameAt(c.level, 0, 0, 0) === 'air');
}

{
  // 2.2 fire floating between planks (east) and leaves (west) survives losing the east one
  const level = new FakeLevel();
  level.setBlockState(1, 0, 0, PLANKS);
  level.setBlockState(-1, 0, 0, LEAVES);
  const fire = new FireSystem(level as unknown as ClientLevel, mc, {
    setBlock: (x, y, z, state) => level.setBlockState(x, y, z, state),
    primeTnt: () => {},
    isRainingAt: () => false,
    canSpreadFireAround: () => true,
    difficultyId: () => 2,
    isInfiniburn: () => false,
    random: new ScriptedRandom(),
  });
  level.setBlockState(0, 0, 0, fire.igniteState(0, 0, 0));
  const withProps = level.getBlockState(0, 0, 0);
  check('2.2a floating fire between flammable neighbours gets east/west props',
    propOf(withProps, 'east') === 'true' && propOf(withProps, 'west') === 'true',
    { east: propOf(withProps, 'east'), west: propOf(withProps, 'west') });
  level.setBlockState(1, 0, 0, STONE); // the planks turn to stone
  fire.onNeighborChanged(1, 0, 0);
  const after = level.getBlockState(0, 0, 0);
  check('2.2b after the east planks vanish the fire survives with east=false',
    mc.blockOf(after).name === 'fire' && propOf(after, 'east') === 'false'
      && propOf(after, 'west') === 'true',
    { east: propOf(after, 'east'), west: propOf(after, 'west') });
}

{
  // 2.3 waterlogged stairs are not flammable (getIgniteOdds waterlogged = 0)
  const level = new FakeLevel();
  level.setBlockState(1, 0, 0, mc.stateOf('oak_stairs', { waterlogged: 'true' }));
  const fire = new FireSystem(level as unknown as ClientLevel, mc, {
    setBlock: (x, y, z, state) => level.setBlockState(x, y, z, state),
    primeTnt: () => {},
    isRainingAt: () => false,
    canSpreadFireAround: () => true,
    difficultyId: () => 2,
    isInfiniburn: () => false,
    random: new ScriptedRandom(),
  });
  level.setBlockState(0, 0, 0, fireOf(0));
  fire.onNeighborChanged(1, 0, 0);
  check('2.3 waterlogged neighbours do not keep a floating fire alive',
    nameAt(level, 0, 0, 0) === 'air', nameAt(level, 0, 0, 0));
}

// ---------------------------------------------------------------------------
// 3. Scheduled tick delay: FireBlock.getFireTickDelay = 30 + nextInt(10)

{
  const c = makeCase((l) => l.setBlockState(0, -1, 0, STONE));
  c.random.policies.set(10, 3); // delay = 30 + 3 = 33
  c.fire.onFirePlaced(0, 0, 0);
  c.level.setBlockState(0, 0, 0, fireOf(0));
  for (let i = 0; i < 32; i++) c.fire.tick(); // now reaches 32 < 33
  const early = nameAt(c.level, 0, 0, 0);
  c.fire.tick(); // now = 33: the tick acts (age growth fallback -> +1 proves it ran)
  check('3.1 the scheduled tick waits 30 + nextInt(10) rounds before acting',
    early === 'fire' && propOf(stateAt(c.level, 0, 0, 0), 'age') === '1',
    { early, age: propOf(stateAt(c.level, 0, 0, 0), 'age') });
}

// ---------------------------------------------------------------------------
// 4. Age growth: newAge = min(15, age + nextInt(3) / 2)

{
  const c = makeCase((l) => l.setBlockState(0, -1, 0, PLANKS));
  c.level.setBlockState(0, 0, 0, fireOf(0));
  c.random.policies.set(10, 0); // schedule delay 30 (set before onFirePlaced)
  c.random.policies.set(3, 2); // nextInt(3)/2 = 1 -> age +1 per tick
  c.random.policies.set(300, 999999); // no burnout (side leaves chance)
  c.random.policies.set(250, 999999); // no burnout (below/above chance)
  c.random.policies.set(100, 999999); // no spread
  c.fire.onFirePlaced(0, 0, 0);
  runTicks(c.fire, 91); // FireBlock.tick rounds land at now = 30/60/90
  check('4.1 nextInt(3)=2 grows the fire age by 1 per tick',
    propOf(stateAt(c.level, 0, 0, 0), 'age') === '3',
    propOf(stateAt(c.level, 0, 0, 0), 'age'));
}

{
  const c = makeCase((l) => l.setBlockState(0, -1, 0, PLANKS));
  c.level.setBlockState(0, 0, 0, fireOf(0));
  c.random.policies.set(10, 0);
  c.random.policies.set(3, 1); // nextInt(3)/2 = 0 -> no growth
  c.random.policies.set(250, 999999);
  c.random.policies.set(100, 999999);
  c.fire.onFirePlaced(0, 0, 0);
  runTicks(c.fire, 61); // two FireBlock.tick rounds (now = 30/60)
  check('4.2 nextInt(3)=1 adds 0 (integer division)',
    propOf(stateAt(c.level, 0, 0, 0), 'age') === '0',
    propOf(stateAt(c.level, 0, 0, 0), 'age'));
}

// ---------------------------------------------------------------------------
// 5. No flammable neighbour: survives on sturdy floor while age <= 3, then dies

{
  const c = makeCase((l) => l.setBlockState(0, -1, 0, STONE));
  c.level.setBlockState(0, 0, 0, fireOf(0));
  c.random.policies.set(10, 0);
  c.random.policies.set(3, 2);
  c.fire.onFirePlaced(0, 0, 0);
  runTicks(c.fire, 91); // three rounds -> age 3
  check('5.1 age 3 on sturdy ground with no flammable neighbour survives',
    nameAt(c.level, 0, 0, 0) === 'fire' && propOf(stateAt(c.level, 0, 0, 0), 'age') === '3',
    propOf(stateAt(c.level, 0, 0, 0), 'age'));
  runTicks(c.fire, 30); // the fourth round (now = 120): age 3 -> 4, but the removal check
  // uses the pre-growth age (3 > 3 is false), so the fire survives this round
  check('5.2a age 4 on display while the removal roll still saw age 3',
    propOf(stateAt(c.level, 0, 0, 0), 'age') === '4',
    propOf(stateAt(c.level, 0, 0, 0), 'age'));
  runTicks(c.fire, 30); // the fifth round (now = 150): the check now sees age 4 > 3 -> removed
  check('5.2b age 4 with no flammable neighbour is removed', nameAt(c.level, 0, 0, 0) === 'air');
}

// ---------------------------------------------------------------------------
// 6. Burnout: replace with fire (nextInt(age+10) < 5 && not raining) / remove

{
  // leaves east: burn odds 60, chance 300 -> forced with nextInt(300)=0
  const c = makeCase((l) => l.setBlockState(0, -1, 0, PLANKS));
  c.level.setBlockState(0, 0, 0, fireOf(0));
  c.level.setBlockState(1, 0, 0, LEAVES);
  c.random.policies.set(10, 0); // schedule AND the age-0 replace roll (both nextInt(10))
  c.random.policies.set(3, 0); // no growth
  c.random.policies.set(300, 0); // east burnout: 0 < 60 -> burn
  c.random.policies.set(5, 0); // new age = min(0 + 0/4, 15) = 0
  c.random.policies.set(250, 999999); // no below/above burnout
  c.random.policies.set(100, 999999); // no spread
  c.fire.onFirePlaced(0, 0, 0);
  runTicks(c.fire, 31); // first FireBlock.tick round (now = 30)
  const east = stateAt(c.level, 1, 0, 0);
  check('6.1 burned-out leaf becomes fire with age min(age + nextInt(5)/4, 15)',
    mc.blockOf(east).name === 'fire' && propOf(east, 'age') === '0',
    { name: mc.blockOf(east).name, age: propOf(east, 'age') });
}

{
  // rain on the burnout position forces removal even with the replace roll < 5
  const c = makeCase((l) => l.setBlockState(0, -1, 0, PLANKS));
  c.level.raining = true;
  c.level.setBlockState(0, 0, 0, fireOf(0));
  c.level.setBlockState(1, 0, 0, LEAVES);
  c.random.policies.set(10, 0); // schedule AND replace roll: 0 < 5, but isRainingAt(east) -> removeBlock
  c.random.policies.set(3, 0);
  c.random.policies.set(300, 0); // east burnout triggers
  c.random.policies.set(250, 999999);
  c.random.policies.set(100, 999999);
  c.random.floats.push(1); // rain gate at the fire itself: 1 >= 0.2 -> survives
  c.fire.onFirePlaced(0, 0, 0);
  runTicks(c.fire, 31);
  check('6.2 a rain-wetted burnout target is removed instead of catching fire',
    nameAt(c.level, 1, 0, 0) === 'air' && nameAt(c.level, 0, 0, 0) === 'fire',
    { east: nameAt(c.level, 1, 0, 0), fire: nameAt(c.level, 0, 0, 0) });
}

// ---------------------------------------------------------------------------
// 7. TNT burnout: removal + TntBlock.prime

{
  const c = makeCase((l) => l.setBlockState(0, -1, 0, STONE));
  c.level.setBlockState(0, 0, 0, fireOf(0));
  c.level.setBlockState(-1, 0, 0, TNT); // burn odds 100: nextInt(300)=0 < 100 always
  c.random.policies.set(10, [0, 9]); // schedule 0; west replace roll 9 >= 5 -> removeBlock, no fire
  c.random.policies.set(3, 0);
  c.random.policies.set(300, 0); // west burnout triggers
  c.fire.onFirePlaced(0, 0, 0);
  runTicks(c.fire, 31);
  check('7.1 burned TNT is primed (block removed, PrimedTnt spawned)',
    nameAt(c.level, -1, 0, 0) === 'air' && c.primed.length === 1 && c.primed[0].x === -1,
    { primed: c.primed });
}

// ---------------------------------------------------------------------------
// 8. Spread: 3x6x3 cube, odds = (ignite + 40 + difficultyId * 7) / (age + 30)

{
  const c = makeCase((l) => l.setBlockState(0, -1, 0, PLANKS));
  c.level.setBlockState(0, 0, 0, fireOf(0));
  // the four empty cells beside the planks ((±1,-1,0),(0,-1,±1)) have igniteOdds = 5 ->
  // odds = (5+40+14)/30 = 1 -> nextInt(100)=0 <= 1 spreads with age nextInt(5)=4/4 -> +1.
  c.random.policies.set(10, 0);
  c.random.policies.set(3, 0);
  c.random.policies.set(250, 999999); // no below/above burnout (planks below stays)
  c.random.policies.set(100, 0); // every spread roll succeeds
  c.random.policies.set(5, 4); // spreadAge = min(0 + 4/4, 15) = 1
  c.fire.onFirePlaced(0, 0, 0);
  runTicks(c.fire, 31);
  const spread = [[1, -1, 0], [-1, -1, 0], [0, -1, 1], [0, -1, -1]].filter(
    ([x, y, z]) => mc.blockOf(stateAt(c.level, x, y, z)).name === 'fire');
  check('8.1 fire spreads into the empty cells beside the flammable block', spread.length === 4,
    spread);
  check('8.2 spread age = min(age + nextInt(5)/4, 15)',
    spread.length > 0 && spread.every(([x, y, z]) => propOf(stateAt(c.level, x, y, z), 'age') === '1'));

  const c2 = makeCase((l) => l.setBlockState(0, -1, 0, PLANKS));
  c2.level.setBlockState(0, 0, 0, fireOf(0));
  c2.random.policies.set(10, 0);
  c2.random.policies.set(3, 0);
  c2.random.policies.set(250, 999999);
  c2.random.policies.set(100, 999999); // every spread roll fails
  c2.fire.onFirePlaced(0, 0, 0);
  runTicks(c2.fire, 31);
  const fires = [[1, -1, 0], [-1, -1, 0], [0, -1, 1], [0, -1, -1]].filter(
    ([x, y, z]) => mc.blockOf(stateAt(c2.level, x, y, z)).name === 'fire');
  check('8.3 losing the spread roll leaves the neighbours untouched', fires.length === 0, fires);
}

// ---------------------------------------------------------------------------
// 9. Rain extinguish: nextFloat < 0.2 + age * 0.03 with isNearRain

{
  const c = makeCase((l) => l.setBlockState(0, -1, 0, STONE));
  c.level.raining = true;
  c.level.setBlockState(0, 0, 0, fireOf(0));
  c.random.policies.set(10, 0);
  c.random.floats.push(0); // 0 < 0.2 + 0*0.03 -> extinguished
  c.fire.onFirePlaced(0, 0, 0);
  runTicks(c.fire, 31);
  check('9.1 rain extinguishes a young fire', nameAt(c.level, 0, 0, 0) === 'air');

  const c2 = makeCase((l) => l.setBlockState(0, -1, 0, STONE));
  c2.level.raining = true;
  c2.level.setBlockState(0, 0, 0, fireOf(0));
  c2.random.policies.set(10, 0);
  c2.random.policies.set(3, 0);
  c2.random.floats.push(1); // 1 >= 0.2 -> survives this round
  c2.fire.onFirePlaced(0, 0, 0);
  runTicks(c2.fire, 31);
  check('9.2 a fire above the rain chance survives the round', nameAt(c2.level, 0, 0, 0) === 'fire');
}

// ---------------------------------------------------------------------------
// 10. Age-15 extinguish: age == 15 && nextInt(4) == 0 && below not flammable

{
  const mk = () => {
    const c = makeCase((l) => l.setBlockState(0, -1, 0, STONE));
    c.level.setBlockState(0, 0, 0, fireOf(15));
    c.level.setBlockState(1, 0, 0, LEAVES); // isValidFireLocation keeps the earlier branches alive
    c.random.policies.set(10, 0);
    c.random.policies.set(3, 0); // age stays 15
    c.fire.onFirePlaced(0, 0, 0);
    return c;
  };
  const c = mk();
  c.random.policies.set(4, 0); // nextInt(4)=0 -> remove
  runTicks(c.fire, 31);
  check('10.1 age-15 fire with a non-flammable floor extinguishes on nextInt(4)=0',
    nameAt(c.level, 0, 0, 0) === 'air');

  const c2 = mk();
  c2.random.policies.set(4, 3); // survives the roll
  c2.random.policies.set(300, 999999); // no east-leaf burnout
  c2.random.policies.set(100, 999999); // no spread beside the leaf
  runTicks(c2.fire, 31);
  check('10.2 age-15 fire survives the roll nextInt(4)=3', nameAt(c2.level, 0, 0, 0) === 'fire');
}

// ---------------------------------------------------------------------------
// 11. Infiniburn (netherrack): no rain extinguish, no age-15 extinguish

{
  const c = makeCase((l) => l.setBlockState(0, -1, 0, NETHERRACK));
  c.level.raining = true;
  c.level.setBlockState(0, 0, 0, fireOf(15));
  c.level.setBlockState(1, 0, 0, LEAVES);
  c.random.policies.set(10, 0);
  c.random.policies.set(3, 0);
  c.random.policies.set(4, 0); // would remove a normal fire (branch skipped: infiniBurn)
  c.random.policies.set(300, 999999); // no east-leaf burnout
  c.random.policies.set(100, 999999); // no spread
  c.random.floats.push(0); // the rain roll would extinguish a normal fire
  c.fire.onFirePlaced(0, 0, 0);
  runTicks(c.fire, 31);
  check('11.1 fire on netherrack ignores rain and the age-15 extinguish',
    nameAt(c.level, 0, 0, 0) === 'fire' && propOf(stateAt(c.level, 0, 0, 0), 'age') === '15',
    { name: nameAt(c.level, 0, 0, 0), age: propOf(stateAt(c.level, 0, 0, 0), 'age') });
}

// ---------------------------------------------------------------------------
// 12. canSpreadFireAround=false: the tick only reschedules

{
  const c = makeCase((l) => l.setBlockState(0, -1, 0, PLANKS), false);
  c.level.setBlockState(0, 0, 0, fireOf(0));
  c.random.policies.set(10, 0);
  c.fire.onFirePlaced(0, 0, 0);
  runTicks(c.fire, 35); // one FireBlock.tick round (now = 30), gated off
  check('12.1 FIRE_SPREAD_RADIUS_AROUND_PLAYER gate keeps the fire frozen',
    propOf(stateAt(c.level, 0, 0, 0), 'age') === '0'
      && nameAt(c.level, 1, -1, 0) === 'air');
}

// ---------------------------------------------------------------------------
// 13. Burnout chance per direction: sides 300, below/above 250

{
  const c = makeCase((l) => {
    l.setBlockState(0, -1, 0, LEAVES); // directly below the fire: chance 250
    l.setBlockState(0, 0, 0, fireOf(0));
    l.setBlockState(1, 0, 0, LEAVES); // east: chance 300
  });
  // burnout order in FireBlock.tick: east(300), west(300), below(250), above(250), north(300), south(300)
  c.random.policies.set(10, [0, 9, 9]); // 1 place schedule, 2 round schedule, 3 below replace roll -> 9 >= 5 -> removeBlock
  c.random.policies.set(3, 0);
  c.random.policies.set(300, 60); // east: nextInt(300)=60 >= 60 -> no burnout
  c.random.policies.set(250, 59); // below: nextInt(250)=59 < 60 -> burnout
  c.random.policies.set(100, 999999); // no spread
  c.fire.onFirePlaced(0, 0, 0);
  runTicks(c.fire, 31);
  check('13.1 below burns out at chance 250 while east survives at chance 300',
    nameAt(c.level, 0, -1, 0) === 'air' && nameAt(c.level, 1, 0, 0) === 'oak_leaves'
      && nameAt(c.level, 0, 0, 0) === 'fire',
    { below: nameAt(c.level, 0, -1, 0), east: nameAt(c.level, 1, 0, 0) });
}

console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
if (results.some((r) => !r.ok)) process.exit(1);
