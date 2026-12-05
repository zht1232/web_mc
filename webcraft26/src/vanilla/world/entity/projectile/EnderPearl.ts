// Source: net.minecraft.world.entity.projectile.ThrownEnderpearl
//
// Gravity 0.03, drag 0.99. On the first block or mob contact it reports the impact
// point to the owner (Game teleports the player there and applies the 5 damage
// ender-pearl source), spawns portal particles and discards the entity.

import { Entity, type Targetable } from '../Entity.js';
import { Mob } from '../Mob.js';
import { entityType } from '../EntityType.js';
import type { ClientLevel } from '../../level/ClientLevel.js';
import { DEG_TO_RAD } from '../../../core/Mth.js';
import type { ItemStack } from '../../item/ItemStack.js';

export class EnderPearl extends Entity {
  owner: Targetable | null = null;
  item: ItemStack | null = null;
  life = 0;
  /** Set by Game when the pearl is thrown: teleport the owner to the impact point. */
  onImpact: ((x: number, y: number, z: number) => void) | null = null;

  constructor(level: ClientLevel, x = 0, y = 0, z = 0) {
    super(entityType('ender_pearl'), level);
    this.setPos(x, y, z);
  }

  /** ThrownItemRenderer reads the stack to draw the pearl sprite in flight. */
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
    // ThrownEnderpearl / ThrowableProjectile: gravity 0.03, drag 0.99.
    this.vy -= 0.03;
    this.vx *= 0.99; this.vz *= 0.99;
    const oldX = this.x, oldY = this.y, oldZ = this.z;
    this.move(this.vx, this.vy, this.vz);
    if (this.hitEntity(oldX, oldY, oldZ)) { this.impact(); return; }
    if (this.onGround || this.horizontalCollision || this.verticalCollision) { this.impact(); return; }
    if (this.life > 1200) this.remove();
  }

  /** ThrowableProjectile.hitEntity: any mob box along this tick's segment. */
  private hitEntity(oldX: number, oldY: number, oldZ: number): boolean {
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

  /** ThrownEnderpearl.onHit: hand the impact position to the owner, then discard. */
  private impact(): void {
    this.onImpact?.(this.x, this.y, this.z);
    this.remove();
  }
}
