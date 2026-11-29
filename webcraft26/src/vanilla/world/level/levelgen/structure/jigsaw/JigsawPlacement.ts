// Port of net.minecraft.world.level.levelgen.structure.pools.JigsawPlacement.addPieces and its
// Placer, trimmed to what the overworld village structures need (no pool aliases, no dimension
// padding, no jigsaw-junction beardifier output).
//
// Every RNG draw matches the Java order: start rotation, start pool pick, shuffled jigsaw list
// per piece, shuffled target pool, shuffled rotations, shuffled target jigsaws. Piece placement
// keeps vanilla's rigid / terrain_matching Y rules and the expansion hack.

import { MinecraftData } from '../../../block/state/BlockState.js';
import { stepX, stepY, stepZ, opposite } from '../../../../../core/Direction.js';
import {
  type BoundingBox, boxContains, boxMove,
} from '../StructureTemplate.js';
import type { StructureRandomSource } from '../RandomSpreadPlacement.js';
import {
  EMPTY_ELEMENT, JigsawPools, jigsawFrontTop, shuffledRotations,
  type PoolElement,
} from './JigsawPools.js';

export interface Piece {
  element: PoolElement;
  position: { x: number; y: number; z: number };
  rotation: number;
  box: BoundingBox;
  /** vanilla PoolElementStructurePiece.groundLevelDelta */
  groundLevelDelta: number;
}

export interface JigsawPlacementOptions {
  mc: MinecraftData;
  pools: JigsawPools;
  random: StructureRandomSource;
  maxDepth: number;
  maxHorizontal: number;
  maxVertical: number;
  minY: number;
  maxY: number;
  /** first free height (WORLD_SURFACE_WG): top solid block + 1 */
  firstFreeHeight(x: number, z: number): number;
  expansionHack: boolean;
  /** JigsawStructure.start_jigsaw_name: anchor the start piece on this connector */
  startJigsawName?: string | null;
  /**
   * Vanilla checks the structure's biome tag on the GenerationStub position before the piece
   * BFS runs (the builder is lazy). Returning false here skips a full assembly.
   */
  validStart?: (position: { x: number; y: number; z: number }) => boolean;
}

/** Vanilla Shape-based free space: a root AABB with already placed boxes subtracted. */
class FreeSpace {
  private readonly excluded: BoundingBox[] = [];

  constructor(
    readonly minX: number, readonly minY: number, readonly minZ: number,
    readonly maxX: number, readonly maxY: number, readonly maxZ: number,
  ) {}

  /** !Shapes.joinIsNotEmpty(free, AABB.of(box).deflate(0.25), ONLY_SECOND) */
  contains(box: BoundingBox): boolean {
    const minX = box.minX + 0.25, minY = box.minY + 0.25, minZ = box.minZ + 0.25;
    const maxX = box.maxX + 1 - 0.25, maxY = box.maxY + 1 - 0.25, maxZ = box.maxZ + 1 - 0.25;
    if (minX < this.minX || minY < this.minY || minZ < this.minZ) return false;
    if (maxX > this.maxX || maxY > this.maxY || maxZ > this.maxZ) return false;
    for (const e of this.excluded) {
      if (minX < e.maxX + 1 && maxX > e.minX
        && minY < e.maxY + 1 && maxY > e.minY
        && minZ < e.maxZ + 1 && maxZ > e.minZ) return false;
    }
    return true;
  }

  subtract(box: BoundingBox): void {
    this.excluded.push(box);
  }
}

function makePiece(element: PoolElement, position: { x: number; y: number; z: number }, rotation: number, groundLevelDelta?: number): Piece {
  return {
    element,
    position: { ...position },
    rotation,
    box: element.getBoundingBox(position, rotation),
    groundLevelDelta: groundLevelDelta ?? element.groundLevelDelta,
  };
}

function movePiece(piece: Piece, dx: number, dy: number, dz: number): void {
  piece.position = { x: piece.position.x + dx, y: piece.position.y + dy, z: piece.position.z + dz };
  piece.box = boxMove(piece.box, dx, dy, dz);
}

function canAttach(mc: MinecraftData, source: { state: number; nbt: { joint: string; target: string } }, target: { state: number; nbt: { name: string } }): boolean {
  const [sourceFront, sourceTop] = jigsawFrontTop(mc, source.state);
  const [targetFront, targetTop] = jigsawFrontTop(mc, target.state);
  const rollable = source.nbt.joint === 'rollable';
  return sourceFront === opposite(targetFront)
    && (rollable || sourceTop === targetTop)
    && source.nbt.target === target.nbt.name;
}

class Placer {
  readonly pieces: Piece[];
  private readonly queues = new Map<number, { piece: Piece; free: FreeSpace; depth: number }[]>();

  constructor(private readonly options: JigsawPlacementOptions, pieces: Piece[]) {
    this.pieces = pieces;
  }

  add(state: { piece: Piece; free: FreeSpace; depth: number }, priority: number): void {
    let queue = this.queues.get(priority);
    if (!queue) {
      queue = [];
      this.queues.set(priority, queue);
    }
    queue.push(state);
  }

  /** SequencedPriorityIterator: highest priority first, FIFO within one priority. */
  next(): { piece: Piece; free: FreeSpace; depth: number } | undefined {
    let bestPriority = -Infinity;
    let best: { piece: Piece; free: FreeSpace; depth: number }[] | undefined;
    for (const [priority, queue] of this.queues) {
      if (queue.length && priority > bestPriority) {
        bestPriority = priority;
        best = queue;
      }
    }
    if (!best) return undefined;
    const state = best.shift()!;
    if (!best.length) this.queues.delete(bestPriority);
    return state;
  }

  hasNext(): boolean {
    for (const queue of this.queues.values()) if (queue.length) return true;
    return false;
  }

  tryPlacingChildren(sourcePiece: Piece, contextFree: FreeSpace, depth: number): void {
    const { mc, pools, random, maxDepth, expansionHack, firstFreeHeight } = this.options;
    const sourceElement = sourcePiece.element;
    const sourcePosition = sourcePiece.position;
    const sourceRotation = sourcePiece.rotation;
    const sourceRigid = sourceElement.projection === 'rigid';
    let sourceFree: FreeSpace | null = null;
    const sourceBox = sourcePiece.box;
    const sourceBoxY = sourceBox.minY;

    outer:
    for (const sourceJigsaw of sourceElement.getShuffledJigsawBlocks(sourcePosition, sourceRotation, random)) {
      const sourceFront = jigsawFrontTop(mc, sourceJigsaw.state)[0];
      const targetJigsawPos = {
        x: sourceJigsaw.x + stepX(sourceFront),
        y: sourceJigsaw.y + stepY(sourceFront),
        z: sourceJigsaw.z + stepZ(sourceFront),
      };
      const sourceJigsawLocalY = sourceJigsaw.y - sourceBoxY;
      let sourceJigsawBaseHeight = Number.MIN_SAFE_INTEGER;
      const poolName = sourceJigsaw.nbt.pool;
      const targetPool = pools.getPool(poolName);
      if (!targetPool.elements.length && !pools.isVanillaEmpty(poolName)) continue;
      const fallbackPool = pools.getPool(targetPool.fallback);
      if (!fallbackPool.elements.length && !pools.isVanillaEmpty(targetPool.fallback)) continue;

      const attachInsideSource = boxContains(sourceBox, targetJigsawPos.x, targetJigsawPos.y, targetJigsawPos.z);
      let childrenFree: FreeSpace;
      if (attachInsideSource) {
        if (!sourceFree) {
          sourceFree = new FreeSpace(
            sourceBox.minX, sourceBox.minY, sourceBox.minZ,
            sourceBox.maxX + 1, sourceBox.maxY + 1, sourceBox.maxZ + 1,
          );
        }
        childrenFree = sourceFree;
      } else {
        childrenFree = contextFree;
      }

      const targetPieces: PoolElement[] = [];
      if (depth !== maxDepth) targetPieces.push(...pools.getShuffledTemplates(poolName, random));
      targetPieces.push(...pools.getShuffledTemplates(targetPool.fallback, random));
      const placementPriority = sourceJigsaw.placementPriority;

      for (const targetElement of targetPieces) {
        if (targetElement === EMPTY_ELEMENT) break;
        for (const targetRotation of shuffledRotations(random)) {
          const targetJigsaws = targetElement.getShuffledJigsawBlocks({ x: 0, y: 0, z: 0 }, targetRotation, random);
          const hackBox = targetElement.getBoundingBox({ x: 0, y: 0, z: 0 }, targetRotation);
          let expandTo = 0;
          if (expansionHack && (hackBox.maxY - hackBox.minY) <= 15) {
            for (const targetJigsaw of targetJigsaws) {
              const front = jigsawFrontTop(mc, targetJigsaw.state)[0];
              const inside = boxContains(
                hackBox,
                targetJigsaw.x + stepX(front), targetJigsaw.y + stepY(front), targetJigsaw.z + stepZ(front),
              );
              if (!inside) continue;
              const childPool = pools.getPool(targetJigsaw.nbt.pool);
              expandTo = Math.max(expandTo, pools.getMaxSize(targetJigsaw.nbt.pool), pools.getMaxSize(childPool.fallback));
            }
          }

          for (const targetJigsaw of targetJigsaws) {
            if (!canAttach(mc, sourceJigsaw, targetJigsaw)) continue;
            const targetLocal = { x: targetJigsaw.x, y: targetJigsaw.y, z: targetJigsaw.z };
            const rawTargetPos = {
              x: targetJigsawPos.x - targetLocal.x,
              y: targetJigsawPos.y - targetLocal.y,
              z: targetJigsawPos.z - targetLocal.z,
            };
            const rawTargetBox = targetElement.getBoundingBox(rawTargetPos, targetRotation);
            const rawTargetY = rawTargetBox.minY;
            const targetRigid = targetElement.projection === 'rigid';
            const targetJigsawLocalY = targetLocal.y;
            const deltaY = sourceJigsawLocalY - targetJigsawLocalY + stepY(sourceFront);
            let targetBoxY: number;
            if (sourceRigid && targetRigid) {
              targetBoxY = sourceBoxY + deltaY;
            } else {
              if (sourceJigsawBaseHeight === Number.MIN_SAFE_INTEGER) {
                sourceJigsawBaseHeight = firstFreeHeight(sourceJigsaw.x, sourceJigsaw.z);
              }
              targetBoxY = sourceJigsawBaseHeight - targetJigsawLocalY;
            }
            const yOffset = targetBoxY - rawTargetY;
            let targetBox = boxMove(rawTargetBox, 0, yOffset, 0);
            const targetPosition = { x: rawTargetPos.x, y: rawTargetPos.y + yOffset, z: rawTargetPos.z };
            if (expandTo > 0) {
              const newSize = Math.max(expandTo + 1, targetBox.maxY - targetBox.minY);
              targetBox = { ...targetBox, maxY: Math.max(targetBox.maxY, targetBox.minY + newSize) };
            }

            if (!childrenFree.contains(targetBox)) continue;
            childrenFree.subtract(targetBox);
            const targetGroundLevelDelta = targetRigid
              ? sourcePiece.groundLevelDelta - deltaY
              : targetElement.groundLevelDelta;
            const targetPiece = makePiece(targetElement, targetPosition, targetRotation, targetGroundLevelDelta);
            // makePiece recomputes the box from the element; keep the expanded/checked box
            targetPiece.box = targetBox;
            this.pieces.push(targetPiece);
            if (depth + 1 <= maxDepth) {
              this.add({ piece: targetPiece, free: childrenFree, depth: depth + 1 }, placementPriority);
            }
            continue outer;
          }
        }
      }
    }
  }
}

export interface JigsawStart {
  pieces: Piece[];
  /** vanilla Structure.GenerationStub.position (biome check target) */
  position: { x: number; y: number; z: number };
  centerBox: BoundingBox;
}

/**
 * JigsawPlacement.addPieces for one structure start.
 * Returns null when the start pool is empty; an empty piece list means "no valid start".
 */
export function addPieces(
  options: JigsawPlacementOptions,
  startPoolId: string,
  startPosition: { x: number; y: number; z: number },
  projectStartToHeightmap: boolean,
): JigsawStart | null {
  const { pools, random, maxDepth, maxHorizontal, maxVertical, minY, maxY } = options;
  const centerRotation = random.nextInt(4);
  const centerElement = pools.getRandomTemplate(startPoolId, random);
  if (centerElement === EMPTY_ELEMENT) return null;

  // JigsawStructure.start_jigsaw_name: find the named connector in the start piece and use it
  // as the anchor (JigsawPlacement.addPieces adjusts the template position around it).
  let localAnchor = { x: 0, y: 0, z: 0 };
  if (options.startJigsawName) {
    const jigsaws = centerElement.getShuffledJigsawBlocks(startPosition, centerRotation, random);
    const anchor = jigsaws.find((j) => j.nbt.name === options.startJigsawName);
    if (!anchor) return null;
    localAnchor = {
      x: anchor.x - startPosition.x,
      y: anchor.y - startPosition.y,
      z: anchor.z - startPosition.z,
    };
  }
  const adjustedPosition = {
    x: startPosition.x - localAnchor.x,
    y: startPosition.y - localAnchor.y,
    z: startPosition.z - localAnchor.z,
  };

  const centerPiece = makePiece(centerElement, adjustedPosition, centerRotation);
  let box = centerPiece.box;
  const centerX = Math.trunc((box.maxX + box.minX) / 2);
  const centerZ = Math.trunc((box.maxZ + box.minZ) / 2);
  const bottomY = projectStartToHeightmap
    ? startPosition.y + options.firstFreeHeight(centerX, centerZ)
    : startPosition.y;
  const oldGroundY = box.minY + centerPiece.groundLevelDelta;
  movePiece(centerPiece, 0, bottomY - oldGroundY, 0);
  box = centerPiece.box;

  // dimension padding is ZERO for the structures wired in so far; the build-height check is
  // therefore a no-op.
  const centerY = bottomY + localAnchor.y;
  const position = { x: centerX, y: centerY, z: centerZ };
  if (options.validStart && !options.validStart(position)) return null;
  const pieces: Piece[] = [centerPiece];
  if (maxDepth > 0) {
    const free = new FreeSpace(
      centerX - maxHorizontal,
      Math.max(centerY - maxVertical, minY),
      centerZ - maxHorizontal,
      centerX + maxHorizontal + 1,
      Math.min(centerY + maxVertical + 1, maxY + 1),
      centerZ + maxHorizontal + 1,
    );
    free.subtract(box);
    const placer = new Placer(options, pieces);
    placer.tryPlacingChildren(centerPiece, free, 0);
    for (;;) {
      const state = placer.next();
      if (!state) break;
      placer.tryPlacingChildren(state.piece, state.free, state.depth);
    }
  }
  return {
    pieces,
    position,
    centerBox: box,
  };
}
