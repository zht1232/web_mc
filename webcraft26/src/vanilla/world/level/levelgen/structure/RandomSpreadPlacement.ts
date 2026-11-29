// Port of net.minecraft.world.level.levelgen.structure.placement.RandomSpreadStructurePlacement
// plus the per-chunk query that ChunkGeneratorStructureState performs.
//
// The Java code draws from `new WorldgenRandom(new LegacyRandomSource(0L))`, i.e. the legacy
// 48-bit generator (NOT the xoroshiro WorldgenRandom the feature stage uses). StructureRandom
// below is that generator: LegacyRandomSource plus the WorldgenRandom helper seeds.
//
// Data: structure_set/villages.json -> salt 10387312, spacing 34, separation 8, spread linear.

import { LegacyRandomSource } from '../../../../core/Random.js';

/** The subset of RandomSource worldgen structure code uses. */
export interface StructureRandomSource {
  nextInt(bound?: number): number;
  nextLong(): bigint;
  nextFloat(): number;
  nextDouble(): number;
  nextBoolean(): boolean;
  setLargeFeatureSeed(seed: bigint, chunkX: number, chunkZ: number): void;
  setLargeFeatureWithSalt(seed: bigint, x: number, z: number, salt: number): void;
}

/** WorldgenRandom over LegacyRandomSource (vanilla structure generation/placement RNG). */
export class StructureRandom implements StructureRandomSource {
  private readonly rng = new LegacyRandomSource(0n);
  count = 0;

  setSeed(seed: bigint | number): void {
    this.rng.setSeed(BigInt(seed));
    this.count = 0;
  }

  nextInt(bound?: number): number {
    this.count++;
    return this.rng.nextInt(bound);
  }

  nextLong(): bigint {
    this.count++;
    return this.rng.nextLong();
  }

  nextFloat(): number { return this.rng.nextFloat(); }
  nextDouble(): number { return this.rng.nextDouble(); }
  nextBoolean(): boolean { return this.rng.nextBoolean(); }

  /** BitRandomSource.setLargeFeatureSeed. */
  setLargeFeatureSeed(seed: bigint, chunkX: number, chunkZ: number): void {
    this.setSeed(seed);
    const xScale = this.nextLong();
    const zScale = this.nextLong();
    const mx = BigInt.asUintN(64, BigInt(chunkX) * xScale);
    const mz = BigInt.asUintN(64, BigInt(chunkZ) * zScale);
    this.setSeed((mx ^ mz) ^ BigInt.asUintN(64, seed));
  }

  /** BitRandomSource.setLargeFeatureWithSalt. */
  setLargeFeatureWithSalt(seed: bigint, x: number, z: number, salt: number): void {
    const result = BigInt.asUintN(64,
      341873128712n * BigInt(x) + 132897987541n * BigInt(z) +
      BigInt.asUintN(64, seed) + BigInt(salt));
    this.setSeed(result);
  }
}

function floorDiv(a: number, b: number): number {
  return Math.floor(a / b);
}

export class RandomSpreadPlacement {
  readonly spacing: number;
  readonly separation: number;
  readonly salt: number;

  constructor(spacing: number, separation: number, salt: number) {
    this.spacing = spacing;
    this.separation = separation;
    this.salt = salt;
  }

  /**
   * RandomSpreadStructurePlacement.getPotentialStructureChunk: the one candidate chunk of the
   * spacing cell that contains (sourceX, sourceZ).
   */
  potentialChunk(seed: bigint, sourceX: number, sourceZ: number, random: StructureRandomSource): { x: number; z: number } {
    const gridX = floorDiv(sourceX, this.spacing);
    const gridZ = floorDiv(sourceZ, this.spacing);
    random.setLargeFeatureWithSalt(seed, gridX, gridZ, this.salt);
    const limit = this.spacing - this.separation;
    const spreadX = random.nextInt(limit);
    const spreadZ = random.nextInt(limit);
    return { x: gridX * this.spacing + spreadX, z: gridZ * this.spacing + spreadZ };
  }

  /** StructurePlacement.isPlacementChunk for the linear spread. */
  isPlacementChunk(seed: bigint, chunkX: number, chunkZ: number, random: StructureRandomSource): boolean {
    const p = this.potentialChunk(seed, chunkX, chunkZ, random);
    return p.x === chunkX && p.z === chunkZ;
  }

  /**
   * Every spacing cell whose candidate structure chunk could reach a box of `reach` chunks
   * around (chunkX, chunkZ).
   */
  candidateCells(seed: bigint, chunkX: number, chunkZ: number, reach: number, random: StructureRandomSource): { x: number; z: number }[] {
    const out: { x: number; z: number }[] = [];
    const gridX = floorDiv(chunkX - reach, this.spacing);
    const gridZ = floorDiv(chunkZ - reach, this.spacing);
    const gridX2 = floorDiv(chunkX + reach, this.spacing);
    const gridZ2 = floorDiv(chunkZ + reach, this.spacing);
    for (let gx = gridX; gx <= gridX2; gx++) {
      for (let gz = gridZ; gz <= gridZ2; gz++) {
        random.setLargeFeatureWithSalt(seed, gx, gz, this.salt);
        const limit = this.spacing - this.separation;
        const spreadX = random.nextInt(limit);
        const spreadZ = random.nextInt(limit);
        out.push({ x: gx * this.spacing + spreadX, z: gz * this.spacing + spreadZ });
      }
    }
    return out;
  }
}

/** structure_sets/villages.json placement (all five village variants share one set). */
export const VILLAGE_PLACEMENT = new RandomSpreadPlacement(34, 8, 10387312);

/** Shared structure RNG for placement queries (vanilla also allocates per call). */
export function structureRandom(): StructureRandom {
  return new StructureRandom();
}
