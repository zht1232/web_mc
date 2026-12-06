// Source: net.minecraft.client.renderer.blockentity.ChestRenderer +
//         net.minecraft.client.model.object.chest.ChestModel (26.2)
//         (Horizon: horizon-client-render/src/block_entity_render.rs#L2907 draw_part)
//
// Block-entity renderer for chest / trapped_chest / ender_chest. Their block model is
// builtin/entity (noGeometry), so SectionMesher collects chest positions into the section
// mesh and this renderer draws the vanilla chest model through the shared entity batch:
//
//   world = T(blockCorner) * around(RotY(-facing.toYRot), 0.5, 0, 0.5) * model
//
// The BE model renders WITHOUT the LivingEntityRenderer root flip: Horizon's draw_part
// feeds the model vertices (/16, y=0 at the block bottom) straight through the facing
// rotation (rotationAround(YP.deg(-facing.toYRot()), 0.5, 0, 0.5)), and the bake mirrors
// the UV rows (ModelDef.flipV) so the textures stay upright.
//
// Lid opening (ChestModel.setupAnim via ChestLidController): the stub carries the
// interpolated openness (Game chestLids, +/-0.1 per tick); the model animator rotates
// lid + lock by -(1-(1-open)^3)*PI/2 around the y=9 pivot.

import { EntityRenderer, type M34, mul, rotY, translation } from './EntityRenderer.js';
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
  /** ChestLidController.getOpenness(partial) 0..1 (0 = closed). */
  open?: number;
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
    // ChestLidController.getOpenness(partial), filled per frame by Game (chestLids).
    get chestOpen() { return s.open ?? 0; },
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
   * 0.5, 0, 0.5) about the block centre, applied to the block-local model. The BE
   * model has no root flip (Horizon draw_part): the vertices are block units with
   * y=0 at the block bottom.
   */
  protected override rootMatrix(e: Entity, _partialTick: number, out: M34, _bodyRot: number, _deathDeg: number): void {
    const s = chestOf(e);
    const theta = -FACING_YROT[s.facing] * DEG;

    // R = T(0.5,0,0.5) * RotY(theta) * T(-0.5,0,-0.5)
    translation(mT, 0.5, 0, 0.5);
    rotY(mR, theta);
    translation(mK, -0.5, 0, -0.5);
    mul(mA, mT, mR);
    mul(mB, mA, mK); // mB = R
    // out = T(blockCorner) * R
    translation(mT, s.x, s.y, s.z);
    mul(out, mT, mB);
  }
}
