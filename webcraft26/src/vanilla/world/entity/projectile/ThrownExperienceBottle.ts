// Source: net.minecraft.world.entity.projectile.throwableitemprojectile.ThrownExperienceBottle
//         (ThrowableItemProjectile → ThrowableProjectile)
//
// Gravity 0.07 (getDefaultGravity override), drag 0.99. On the first block or mob
// contact it reports the impact point plus the hit normal to Game, which spawns the
// 3..11 XP orbs with the vanilla random kick biased along that normal. Vanilla uses
// the block face normal for block hits and -velocity for anything else; the project
// move() only exposes the collision flags, so vertical/horizontal contacts stand in
// for the face normal.

import { Entity, type Targetable } from '../Entity.js';
import { Mob } from '../Mob.js';
import { entityType } from '../EntityType.js';
import type { ClientLevel } from '../../level/ClientLevel.js';
import { DEG_TO_RAD } from '../../../core/Mth.js';
import type { ItemStack } from '../../item/ItemStack.js';

export class ThrownExperienceBottle extends Entity {
  owner: Targetable | null = null;
  item: ItemStack | null = null;
  life = 0;
  /** Set by Game: spawn the potion-break burst and the XP orbs at the impact. */
  onImpact: ((x: number, y: number, z: number, nx: number, ny: number, nz: number) => void) | null = null;

  constructor(level: ClientLevel, x = 0, y = 0, z = 0) {
    super(entityType('experience_bottle'), level);
    this.setPos(x, y, z);
  }

  /** ThrownItemRenderer reads the stack to draw the bottle sprite in flight. */
  getItem(): ItemStack | null { return this.item; }

  shoot(vx: number, vy: number, vz: number): void {
    this.vx = vx; this.vy = vy; this.vz = vz;
    const horiz = Math.hypot(vx, vz);
    if (horiz > 1e-4) {
      this.yaw = Math.atan2(-vx, vz) / DEG_TO_RAD;
      this.pitch = -Math.atan2(vy, horiz) / DEG_TO_RAD;
    }
  }

  tick(): void {
    this.baseTick();
    this.life++;
    // ThrowableProjectile.tick with getDefaultGravity override: gravity 0.07, drag 0.99.
    this.vy -= 0.07;
    this.vx *= 0.99; this.vz *= 0.99;
    const oldX = this.x, oldY = this.y, oldZ = this.z;
    this.move(this.vx, this.vy, this.vz);
    if (this.findHitMob(oldX, oldY, oldZ)) {
      // entity hit → -deltaMovement (ThrownExperienceBottle.onHit non-block branch)
      this.impact(-this.vx, -this.vy, -this.vz);
      return;
    }
    if (this.onGround || this.verticalCollision) {
      this.impact(0, 1, 0); // block face normal, vertical face
      return;
    }
    if (this.horizontalCollision) {
      this.impact(-Math.sign(this.vx), 0, -Math.sign(this.vz)); // horizontal face normal
      return;
    }
    if (this.life > 1200) this.remove();
  }

  /** ThrowableProjectile.hitEntity: any mob box along this tick's segment. */
  private findHitMob(oldX: number, oldY: number, oldZ: number): boolean {
    const world = this.world;
    if (!world) return false;
    for (const e of world.getEntities()) {
      if (e === this || e === this.owner || e.isRemoved() || !e.isAlive()) continue;
      if (!(e instanceof Mob)) continue;
      const box = e.getBoundingBox().inflateAll(0.15);
      if (box.minX > Math.max(oldX, this.x) || box.maxX < Math.min(oldX, this.x)) continue;
      if (box.minY > Math.max(oldY, this.y) || box.maxY < Math.min(oldY, this.y)) continue;
      if (box.minZ > Math.max(oldZ, this.z) || box.maxZ < Math.min(oldZ, this.z)) continue;
      return true;
    }
    return false;
  }

  /** ThrownExperienceBottle.onHit: hand the impact point and normal to Game, discard. */
  private impact(nx: number, ny: number, nz: number): void {
    this.onImpact?.(this.x, this.y, this.z, nx, ny, nz);
    this.remove();
  }
}
