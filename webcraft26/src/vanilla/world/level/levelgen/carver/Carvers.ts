// Port of net.minecraft.world.level.levelgen.carver.* for the overworld:
//   WorldCarver   - carveEllipsoid / carveBlock / canReach
//   CaveWorldCarver  - blob rooms + branching tunnels ("cave" / "cave_extra_underground")
//   CanyonWorldCarver - long ravines ("canyon")
//
// 1.18+ "cheese" and "spaghetti" caves already come from the noise router (cave_cheese /
// cave_layer / cave_entrance are density functions in worldgen.json); these carvers add the
// tunnel/ravine overhangs on top of that, exactly like NoiseBasedChunkGenerator.applyCarvers.
//
// Carvers run AFTER the surface pass (vanilla ChunkStatus order: surface -> carvers) and before
// structures/features. carveEllipsoid protects the top 7 blocks of the world, so the surface
// (and therefore WORLD_SURFACE_WG and structure anchoring) is never changed by carving.

import type { MinecraftData } from '../../block/state/BlockState.js';
import type { LevelChunk } from '../../chunk/LevelChunk.js';
import { LegacyRandomSource } from '../../../../core/Random.js';
import type { Aquifer } from '../aquifer/Aquifer.js';
import type { NoiseChunk } from '../density/NoiseChunk.js';
import { SinglePointContext } from '../density/DensityFunction.js';
import type { ChunkBlockAccess } from '../ChunkBlockAccess.js';
import { sampleHeight } from '../feature/features/shared.js';

const MASK64 = (1n << 64n) - 1n;

export interface ConfiguredCarverJson {
  type: string;
  config: CarverConfigJson;
}

export interface CarverConfigJson {
  probability?: number;
  y?: unknown;
  yScale?: unknown;
  lava_level?: unknown;
  replaceable?: string;
  horizontal_radius_multiplier?: unknown;
  vertical_radius_multiplier?: unknown;
  floor_level?: unknown;
  vertical_rotation?: unknown;
  shape?: {
    distance_factor?: unknown;
    thickness?: unknown;
    width_smoothness?: number;
    horizontal_radius_factor?: unknown;
    vertical_radius_default_factor?: number;
    vertical_radius_center_factor?: number;
  };
}

export interface CarveChunkStats {
  carvedBlocks: number;
  caveCarved: number;
  canyonCarved: number;
  netherCaveCarved: number;
  fluidBlocks: number;
  lavaBlocks: number;
  /** Highest y touched by a carver (the top 7 blocks must never be carved). */
  maxCarvedY: number;
}

type CarverRandom = {
  nextInt(bound?: number): number;
  nextLong(): bigint;
  nextFloat(): number;
  nextDouble(): number;
  nextBoolean(): boolean;
};

/** Port of WorldgenRandom.setLargeFeatureSeed on the legacy LCG. */
function setLargeFeatureSeed(random: LegacyRandomSource, seed: bigint, chunkX: number, chunkZ: number): void {
  random.setSeed(BigInt.asUintN(64, seed));
  const xScale = random.nextLong();
  const zScale = random.nextLong();
  const mx = BigInt.asUintN(64, BigInt(chunkX) * xScale);
  const mz = BigInt.asUintN(64, BigInt(chunkZ) * zScale);
  random.setSeed((mx ^ mz ^ BigInt.asUintN(64, seed)) & MASK64);
}

function resolveAnchor(anchor: unknown, minY: number, maxY: number): number {
  if (typeof anchor === 'number') return anchor;
  if (!anchor || typeof anchor !== 'object') return minY;
  const a = anchor as { absolute?: number; above_bottom?: number; below_top?: number };
  if (a.absolute !== undefined) return a.absolute | 0;
  if (a.above_bottom !== undefined) return minY + (a.above_bottom | 0);
  if (a.below_top !== undefined) return maxY - (a.below_top | 0);
  return minY;
}

/** FloatProviders: constant / uniform / trapezoid (the providers used by the carver configs). */
function sampleFloat(provider: unknown, random: CarverRandom): number {
  if (typeof provider === 'number') return provider;
  if (!provider || typeof provider !== 'object') return 0;
  const p = provider as { type?: string; value?: number; min_inclusive?: number; max_exclusive?: number; min?: number; max?: number; plateau?: number };
  switch (p.type) {
    case 'minecraft:constant': return p.value ?? 0;
    case 'minecraft:uniform': {
      const min = p.min_inclusive ?? 0;
      return min + random.nextFloat() * ((p.max_exclusive ?? min) - min);
    }
    case 'minecraft:trapezoid': {
      const min = p.min ?? 0;
      const range = (p.max ?? min) - min;
      const plateauStart = (range - (p.plateau ?? 0)) / 2;
      const plateauEnd = range - plateauStart;
      return min + random.nextFloat() * plateauEnd + random.nextFloat() * plateauStart;
    }
    default: return 0;
  }
}

/** CarvingMask: bit per (local x, world y, local z), shared by every carver of a chunk. */
class CarvingMask {
  private readonly bits: Uint8Array;

  constructor(
    readonly chunkX: number,
    readonly chunkZ: number,
    private readonly minY: number,
    private readonly height: number,
  ) {
    this.bits = new Uint8Array(16 * height * 16);
  }

  private index(x: number, y: number, z: number): number {
    return ((y - this.minY) * 16 + z) * 16 + x;
  }

  get(x: number, y: number, z: number): boolean {
    const i = this.index(x, y, z);
    return i >= 0 && i < this.bits.length && this.bits[i] !== 0;
  }

  set(x: number, y: number, z: number): void {
    const i = this.index(x, y, z);
    if (i >= 0 && i < this.bits.length) this.bits[i] = 1;
  }
}

/** CarvingContext: the slice of the vanilla context the two carvers read. */
export interface CarvingContext {
  readonly minGenY: number;
  readonly genDepth: number;
  readonly aquifer: Aquifer;
  readonly access: ChunkBlockAccess;
  readonly chunkForCarving: LevelChunk;
  readonly air: number;
  readonly water: number;
  readonly lava: number;
  readonly blockName: (state: number) => string;
  readonly replaceable: Set<string>;
  /** SurfaceSystem.topMaterial (grass/mycelium exposed by carving). */
  readonly topMaterial: (x: number, y: number, z: number, underFluid: boolean) => number | null;
}

type SkipChecker = (xd: number, yd: number, zd: number, y: number) => boolean;
type CarveBlockFn = (x: number, y: number, z: number, hasGrass: boolean) => boolean;

interface Carver<C extends CarverConfigJson> {
  readonly type: string;
  isStart(config: C, random: CarverRandom, ctx: CarvingContext): boolean;
  carve(
    ctx: CarvingContext, config: C, random: CarverRandom,
    sourceChunkX: number, sourceChunkZ: number, mask: CarvingMask, stats: CarveChunkStats,
  ): boolean;
}

// ---------------------------------------------------------------------------
// WorldCarver base algorithms
// ---------------------------------------------------------------------------

/** WorldCarver.carveEllipsoid. */
function carveEllipsoid(
  ctx: CarvingContext, chunk: LevelChunk, mask: CarvingMask,
  x: number, y: number, z: number,
  horizontalRadius: number, verticalRadius: number,
  skipChecker: SkipChecker, carveAt: CarveBlockFn,
): boolean {
  const centerX = chunk.x * 16 + 8;
  const centerZ = chunk.z * 16 + 8;
  const maxDelta = 16 + horizontalRadius * 2;
  if (Math.abs(x - centerX) > maxDelta || Math.abs(z - centerZ) > maxDelta) return false;

  const chunkMinX = chunk.x * 16;
  const chunkMinZ = chunk.z * 16;
  const minXIndex = Math.max(Math.floor(x - horizontalRadius) - chunkMinX - 1, 0);
  const maxXIndex = Math.min(Math.floor(x + horizontalRadius) - chunkMinX, 15);
  const minY = Math.max(Math.floor(y - verticalRadius) - 1, ctx.minGenY + 1);
  const maxY = Math.min(Math.floor(y + verticalRadius) + 1, ctx.minGenY + ctx.genDepth - 1 - 7);
  const minZIndex = Math.max(Math.floor(z - horizontalRadius) - chunkMinZ - 1, 0);
  const maxZIndex = Math.min(Math.floor(z + horizontalRadius) - chunkMinZ, 15);

  let carved = false;
  for (let xIndex = minXIndex; xIndex <= maxXIndex; xIndex++) {
    const worldX = chunkMinX + xIndex;
    const xd = (worldX + 0.5 - x) / horizontalRadius;
    for (let zIndex = minZIndex; zIndex <= maxZIndex; zIndex++) {
      const worldZ = chunkMinZ + zIndex;
      const zd = (worldZ + 0.5 - z) / horizontalRadius;
      if (xd * xd + zd * zd >= 1) continue;

      let hasGrass = false;
      for (let worldY = maxY; worldY > minY; worldY--) {
        const yd = (worldY - 0.5 - y) / verticalRadius;
        if (skipChecker(xd, yd, zd, worldY)) continue;
        if (mask.get(xIndex, worldY, zIndex)) continue;
        mask.set(xIndex, worldY, zIndex);
        const before = ctx.blockName(ctx.access.get(worldX, worldY, worldZ));
        if (before === 'grass_block' || before === 'mycelium') hasGrass = true;
        carved = carveAt(worldX, worldY, worldZ, hasGrass) || carved;
      }
    }
  }
  return carved;
}

/** WorldCarver.carveBlock. */
function carveBlockDefault(
  ctx: CarvingContext, config: CarverConfigJson,
  x: number, y: number, z: number,
  stats: CarveChunkStats, hasGrass: boolean,
): boolean {
  const state = ctx.access.get(x, y, z);
  const name = ctx.blockName(state);
  if (!ctx.replaceable.has(name)) return false;

  const lavaLevel = resolveAnchor(config.lava_level, ctx.minGenY, ctx.minGenY + ctx.genDepth - 1);
  let carvedState: number | null;
  if (y <= lavaLevel) {
    carvedState = ctx.lava;
  } else {
    carvedState = ctx.aquifer.computeSubstance(new SinglePointContext(x, y, z), 0);
  }
  if (carvedState === null) return false;

  ctx.access.set(x, y, z, carvedState);
  stats.carvedBlocks++;
  if (y > stats.maxCarvedY) stats.maxCarvedY = y;
  if (carvedState === ctx.water) stats.fluidBlocks++;
  else if (carvedState === ctx.lava) stats.lavaBlocks++;

  if (hasGrass) {
    const belowY = y - 1;
    if (ctx.blockName(ctx.access.get(x, belowY, z)) === 'dirt') {
      const underFluid = carvedState === ctx.water || carvedState === ctx.lava;
      const top = ctx.topMaterial(x, belowY, z, underFluid);
      if (top !== null) ctx.access.set(x, belowY, z, top);
    }
  }
  return true;
}

/** WorldCarver.canReach. */
function canReach(chunkX: number, chunkZ: number, x: number, z: number, step: number, totalSteps: number, thickness: number): boolean {
  const xd = x - (chunkX * 16 + 8);
  const zd = z - (chunkZ * 16 + 8);
  const remaining = totalSteps - step;
  const rr = thickness + 2 + 16;
  return xd * xd + zd * zd - remaining * remaining <= rr * rr;
}

// ---------------------------------------------------------------------------
// CaveWorldCarver
// ---------------------------------------------------------------------------

class CaveWorldCarver implements Carver<CarverConfigJson> {
  readonly type: string = 'minecraft:cave';

  isStart(config: CarverConfigJson, random: CarverRandom): boolean {
    return random.nextFloat() <= (config.probability ?? 0);
  }

  /** CaveWorldCarver.getCaveBound */
  protected caveBound(): number { return 15; }

  /** CaveWorldCarver.getThickness (the 1/10 widening is part of the base carver). */
  protected getThickness(random: CarverRandom): number {
    let thickness = random.nextFloat() * 2 + random.nextFloat();
    if (random.nextInt(10) === 0) thickness *= random.nextFloat() * random.nextFloat() * 3 + 1;
    return thickness;
  }

  /** CaveWorldCarver.getYScale */
  protected getYScale(): number { return 1.0; }

  /** WorldCarver.carveBlock; nether_cave overrides this to place lava/air by absolute height. */
  protected carveBlock(
    ctx: CarvingContext, config: CarverConfigJson,
    x: number, y: number, z: number,
    stats: CarveChunkStats, hasGrass: boolean,
  ): boolean {
    return carveBlockDefault(ctx, config, x, y, z, stats, hasGrass);
  }

  private carveClosure(ctx: CarvingContext, config: CarverConfigJson, stats: CarveChunkStats): CarveBlockFn {
    return (x, y, z, hasGrass) => this.carveBlock(ctx, config, x, y, z, stats, hasGrass);
  }

  carve(
    ctx: CarvingContext, config: CarverConfigJson, random: CarverRandom,
    sourceChunkX: number, sourceChunkZ: number, mask: CarvingMask, stats: CarveChunkStats,
  ): boolean {
    const maxDistance = (4 * 2 - 1) * 16;
    const caveCount = random.nextInt(random.nextInt(random.nextInt(this.caveBound()) + 1) + 1);
    const carveAt = this.carveClosure(ctx, config, stats);

    for (let cave = 0; cave < caveCount; cave++) {
      const x = sourceChunkX * 16 + random.nextInt(16);
      const y = sampleHeight({ minY: ctx.minGenY, maxY: ctx.minGenY + ctx.genDepth - 1 } as never, config.y as never, random as never);
      const z = sourceChunkZ * 16 + random.nextInt(16);
      const horizontalRadiusMultiplier = sampleFloat(config.horizontal_radius_multiplier, random);
      const verticalRadiusMultiplier = sampleFloat(config.vertical_radius_multiplier, random);
      const floorLevel = sampleFloat(config.floor_level, random);
      const skip: SkipChecker = (_xd, yd, zd, _y) => yd <= floorLevel || _xd * _xd + yd * yd + zd * zd >= 1;

      let tunnels = 1;
      if (random.nextInt(4) === 0) {
        const yScale = sampleFloat(config.yScale, random);
        const thickness = 1 + random.nextFloat() * 6;
        const horizontalRadius = 1.5 + Math.sin(Math.PI / 2) * thickness;
        carveEllipsoid(ctx, ctx.chunkForCarving, mask,
          x + 1, y, z, horizontalRadius, horizontalRadius * yScale, skip, carveAt);
        tunnels += random.nextInt(4);
      }

      for (let i = 0; i < tunnels; i++) {
        const horizontalRotation = random.nextFloat() * Math.PI * 2;
        const verticalRotation = (random.nextFloat() - 0.5) / 4;
        const thickness = this.getThickness(random);
        const distance = maxDistance - random.nextInt(Math.floor(maxDistance / 4));
        this.createTunnel(ctx, config, random.nextLong(), x, y, z,
          horizontalRadiusMultiplier, verticalRadiusMultiplier, thickness,
          horizontalRotation, verticalRotation, 0, distance, this.getYScale(),
          mask, skip, stats);
      }
    }
    return true;
  }

  private createTunnel(
    ctx: CarvingContext, config: CarverConfigJson, tunnelSeed: bigint,
    startX: number, startY: number, startZ: number,
    horizontalRadiusMultiplier: number, verticalRadiusMultiplier: number,
    thickness: number, horizontalRotation: number, verticalRotation: number,
    step: number, dist: number, yScale: number,
    mask: CarvingMask, skip: SkipChecker, stats: CarveChunkStats,
  ): void {
    const random = new LegacyRandomSource(tunnelSeed);
    const splitPoint = random.nextInt(Math.floor(dist / 2)) + Math.floor(dist / 4);
    const steep = random.nextInt(6) === 0;
    const carveAt = this.carveClosure(ctx, config, stats);
    let yRota = 0;
    let xRota = 0;
    let x = startX, y = startY, z = startZ;
    let hRota = horizontalRotation;
    let vRota = verticalRotation;

    for (let currentStep = step; currentStep < dist; currentStep++) {
      const horizontalRadius = 1.5 + Math.sin(Math.PI * currentStep / dist) * thickness;
      const verticalRadius = horizontalRadius * yScale;
      const cosX = Math.cos(vRota);
      x += Math.cos(hRota) * cosX;
      y += Math.sin(vRota);
      z += Math.sin(hRota) * cosX;
      vRota *= steep ? 0.92 : 0.7;
      vRota += xRota * 0.1;
      hRota += yRota * 0.1;
      xRota *= 0.9;
      yRota *= 0.75;
      xRota += (random.nextFloat() - random.nextFloat()) * random.nextFloat() * 2;
      yRota += (random.nextFloat() - random.nextFloat()) * random.nextFloat() * 4;

      if (currentStep === splitPoint && thickness > 1) {
        for (const dir of [-1, 1]) {
          this.createTunnel(ctx, config, random.nextLong(), x, y, z,
            horizontalRadiusMultiplier, verticalRadiusMultiplier,
            random.nextFloat() * 0.5 + 0.5,
            hRota + dir * Math.PI / 2, vRota / 3,
            currentStep, dist, 1, mask, skip, stats);
        }
        return;
      }

      if (random.nextInt(4) !== 0) {
        if (!canReach(ctx.chunkForCarving.x, ctx.chunkForCarving.z, x, z, currentStep, dist, thickness)) return;
        carveEllipsoid(ctx, ctx.chunkForCarving, mask,
          x, y, z, horizontalRadius * horizontalRadiusMultiplier, verticalRadius * verticalRadiusMultiplier, skip, carveAt);
      }
    }
  }
}

/**
 * NetherWorldCarver: the nether variant of the cave carver. It widens/talls the tunnels, caps the
 * lava at minGenY+31 instead of using the aquifer, and replaces the nether-specific block tag.
 */
class NetherCaveWorldCarver extends CaveWorldCarver {
  readonly type: string = 'minecraft:nether_cave';

  protected caveBound(): number { return 10; }

  protected getThickness(random: CarverRandom): number {
    return (random.nextFloat() * 2 + random.nextFloat()) * 2;
  }

  protected getYScale(): number { return 5.0; }

  protected carveBlock(
    ctx: CarvingContext, _config: CarverConfigJson,
    x: number, y: number, z: number,
    stats: CarveChunkStats, _hasGrass: boolean,
  ): boolean {
    if (!ctx.replaceable.has(ctx.blockName(ctx.access.get(x, y, z)))) return false;
    const carvedState = y <= ctx.minGenY + 31 ? ctx.lava : ctx.air;
    ctx.access.set(x, y, z, carvedState);
    stats.carvedBlocks++;
    if (y > stats.maxCarvedY) stats.maxCarvedY = y;
    if (carvedState === ctx.lava) stats.lavaBlocks++;
    return true;
  }
}

// ---------------------------------------------------------------------------
// CanyonWorldCarver
// ---------------------------------------------------------------------------

class CanyonWorldCarver implements Carver<CarverConfigJson> {
  readonly type = 'minecraft:canyon';

  isStart(config: CarverConfigJson, random: CarverRandom): boolean {
    return random.nextFloat() <= (config.probability ?? 0);
  }

  carve(
    ctx: CarvingContext, config: CarverConfigJson, random: CarverRandom,
    sourceChunkX: number, sourceChunkZ: number, mask: CarvingMask, stats: CarveChunkStats,
  ): boolean {
    const maxDistance = (4 * 2 - 1) * 16;
    const x = sourceChunkX * 16 + random.nextInt(16);
    const y = Math.floor(sampleHeight({ minY: ctx.minGenY, maxY: ctx.minGenY + ctx.genDepth - 1 } as never, config.y as never, random as never));
    const z = sourceChunkZ * 16 + random.nextInt(16);
    const horizontalRotation = random.nextFloat() * Math.PI * 2;
    const verticalRotation = sampleFloat(config.vertical_rotation, random);
    const yScale = sampleFloat(config.yScale, random);
    const shape = config.shape ?? {};
    const thickness = sampleFloat(shape.thickness, random);
    const distance = Math.floor(maxDistance * sampleFloat(shape.distance_factor, random));
    this.doCarve(ctx, config, random.nextLong(), x, y, z, thickness,
      horizontalRotation, verticalRotation, 0, distance, yScale, mask, stats);
    return true;
  }

  private doCarve(
    ctx: CarvingContext, config: CarverConfigJson, tunnelSeed: bigint,
    startX: number, startY: number, startZ: number, thickness: number,
    horizontalRotation: number, verticalRotation: number,
    step: number, distance: number, yScale: number,
    mask: CarvingMask, stats: CarveChunkStats,
  ): void {
    const random = new LegacyRandomSource(tunnelSeed);
    const widthFactors = this.initWidthFactors(ctx, config, random);
    let yRota = 0;
    let xRota = 0;
    let x = startX, y = startY, z = startZ;
    let hRota = horizontalRotation;
    let vRota = verticalRotation;
    const shape = config.shape ?? {};

    for (let currentStep = step; currentStep < distance; currentStep++) {
      let horizontalRadius = 1.5 + Math.sin(currentStep * Math.PI / distance) * thickness;
      let verticalRadius = horizontalRadius * yScale;
      horizontalRadius *= sampleFloat(shape.horizontal_radius_factor, random);
      const verticalMultiplier = 1 - Math.abs(0.5 - currentStep / distance) * 2;
      const factor = (shape.vertical_radius_default_factor ?? 1)
        + (shape.vertical_radius_center_factor ?? 0) * verticalMultiplier;
      verticalRadius = factor * verticalRadius * (0.75 + random.nextFloat() * 0.25);

      const xc = Math.cos(vRota);
      const xs = Math.sin(vRota);
      x += Math.cos(hRota) * xc;
      y += xs;
      z += Math.sin(hRota) * xc;
      vRota *= 0.7;
      vRota += xRota * 0.05;
      hRota += yRota * 0.05;
      xRota *= 0.8;
      yRota *= 0.5;
      xRota += (random.nextFloat() - random.nextFloat()) * random.nextFloat() * 2;
      yRota += (random.nextFloat() - random.nextFloat()) * random.nextFloat() * 4;

      if (random.nextInt(4) !== 0) {
        if (!canReach(ctx.chunkForCarving.x, ctx.chunkForCarving.z, x, z, currentStep, distance, thickness)) return;
        const skip: SkipChecker = (xd, yd, zd, worldY) => {
          const yIndex = worldY - ctx.minGenY;
          const w = widthFactors[yIndex - 1] ?? widthFactors[yIndex] ?? 1;
          return (xd * xd + zd * zd) * w + yd * yd / 6 >= 1;
        };
        const carveAt: CarveBlockFn = (bx, by, bz, hasGrass) =>
          carveBlockDefault(ctx, config, bx, by, bz, stats, hasGrass);
        carveEllipsoid(ctx, ctx.chunkForCarving, mask, x, y, z, horizontalRadius, verticalRadius, skip, carveAt);
      }
    }
  }

  private initWidthFactors(ctx: CarvingContext, config: CarverConfigJson, random: CarverRandom): Float32Array {
    const depth = ctx.genDepth;
    const widthFactors = new Float32Array(depth);
    let widthFactor = 1;
    const smoothness = config.shape?.width_smoothness ?? 1;
    for (let yIndex = 0; yIndex < depth; yIndex++) {
      if (yIndex === 0 || random.nextInt(smoothness) === 0) {
        widthFactor = 1 + random.nextFloat() * random.nextFloat();
      }
      widthFactors[yIndex] = widthFactor * widthFactor;
    }
    return widthFactors;
  }
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export interface CarverBiomeTable {
  /** Configured carver ids per biome id (vanilla BiomeGenerationSettings#getCarvers). */
  carvers: string[][];
}

export interface CarverEngineOptions {
  seed: bigint;
  minY: number;
  height: number;
  biomeCarvers: string[][];
  /** wired to SurfaceSystem.topMaterialAt; null keeps the dirt as-is. */
  topMaterial: (
    chunk: LevelChunk, access: ChunkBlockAccess, noiseChunk: NoiseChunk, wgHeight: Int16Array,
    x: number, y: number, z: number, underFluid: boolean,
  ) => number | null;
  air: number;
  water: number;
  lava: number;
  /** carver types this dimension uses (e.g. nether_cave only in the nether) */
  carverTypes?: readonly string[];
}

interface ConfiguredCarverEntry {
  carver: Carver<CarverConfigJson>;
  config: CarverConfigJson;
  /** block names (no namespace) this carver may replace, from config.replaceable */
  replaceable: Set<string>;
}

export class CarverEngine {
  private readonly carvers = new Map<string, ConfiguredCarverEntry>();
  private readonly stateName: string[];
  /** source chunk -> biome id at y=0; the same 17x17 ring is re-queried by every target chunk */
  private readonly biomeCache = new Map<number, number>();

  constructor(
    mc: MinecraftData,
    private readonly opts: CarverEngineOptions,
    configured: Record<string, ConfiguredCarverJson>,
    blockTags: Record<string, string[]>,
    defaultReplaceableTag = 'minecraft:overworld_carver_replaceables',
  ) {
    this.stateName = new Array<string>(mc.stateCount);
    for (let i = 0; i < mc.stateCount; i++) this.stateName[i] = mc.blockOf(i).name;

    for (const [id, json] of Object.entries(configured)) {
      if (this.opts.carverTypes && !this.opts.carverTypes.includes(json.type)) continue;
      const carver = this.makeCarver(json.type);
      if (!carver) continue;
      const raw = json.config?.replaceable;
      const tag = typeof raw === 'string' && raw.startsWith('#') ? raw.slice(1) : defaultReplaceableTag;
      const replaceable = new Set((blockTags[tag] ?? []).map((n) => n.replace('minecraft:', '')));
      this.carvers.set(id, { carver, config: json.config ?? {}, replaceable });
    }
  }

  get configuredCount(): number { return this.carvers.size; }

  /** Configured carver ids that the engine actually implements (tests/debug use this). */
  get configuredIds(): string[] { return [...this.carvers.keys()]; }

  private makeCarver(type: string): Carver<CarverConfigJson> | null {
    switch (type) {
      case 'minecraft:cave': return new CaveWorldCarver();
      case 'minecraft:canyon': return new CanyonWorldCarver();
      case 'minecraft:nether_cave': return new NetherCaveWorldCarver();
      default: return null;
    }
  }

  /**
   * Port of NoiseBasedChunkGenerator.applyCarvers for one target chunk. Returns the per-chunk
   * counters, or null when no carver is configured.
   */
  apply(
    chunk: LevelChunk, access: ChunkBlockAccess, noiseChunk: NoiseChunk, wgHeight: Int16Array,
    biomeAt: (x: number, y: number, z: number) => number,
  ): CarveChunkStats | null {
    if (this.carvers.size === 0) return null;
    const stats: CarveChunkStats = {
      carvedBlocks: 0, caveCarved: 0, canyonCarved: 0, netherCaveCarved: 0,
      fluidBlocks: 0, lavaBlocks: 0, maxCarvedY: -Infinity,
    };
    const baseCtx = {
      minGenY: this.opts.minY,
      genDepth: this.opts.height,
      aquifer: noiseChunk.aquifer,
      access,
      air: this.opts.air,
      water: this.opts.water,
      lava: this.opts.lava,
      blockName: (state: number) => this.stateName[state] ?? 'air',
      topMaterial: (x: number, y: number, z: number, underFluid: boolean) =>
        this.opts.topMaterial(chunk, access, noiseChunk, wgHeight, x, y, z, underFluid),
      chunkForCarving: chunk,
    };

    const random = new LegacyRandomSource(0n);
    const mask = new CarvingMask(chunk.x, chunk.z, this.opts.minY, this.opts.height);

    for (let dx = -8; dx <= 8; dx++) {
      for (let dz = -8; dz <= 8; dz++) {
        const sourceX = chunk.x + dx;
        const sourceZ = chunk.z + dz;
        const key = (sourceX + 32768) * 65536 + (sourceZ + 32768);
        let biomeId = this.biomeCache.get(key);
        if (biomeId === undefined) {
          if (this.biomeCache.size >= 65536) this.biomeCache.clear();
          biomeId = biomeAt(sourceX * 16, 0, sourceZ * 16);
          this.biomeCache.set(key, biomeId);
        }
        const list = this.opts.biomeCarvers[biomeId] ?? [];
        for (let index = 0; index < list.length; index++) {
          const entry = this.carvers.get(list[index]);
          if (!entry) continue;
          const ctx: CarvingContext = { ...baseCtx, replaceable: entry.replaceable };
          setLargeFeatureSeed(random, this.opts.seed + BigInt(index), sourceX, sourceZ);
          if (!entry.carver.isStart(entry.config, random, ctx)) continue;
          const before = stats.carvedBlocks;
          entry.carver.carve(ctx, entry.config, random, sourceX, sourceZ, mask, stats);
          const delta = stats.carvedBlocks - before;
          if (delta > 0 && entry.carver.type === 'minecraft:cave') stats.caveCarved += delta;
          if (delta > 0 && entry.carver.type === 'minecraft:canyon') stats.canyonCarved += delta;
          if (delta > 0 && entry.carver.type === 'minecraft:nether_cave') stats.netherCaveCarved += delta;
        }
      }
    }
    return stats;
  }
}
