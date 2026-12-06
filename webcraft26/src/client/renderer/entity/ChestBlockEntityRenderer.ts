// Source: net.minecraft.client.renderer.blockentity.ChestRenderer +
//         net.minecraft.client.model.object.chest.ChestModel (26.2)
//
// Block-entity renderer for chest / trapped_chest / ender_chest. Their block model is
// builtin/entity (noGeometry), so SectionMesher collects chest positions into the section
// mesh and this renderer draws the vanilla chest model through the shared entity batch:
//
//   world = T(blockCorner) * RotAroundBlockCentre(-facing.toYRot) * K * model
//
// with K mapping the 14px-tall model into the block frame (mirrored x like every entity
// model: wx = 1 - mx; chest top 2px below the block top: wy = 14/16 - my; wz = mz) and
// the rotation mirroring ChestRenderer.createModelTransformation
// (rotationAround(YP.deg(-facing.toYRot()), 0.5, 0, 0.5)).
//
// Lid opening (ChestModel.setupAnim, LidBlockEntity openness) is not tracked yet:
// chests render closed (recorded in GAP-AUDIT).

import { EntityRenderer, type M34, mul, rotY, scaleMat, translation } from './EntityRenderer.js';
import { ChestDoubleLeftModel, ChestDoubleRightModel, ChestSingleModel } from './model/EntityModels.js';
import type { BakedModel } from './model/ModelBox.js';
import type { Entity } from '../../../vanilla/world/entity/Entity.js';

export type ChestMaterial = 'normal' | 'trapped' | 'ender';
export type ChestHalf = 'single' | 'left' | 'right';

/** Light queries the stub needs (the real ClientLevel, like playerStub's level). */
export interface ChestLightSource {
  getSkyLight(x: number, y: number, z: number): number;
  getBlockLight(x: number, y: number, z: number): number;
}

/** Render state fed from the section mesh chest lists (block position + state properties). */
export interface ChestRenderStateLike {
  /** world-space block position (corner) */
  x: number;
  y: number;
  z: number;
  facing: string;
  half: ChestHalf;
  material: ChestMaterial;
  level: ChestLightSource;
}

const FACING_YROT: Record<string, number> = { south: 0, west: 90, north: 180, east: -90 };
const DEG = Math.PI / 180;
const WHITE: readonly [number, number, number] = [1, 1, 1];

// per-frame scratch (module scope: zero allocation in the render loop)
const mT = new Float64Array(12);
const mR = new Float64Array(12);
const mK = new Float64Array(12);
const mA = new Float64Array(12);
const mB = new Float64Array(12);

/** Property bag the renderer reads off the stub (the dispatcher only sees Entity). */
interface ChestOf {
  __chest: ChestRenderStateLike;
}

function chestOf(e: Entity): ChestRenderStateLike {
  return (e as unknown as ChestOf).__chest;
}

/**
 * Builds the Entity-shaped stub the dispatcher iterates (same pattern as playerStub in
 * EntityRenderDispatcher). Position is the block centre: the dispatcher's distance culling
 * and the light sampling (getEyeY) both use it, which matches vanilla's BE-pos light.
 */
export function makeChestStub(s: ChestRenderStateLike): Entity {
  const cx = s.x + 0.5;
  const cy = s.y + 0.5;
  const cz = s.z + 0.5;
  const stub = {
    x: cx, y: cy, z: cz, xo: cx, yo: cy, zo: cz,
    yaw: 0, yRotO: 0, pitch: 0, xRotO: 0,
    scale: 1, onGround: true, dead: false, deathTime: 0, hurtTime: 0,
    tickCount: 0,
    isOnFire: () => false,
    // Level is filled in per frame by the visible-region collection (null until then);
    // the getter keeps every reader (light sampling, icon bake) on the live value.
    get level() { return s.level; },
    getEyeY: () => cy,
    getTypeName: () => 'chest_block',
    isRemoved: () => false,
    __chest: s,
  };
  return stub as unknown as Entity;
}

export class ChestBlockEntityRenderer extends EntityRenderer<Entity> {
  getModel(e: Entity): BakedModel {
    const half = chestOf(e).half;
    return half === 'left' ? ChestDoubleLeftModel
      : half === 'right' ? ChestDoubleRightModel
        : ChestSingleModel;
  }

  getTextureKey(e: Entity): string {
    return `chest/${chestOf(e).material}`;
  }

  getTint(): readonly [number, number, number] { return WHITE; }

  /**
   * ChestRenderer.createModelTransformation: rotationAround(Y.deg(-facing.toYRot),
   * 0.5, 0, 0.5) about the block centre, applied to the block-local model mapping
   * K = T(1, 14/16, 0) * S(-1,-1,1) (see file header).
   */
  protected override rootMatrix(e: Entity, _partialTick: number, out: M34, _bodyRot: number, _deathDeg: number): void {
    const s = chestOf(e);
    const theta = -FACING_YROT[s.facing] * DEG;

    // R = T(0.5,0,0.5) * RotY(theta) * T(-0.5,0,-0.5)
    translation(mT, 0.5, 0, 0.5);
    rotY(mR, theta);
    translation(mK, -0.5, 0, -0.5);
    mul(mA, mT, mR);
    mul(mB, mA, mK);
    // K = T(1, 14/16, 0) * S(-1,-1,1) — block-LOCAL mapping (the world translation
    // T(blockCorner) below must be applied exactly once; baking it into K as well
    // doubled the position and pushed world stubs off-screen).
    translation(mT, 1, 14 / 16, 0);
    scaleMat(mR, -1, -1, 1);
    mul(mA, mT, mR);
    mul(mK, mB, mA); // mK = R * K
    // out = T(blockCorner) * (R * K)
    translation(mT, s.x, s.y, s.z);
    mul(out, mT, mK);
  }
}
