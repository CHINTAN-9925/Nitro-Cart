import RAPIER from '@dimforge/rapier3d-compat';
import { COMBAT, WEAPON_STATS, wrapAngle, type Vec3, type WeaponType } from '@nitro-clash/shared';

/**
 * A server-owned projectile (missile). It is a real Rapier body so it collides
 * with the authoritative world; the client only renders it from snapshots.
 * Gravity is disabled so it flies flat. A missile fired with an auto-aim lock
 * additionally HOMES: each tick the room steers its velocity toward the target
 * at a capped turn rate, so it chases but a sharp evasive turn can shake it.
 */
export class Projectile {
  readonly id: number;
  readonly ownerNetId: number;
  readonly type: WeaponType;
  readonly body: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  readonly spawnTime: number;
  /** Auto-aim lock this projectile chases; null = flies straight. */
  targetNetId: number | null;

  constructor(
    world: RAPIER.World,
    id: number,
    ownerNetId: number,
    type: WeaponType,
    origin: Vec3,
    direction: Vec3,
    targetNetId: number | null = null,
  ) {
    this.id = id;
    this.ownerNetId = ownerNetId;
    this.type = type;
    this.spawnTime = Date.now();
    this.targetNetId = targetNetId;

    const speed = WEAPON_STATS[type].speed;
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(origin.x, origin.y, origin.z)
      .setLinvel(direction.x * speed, direction.y * speed, direction.z * speed)
      .setGravityScale(0)
      .setCcdEnabled(true); // fast body — don't tunnel through thin walls
    this.body = world.createRigidBody(bodyDesc);

    // Solid ball with collision events: we resolve + destroy on the first
    // contact (same tick), so any physical bounce is imperceptible. A collision
    // event fires as long as either collider opts in — so only the projectile
    // needs COLLISION_EVENTS, not every wall and kart.
    const colDesc = RAPIER.ColliderDesc.ball(0.25).setActiveEvents(
      RAPIER.ActiveEvents.COLLISION_EVENTS,
    );
    this.collider = world.createCollider(colDesc, this.body);
  }

  get colliderHandle(): number {
    return this.collider.handle;
  }

  position(): Vec3 {
    const p = this.body.translation();
    return { x: p.x, y: p.y, z: p.z };
  }

  velocity(): Vec3 {
    const v = this.body.linvel();
    return { x: v.x, y: v.y, z: v.z };
  }

  expired(now: number): boolean {
    return now - this.spawnTime > WEAPON_STATS[this.type].lifetime;
  }

  /**
   * Rotate the flight direction toward `target` by at most missileTurnRate·dt,
   * preserving speed and staying horizontal. Called once per server tick while
   * the lock target is alive.
   */
  steerToward(target: Vec3, dt: number): void {
    const v = this.body.linvel();
    const speed = Math.hypot(v.x, v.z);
    if (speed < 1e-3) return;

    const p = this.body.translation();
    const current = Math.atan2(v.x, v.z);
    const desired = Math.atan2(target.x - p.x, target.z - p.z);
    const maxTurn = COMBAT.missileTurnRate * dt;
    const diff = wrapAngle(desired - current);
    const turned = current + Math.max(-maxTurn, Math.min(maxTurn, diff));

    this.body.setLinvel(
      { x: Math.sin(turned) * speed, y: v.y, z: Math.cos(turned) * speed },
      true,
    );
  }

  destroy(world: RAPIER.World): void {
    world.removeRigidBody(this.body);
  }
}
