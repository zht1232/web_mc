import { LevelChunk } from '../../src/vanilla/world/level/chunk/LevelChunk.ts';
import { LightEngine } from '../../src/vanilla/world/level/lighting/LightEngine.ts';
import { ParticlePool } from '../../src/client/particle/Particle.ts';
import { ScreenManager } from '../../src/client/gui/ScreenManager.ts';
import { ToastManager } from '../../src/client/gui/components/ToastManager.ts';

// Same opaque column in mirrored positions, with or without the height shortcut.
function sky(x, shortcut) {
  const mc = { isAir: s => !s, propagatesSky: s => !s, dampOf: s => s ? 15 : 0, lightOf: () => 0 };
  const chunk = new LevelChunk(0, 0, 0, 32, mc);
  for (let i = 0; i < 16; i++) for (let z = 0; z < 16; z++) chunk.setBlockState(i, 0, z, 1);
  chunk.setBlockState(x, 24, 8, 1);
  if (!shortcut) chunk.surfaceHeight.fill(-1);
  const engine = new LightEngine({ mc, minY: 0, height: 32, getChunk: (a,b) => !a && !b ? chunk : undefined });
  engine.lightChunk(chunk);
  return [engine.getSkyLight(x, 24, 8), engine.getSkyLight(x, 23, 8)];
}

// Run the real frame scheduler and queue; replace only canvas drawing and the clock.
function elapsed(menu, step) {
  const toasts = new ToastManager();
  toasts.addText('probe');
  toasts.render = () => {};
  const manager = Object.assign(Object.create(ScreenManager.prototype), {
    lastFrameTime: 100, tickAccum: 0, toasts, canvas: {}, deps: {}, ensureLogicalSize() {},
    ctx: { setTransform() {} }, _current: menu ? { preserveHud: true, tick() {}, render() {} } : null,
  });
  const clock = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  try {
    let time = 100;
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => time } });
    while (time < 1100) { time += step; manager.render(0); }
    return toasts.active[0].elapsed;
  } finally { Object.defineProperty(globalThis, 'performance', clock); }
}

export function probes() {
  const pool = new ParticlePool();
  const spec = { type: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, lifetime: 4, frameCount: 4 };
  const slot = pool.add(spec);
  const span = pool.slotCount;
  const frames = [];
  for (let i = 0; i < 4; i++) { frames.push(pool.frame[slot]); pool.tick(); }
  return [
    ['LIGHT-001', [sky(7,true), sky(8,true), sky(7,false)].flat(), [0,14,0,14,0,14]],
    ['UI-001', [elapsed(false,10), elapsed(false,40), elapsed(true,10)], [1000,1000,1000]],
    ['PART-001', [span], [1]],
    ['ANIM-001', [...frames, pool.count], [0,1,2,3,0]],
  ].map(([id, actual, expected]) => ({ id, actual, expected, pass: JSON.stringify(actual) === JSON.stringify(expected) }));
}
