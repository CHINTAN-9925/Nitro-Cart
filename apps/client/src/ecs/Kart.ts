import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { KART_PHYSICS, type PlayerInput, type Vec3 } from '@nitro-clash/shared';

const K = KART_PHYSICS;

/**
 * Arcade kart. A Rapier dynamic rigid body driven by forces/impulses, tuned for
 * feel rather than realism. Rendered as a placeholder colored box.
 *
 * Design decisions (arcade feel, not a sim):
 *  - X/Z rotations are locked so the kart can never flip.
 *  - Throttle applies a forward force; braking damps linear velocity.
 *  - Steering sets angular velocity directly (scaled by speed) — far more stable
 *    than raw torque against an unknown inertia tensor, and prevents spin-out.
 *  - Lateral velocity is bled off each step ("grip") so the kart doesn't slide
 *    like it's on ice, and coasts to a stop instead of drifting forever.
 */
export class Kart {
  readonly body: RAPIER.RigidBody;
  readonly mesh: THREE.Group;
  private readonly chassis: THREE.Group;
  private visualRoll = 0;

  constructor(world: RAPIER.World, scene: THREE.Scene, position: Vec3) {
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(position.x, position.y, position.z)
      .setLinearDamping(K.linearDamping)
      .setAngularDamping(K.angularDamping)
      .enabledRotations(false, true, false); // lock pitch/roll — no flipping

    this.body = world.createRigidBody(bodyDesc);

    const colliderDesc = RAPIER.ColliderDesc.cuboid(
      K.colliderHalfExtents.x,
      K.colliderHalfExtents.y,
      K.colliderHalfExtents.z,
    )
      .setMass(K.mass)
      .setFriction(0.5)
      .setRestitution(0.2);
    world.createCollider(colliderDesc, this.body);

    // Render: a group that follows the body, with an inner chassis we can tilt.
    this.mesh = new THREE.Group();
    this.chassis = new THREE.Group();
    const bodyMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1.2, 0.8, 1.8),
      new THREE.MeshStandardMaterial({ color: 0xff4444, metalness: 0.1, roughness: 0.6 }),
    );
    bodyMesh.position.y = 0.4;
    bodyMesh.castShadow = true;
    // A small nose block so orientation is readable while driving.
    const nose = new THREE.Mesh(
      new THREE.BoxGeometry(0.8, 0.4, 0.5),
      new THREE.MeshStandardMaterial({ color: 0x222222 }),
    );
    nose.position.set(0, 0.5, -1.0);
    this.chassis.add(bodyMesh, nose);
    this.mesh.add(this.chassis);
    scene.add(this.mesh);
  }

  applyInput(input: PlayerInput, dt: number): void {
    // Velocity-driven arcade model. We track a signed forward speed and set the
    // body's linear velocity directly along its heading each step. This makes
    // the speed cap exact (no force/damping terminal-velocity surprises) and
    // gives full lateral grip, so the kart can't slide or tunnel through walls.
    const forward = this.getForwardVector(); // horizontal (X/Z rotation locked)
    const v = this.body.linvel();
    let fSpeed = v.x * forward.x + v.z * forward.z; // signed speed along heading

    // --- Throttle / brake / coast ---
    if (input.brake) {
      fSpeed = approach(fSpeed, 0, K.braking * dt);
    } else if (input.throttle > 0) {
      fSpeed += K.acceleration * dt * input.throttle;
    } else if (input.throttle < 0) {
      fSpeed += K.acceleration * dt * input.throttle * K.reverseFactor;
    } else {
      // No throttle: coast down via passive friction.
      fSpeed = approach(fSpeed, 0, K.friction * dt);
    }

    // --- Speed cap (exact) ---
    const maxReverse = K.maxSpeed * K.reverseFactor;
    fSpeed = Math.max(-maxReverse, Math.min(K.maxSpeed, fSpeed));

    // --- Steering: direct angular velocity, reduced at high speed ---
    const speedRatio = Math.min(Math.abs(fSpeed) / K.maxSpeed, 1);
    const effectiveTurn = THREE.MathUtils.lerp(K.turnSpeed, K.turnSpeedAtMaxVel, speedRatio);
    if (Math.abs(input.steering) > 0.05 && Math.abs(fSpeed) > 0.5) {
      // Steering follows travel direction so reversing steers correctly.
      const dir = fSpeed >= 0 ? 1 : -1;
      const yaw = -input.steering * effectiveTurn * dir;
      this.body.setAngvel(new RAPIER.Vector3(0, yaw, 0), true);
    } else {
      // Near-stopped with no steering: bleed residual spin so the kart doesn't
      // rotate in place after a knock.
      const av = this.body.angvel();
      this.body.setAngvel(new RAPIER.Vector3(0, av.y * 0.85, 0), true);
    }

    // --- Apply velocity along heading; keep vertical component for gravity ---
    this.body.setLinvel(new RAPIER.Vector3(forward.x * fSpeed, v.y, forward.z * fSpeed), true);

    // --- Visual: roll the chassis into the turn (mesh only) ---
    const targetRoll = -input.steering * 0.18 * speedRatio;
    this.visualRoll = THREE.MathUtils.lerp(this.visualRoll, targetRoll, Math.min(1, dt * 8));
  }

  getForwardVector(): THREE.Vector3 {
    const r = this.body.rotation();
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    return new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  }

  /** Horizontal speed magnitude (units/sec). */
  getSpeed(): number {
    const v = this.body.linvel();
    return Math.sqrt(v.x * v.x + v.z * v.z);
  }

  /** Signed speed along the heading (negative = reversing). */
  getForwardSpeed(forward = this.getForwardVector()): number {
    const v = this.body.linvel();
    return v.x * forward.x + v.z * forward.z;
  }

  syncMesh(): void {
    const p = this.body.translation();
    const r = this.body.rotation();
    this.mesh.position.set(p.x, p.y, p.z);
    this.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    this.chassis.rotation.z = this.visualRoll;
  }
}

/** Move `current` toward `target` by at most `maxDelta`. */
function approach(current: number, target: number, maxDelta: number): number {
  if (Math.abs(target - current) <= maxDelta) return target;
  return current + Math.sign(target - current) * maxDelta;
}
