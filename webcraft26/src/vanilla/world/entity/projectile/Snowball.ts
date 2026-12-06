// Source: net.minecraft.world.entity.projectile.throwableitemprojectile.Snowball
//         (ThrowableItemProjectile → ThrowableProjectile)
//
// Gravity 0.03, drag 0.99. Vanilla onHitEntity calls hurt(0) on regular mobs —
// hurt still applies its knockback at 0 damage — and hurt(3) on a Blaze. This
// project's LivingEntity.hurt no-ops at amount <= 0, so the 0-damage knockback is
// applied directly with knockback(0.4, ...), which mirrors the hurt() attacker
// push (0.4 horizontal / 0.36 up). The Blaze branch checks the type name because
// the Blaze entity class is not ported yet; only its row exists in the type table.

import { Entity, type Targetable } from '../Entity.js';
import { Mob } from '../Mob.js';
import { entityType } from '../EntityType.js';
import type { ClientLevel } from '../../level/ClientLevel.js';
import { DEG_TO_RAD } from '../../../core/Mth.js';
import type { ItemStack } from '../../item/ItemStack.js';

export class Snowball extends Entity {
  owner: Targetable | null = null;
  item: ItemStack | null = null;
  life = 0;
  /** Set by Game: run the shatter particles at the impact point. */
  onImpact: ((x: number, y: number, z: number) => void) | null = null;

  constructor(level: ClientLevel, x = 0, y = 0, z = 0) {
    super(entityType('snowball'), level);
    this.setPos(x, y, z);
  }

  /** ThrownItemRenderer reads the stack to draw the snowball sprite in flight. */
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
    // ThrowableProjectile.tick: gravity 0.03, drag 0.99.
    this.vy -= 0.03;
    this.vx *= 0.99; this.vz *= 0.99;
    const oldX = this.x, oldY = this.y, oldZ = this.z;
    this.move(this.vx, this.vy, this.vz);
    const hit = this.findHitMob(oldX, oldY, oldZ);
    if (hit) { this.hitMob(hit); return; }
    if (this.onGround || this.horizontalCollision || this.verticalCollision) { this.shatter(); return; }
    if (this.life > 1200) this.remove();
  }

  /** ThrowableProjectile.hitEntity: any mob box along this tick's segment. */
  private findHitMob(oldX: number, oldY: number, oldZ: number): Mob | null {
    const world = this.world;
    if (!world) return null;
    for (const e of world.getEntities()) {
      if (e === this || e === this.owner || e.isRemoved() || !e.isAlive()) continue;
      if (!(e instanceof Mob)) continue;
      const box = e.getBoundingBox().inflateAll(0.15);
      if (box.minX > Math.max(oldX, this.x) || box.maxX < Math.min(oldX, this.x)) continue;
      if (box.minY > Math.max(oldY, this.y) || box.maxY < Math.min(oldY, this.y)) continue;
      if (box.minZ > Math.max(oldZ, this.z) || box.maxZ < Math.min(oldZ, this.z)) continue;
      return e;
    }
    return null;
  }

  /** Snowball.onHitEntity: a Blaze takes 3, everything else only the knockback. */
  private hitMob(mob: Mob): void {
    if (mob.type.name === 'blaze') {
      // vanilla: entity instanceof Blaze → damage 3
      mob.hurt(3, this.owner);
    } else {
      // vanilla hurt(0) still knocks back; replicate the hurt() push directly.
      const dx = mob.x - this.x, dz = mob.z - this.z;
      mob.knockback(0.4, dx, dz);
    }
    this.shatter();
  }

  /** Snowball.onHit: broadcast the shatter particles, then discard. */
  private shatter(): void {
    this.onImpact?.(this.x, this.y, this.z);
    this.remove();
  }
}
