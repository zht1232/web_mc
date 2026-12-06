// Source: net.minecraft.world.entity.ExperienceOrb
//
// A floating XP orb. Uses the same light gravity/friction as an item and drifts
// toward a nearby player; pickup is handled by EntityManager.pickupXp.

import { Entity } from './Entity.js';
import { entityType } from './EntityType.js';
import type { ClientLevel } from '../level/ClientLevel.js';

export class ExperienceOrb extends Entity {
  /** How much XP this orb is worth. */
  value = 1;
  age = 0;
  /** followNearbyPlayer: the acquired following player is kept until distanceToSqr > 64. */
  private following = false;

  constructor(level: ClientLevel, x: number, y: number, z: number, value = 1) {
    super(entityType('experience_orb'), level);
    this.setPos(x, y, z);
    this.value = value;
    this.scale = 0.5;
  }

  getValue(): number { return this.value; }

  tick(): void {
    this.baseTick();
    this.age++;
    // light gravity and drag (vanilla ExperienceOrb)
    this.vy = (this.vy - 0.03) * 0.98;
    this.vx *= 0.98; this.vz *= 0.98;
    if (this.onGround) { this.vx *= 0.6; this.vz *= 0.6; }
    // followNearbyPlayer (ExperienceOrb.java#L157-177): acquire the nearest player
    // within 8 blocks (getNearestPlayer), keep following until distanceToSqr > 64;
    // attraction = normalize(delta) * power^2 * 0.1 with power = 1 - dist/8 toward the
    // eye-height midpoint, no distance gate while following.
    const world = this.world;
    const p = world ? world.getPlayer() : null;
    if (p) {
      const dx = p.getX() - this.x;
      const dy = p.getY() + p.getEyeHeight() / 2 - this.y;
      const dz = p.getZ() - this.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      const dist = Math.sqrt(distSq);
      if (!this.following || distSq > 64) this.following = distSq <= 64;
      if (this.following && dist >= 1e-4) {
        const k = ((1 - dist / 8) ** 2) * 0.1 / dist;
        this.vx += dx * k;
        this.vy += dy * k;
        this.vz += dz * k;
      }
    }
    this.move(this.vx, this.vy, this.vz);
    if (this.age > 6000) this.remove();
  }
}
