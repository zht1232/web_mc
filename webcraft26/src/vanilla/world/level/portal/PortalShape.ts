// Port of net.minecraft.world.level.portal.PortalShape (frame detection) plus the parts of
// PortalForcer#createPortal the browser client needs. The vanilla server also searches a POI
// index for an existing exit portal; this client scans the chunks it currently has loaded and
// falls back to building a frame when none is found, which keeps the round trip functional
// without a server-side POI store.

import type { MinecraftData } from '../block/state/BlockState.js';
import type { LevelChunk } from '../chunk/LevelChunk.js';

export type PortalAxis = 'x' | 'z';

export interface PortalLevel {
  readonly mc: MinecraftData;
  readonly minY: number;
  readonly height: number;
  getBlockState(x: number, y: number, z: number): number;
  setBlockState(x: number, y: number, z: number, state: number): boolean;
  getHeight(x: number, z: number): number;
  chunks: Map<number, LevelChunk>;
}

export interface PortalShape {
  axis: PortalAxis;
  /** interior width (2..21) */
  width: number;
  /** interior height (3..21) */
  height: number;
  /** interior minimum corner */
  bottomLeft: { x: number; y: number; z: number };
  portalBlocks: number;
  valid(): boolean;
}

const MIN_WIDTH = 2;
const MAX_WIDTH = 21;
const MIN_HEIGHT = 3;
const MAX_HEIGHT = 21;

/** Direction vectors of the two horizontal axes; rightDir is vanilla's WEST / SOUTH. */
function rightVector(axis: PortalAxis): [number, number] {
  return axis === 'x' ? [-1, 0] : [0, 1];
}

function blockName(level: PortalLevel, x: number, y: number, z: number): string {
  const state = level.getBlockState(x, y, z);
  return state === 0 ? 'air' : level.mc.blockOf(state).name;
}

function isFrame(level: PortalLevel, x: number, y: number, z: number): boolean {
  return blockName(level, x, y, z) === 'obsidian';
}

/** PortalShape.isEmpty: air, fire or an existing portal block. */
function isEmpty(level: PortalLevel, x: number, y: number, z: number): boolean {
  const name = blockName(level, x, y, z);
  return name === 'air' || name === 'fire' || name === 'soul_fire' || name === 'nether_portal';
}

function distanceUntilEdgeAboveFrame(
  level: PortalLevel, x: number, y: number, z: number, dx: number, dz: number,
): number {
  for (let width = 0; width <= MAX_WIDTH; width++) {
    const px = x + dx * width;
    const pz = z + dz * width;
    if (!isEmpty(level, px, y, pz)) {
      if (isFrame(level, px, y, pz)) return width;
      break;
    }
    if (!isFrame(level, px, y - 1, pz)) break;
  }
  return 0;
}

function calculateBottomLeft(
  level: PortalLevel, x: number, y: number, z: number, dx: number, dz: number,
): { x: number; y: number; z: number } | null {
  const minY = Math.max(level.minY, y - MAX_HEIGHT);
  let py = y;
  while (py > minY && isEmpty(level, x, py - 1, z)) py--;
  const edge = distanceUntilEdgeAboveFrame(level, x, py, z, -dx, -dz) - 1;
  if (edge < 0) return null;
  return { x: x - dx * edge, y: py, z: z - dz * edge };
}

function calculateHeight(
  level: PortalLevel,
  bottomLeft: { x: number; y: number; z: number },
  width: number, dx: number, dz: number,
): { height: number; portalBlocks: number } {
  let portalBlocks = 0;
  let height = 0;
  outer: for (; height < MAX_HEIGHT; height++) {
    const leftX = bottomLeft.x - dx;
    const leftZ = bottomLeft.z - dz;
    if (!isFrame(level, leftX, bottomLeft.y + height, leftZ)) break;
    const rightX = bottomLeft.x + dx * width;
    const rightZ = bottomLeft.z + dz * width;
    if (!isFrame(level, rightX, bottomLeft.y + height, rightZ)) break;
    for (let i = 0; i < width; i++) {
      const bx = bottomLeft.x + dx * i;
      const bz = bottomLeft.z + dz * i;
      if (!isEmpty(level, bx, bottomLeft.y + height, bz)) break outer;
      if (blockName(level, bx, bottomLeft.y + height, bz) === 'nether_portal') portalBlocks++;
    }
  }
  if (height < MIN_HEIGHT || height > MAX_HEIGHT) return { height: 0, portalBlocks };
  // hasTopFrame
  for (let i = 0; i < width; i++) {
    if (!isFrame(level, bottomLeft.x + dx * i, bottomLeft.y + height, bottomLeft.z + dz * i)) {
      return { height: 0, portalBlocks };
    }
  }
  return { height, portalBlocks };
}

function findAnyShape(level: PortalLevel, x: number, y: number, z: number, axis: PortalAxis): PortalShape {
  const [dx, dz] = rightVector(axis);
  const bottomLeft = calculateBottomLeft(level, x, y, z, dx, dz);
  const make = (bl: { x: number; y: number; z: number }, width: number, height: number, portalBlocks: number): PortalShape => ({
    axis,
    width,
    height,
    bottomLeft: bl,
    portalBlocks,
    valid: () => width >= MIN_WIDTH && width <= MAX_WIDTH && height >= MIN_HEIGHT && height <= MAX_HEIGHT,
  });
  if (!bottomLeft) return make({ x, y, z }, 0, 0, 0);
  const width = distanceUntilEdgeAboveFrame(level, bottomLeft.x, bottomLeft.y, bottomLeft.z, dx, dz);
  if (width < MIN_WIDTH || width > MAX_WIDTH) return make(bottomLeft, 0, 0, 0);
  const { height, portalBlocks } = calculateHeight(level, bottomLeft, width, dx, dz);
  return make(bottomLeft, width, height, portalBlocks);
}

/** PortalShape.findEmptyPortalShape: a valid frame with no portal blocks yet. */
export function findEmptyPortalShape(
  level: PortalLevel, x: number, y: number, z: number, preferredAxis: PortalAxis,
): PortalShape | null {
  const test = (axis: PortalAxis): PortalShape | null => {
    const shape = findAnyShape(level, x, y, z, axis);
    return shape.valid() && shape.portalBlocks === 0 ? shape : null;
  };
  return test(preferredAxis) ?? test(preferredAxis === 'x' ? 'z' : 'x');
}

/** PortalShape#createPortalBlocks. */
export function createPortalBlocks(level: PortalLevel, shape: PortalShape): boolean {
  if (!shape.valid()) return false;
  const [dx, dz] = rightVector(shape.axis);
  const state = level.mc.stateOf('nether_portal', { axis: shape.axis });
  for (let h = 0; h < shape.height; h++) {
    for (let w = 0; w < shape.width; w++) {
      level.setBlockState(
        shape.bottomLeft.x + dx * w,
        shape.bottomLeft.y + h,
        shape.bottomLeft.z + dz * w,
        state,
      );
    }
  }
  return true;
}

// ---------------------------------------------------------------- destination search

export interface FoundPortal {
  x: number;
  y: number;
  z: number;
  axis: PortalAxis;
}

/**
 * PortalForcer#findClosestPortalPosition without a POI store: walk the loaded chunks around
 * `center` and return the nearest nether_portal block. Only loaded chunks are searched, so a
 * fresh destination simply returns null and the caller builds a frame.
 */
export function findClosestPortal(
  level: PortalLevel, centerX: number, centerY: number, centerZ: number, radius: number,
): FoundPortal | null {
  const minChunkX = (centerX - radius) >> 4;
  const maxChunkX = (centerX + radius) >> 4;
  const minChunkZ = (centerZ - radius) >> 4;
  const maxChunkZ = (centerZ + radius) >> 4;
  let best: FoundPortal | null = null;
  let bestDist = Infinity;
  const radiusSq = radius * radius;

  for (const chunk of level.chunks.values()) {
    if (chunk.x < minChunkX || chunk.x > maxChunkX || chunk.z < minChunkZ || chunk.z > maxChunkZ) continue;
    for (const section of chunk.sections) {
      if (!section) continue;
      section.states.forEach((i, state) => {
        if (state === 0 || blockNameOf(level, state) !== 'nether_portal') return;
        const lx = i & 15;
        const y = section.sectionY * 16 + ((i >> 8) & 15);
        const lz = (i >> 4) & 15;
        const wx = chunk.x * 16 + lx;
        const wz = chunk.z * 16 + lz;
        const d = (wx - centerX) ** 2 + (y - centerY) ** 2 + (wz - centerZ) ** 2;
        if (d > radiusSq || d >= bestDist) return;
        bestDist = d;
        const axis = (level.mc.getProp(state, 'axis') ?? 'x') as PortalAxis;
        best = { x: wx, y, z: wz, axis };
      });
    }
  }
  return best;
}

function blockNameOf(level: PortalLevel, state: number): string {
  return level.mc.blockOf(state).name;
}

/**
 * Simplified PortalForcer#createPortal: finds a floor near `origin`, clears a 2x3 pocket and
 * builds the obsidian frame. Returns the interior bottom-left corner.
 */
export function createPortal(
  level: PortalLevel, originX: number, originY: number, originZ: number, axis: PortalAxis,
): FoundPortal | null {
  const dx = axis === 'x' ? 1 : 0;
  const dz = axis === 'z' ? 1 : 0;
  const maxY = level.minY + level.height - 1;

  const canReplace = (x: number, y: number, z: number): boolean => {
    const name = blockName(level, x, y, z);
    return name === 'air' || name === 'netherrack' || name === 'soul_sand'
      || name === 'soul_soil' || name === 'basalt' || name === 'blackstone' || name === 'gravel'
      || name === 'magma_block';
  };
  const isSolidFloor = (x: number, y: number, z: number): boolean => {
    const state = level.getBlockState(x, y, z);
    return state !== 0 && !level.mc.isAir(state) && !level.mc.hasFluid(state)
      && level.mc.collision(state).length > 0;
  };

  // Spiral (vanilla radius 16) for the closest column that can host the 2x3 pocket.
  for (let r = 0; r <= 16; r++) {
    for (let oz = -r; oz <= r; oz++) {
      for (let ox = -r; ox <= r; ox++) {
        if (Math.max(Math.abs(ox), Math.abs(oz)) !== r) continue;
        const x = originX + ox;
        const z = originZ + oz;
        const top = Math.min(maxY - 4, Math.max(level.getHeight(x, z) + 4, originY + 8));
        for (let y = top; y >= level.minY + 1; y--) {
          if (!isSolidFloor(x, y - 1, z)) continue;
          let room = true;
          for (let h = 0; h < 3 && room; h++) {
            for (let w = 0; w < 2; w++) {
              if (!canReplace(x + dx * w, y + h, z + dz * w)) { room = false; break; }
            }
          }
          if (!room) continue;
          // frame around the interior: 4 wide x 5 high shell
          const obsidian = level.mc.stateOf('obsidian');
          for (let w = -1; w <= 2; w++) {
            for (let h = -1; h <= 3; h++) {
              if (!(w === -1 || w === 2 || h === -1 || h === 3)) continue;
              level.setBlockState(x + dx * w, y + h, z + dz * w, obsidian);
            }
          }
          const portal = level.mc.stateOf('nether_portal', { axis });
          for (let w = 0; w < 2; w++) {
            for (let h = 0; h < 3; h++) {
              level.setBlockState(x + dx * w, y + h, z + dz * w, portal);
            }
          }
          return { x, y, z, axis };
        }
      }
    }
  }
  return null;
}
