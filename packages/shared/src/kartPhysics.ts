import RAPIER from '@dimforge/rapier3d-compat';
import { KART_PHYSICS } from './vehicle';
import type { PlayerInput, Vec3 } from './types';

const K = KART_PHYSICS;

/**
 * Per-player movement modifier threaded into the shared step so combat effects
 * that change motion (boost, EMP stun, knockback coast) run identically on the
 * client (local prediction) and the server (authority). Passing these instead
 * of forking the physics is what keeps boost/stun reconcilable.
 */
export interface KartMod {
  /** Multiplies the top-speed cap (boost). Default 1. */
  speedMultiplier?: number;
  /** When true, ignore throttle/steering and just coast + bleed momentum
   *  (EMP stun and the brief window after a knockback impulse). */
  disabled?: boolean;
}

/**
 * THE single source of truth for kart motion.
 *
 * Both the client (prediction) and the server (authority) import THIS function
 * and step Rapier with the SAME `SIM_DT`. If they ever diverge, reconciliation
 * fights the player forever — so nothing kart-physics-related may live anywhere
 * else. It is a pure function of (body, input, dt): given identical inputs from
 * an identical starting state it produces an identical result on both runtimes.
 *
 * Model (velocity-driven arcade, established in Phase 1):
 *  - Track a signed forward speed and set linear velocity directly along the
 *    heading each step. Makes the speed cap exact and gives full lateral grip
 *    (no ice-sliding, no wall-tunneling).
 *  - Steering sets angular velocity directly (scaled by speed) rather than
 *    applying raw torque — stable regardless of the inertia tensor.
 *  - X/Z rotations are locked at body-construction time so the kart never flips.
 */
export function applyKartInput(
  body: RAPIER.RigidBody,
  input: PlayerInput,
  dt: number,
  mod?: KartMod,
): void {
  const v = body.linvel();

  // --- Disabled (stun / knockback): coast on momentum, bleed it, no steering.
  // We deliberately do NOT re-project velocity onto the heading here, so an
  // external knockback impulse survives and reads as a shove instead of being
  // instantly cancelled by the velocity-driven model. ---
  if (mod?.disabled) {
    const speed = Math.hypot(v.x, v.z);
    if (speed > 0) {
      const ns = Math.max(0, speed - K.friction * dt);
      const s = ns / speed;
      body.setLinvel({ x: v.x * s, y: v.y, z: v.z * s }, true);
    }
    const av = body.angvel();
    body.setAngvel({ x: 0, y: av.y * 0.85, z: 0 }, true);
    return;
  }

  const maxSpeed = K.maxSpeed * (mod?.speedMultiplier ?? 1);
  const forward = forwardFromRotation(body.rotation()); // unit, horizontal
  let fSpeed = v.x * forward.x + v.z * forward.z; // signed speed along heading

  // --- Throttle / brake / coast ---
  if (input.brake) {
    fSpeed = approach(fSpeed, 0, K.braking * dt);
  } else if (input.throttle > 0) {
    fSpeed += K.acceleration * dt * input.throttle;
  } else if (input.throttle < 0) {
    fSpeed += K.acceleration * dt * input.throttle * K.reverseFactor;
  } else {
    fSpeed = approach(fSpeed, 0, K.friction * dt); // passive friction coast
  }

  // --- Speed cap (exact) ---
  const maxReverse = maxSpeed * K.reverseFactor;
  fSpeed = Math.max(-maxReverse, Math.min(maxSpeed, fSpeed));

  // --- Steering: direct angular velocity, reduced at high speed ---
  const speedRatio = Math.min(Math.abs(fSpeed) / maxSpeed, 1);
  const effectiveTurn = lerp(K.turnSpeed, K.turnSpeedAtMaxVel, speedRatio);
  if (Math.abs(input.steering) > 0.05 && Math.abs(fSpeed) > 0.5) {
    const dir = fSpeed >= 0 ? 1 : -1; // reversing steers the natural way
    const yaw = -input.steering * effectiveTurn * dir;
    body.setAngvel({ x: 0, y: yaw, z: 0 }, true);
  } else {
    // Near-stopped with no steering: bleed residual spin after a knock.
    const av = body.angvel();
    body.setAngvel({ x: 0, y: av.y * 0.85, z: 0 }, true);
  }

  // --- Apply velocity along heading; keep vertical component for gravity ---
  body.setLinvel({ x: forward.x * fSpeed, y: v.y, z: forward.z * fSpeed }, true);
}

/**
 * Construct a kart rigid body + collider identically on both runtimes. Same
 * collider extents, mass, damping, and locked rotations everywhere.
 */
export function createKartBody(world: RAPIER.World, position: Vec3, yawRad = 0): RAPIER.RigidBody {
  const q = yawToQuat(yawRad);
  const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
    .setTranslation(position.x, position.y, position.z)
    .setRotation(q)
    .setLinearDamping(K.linearDamping)
    .setAngularDamping(K.angularDamping)
    .enabledRotations(false, true, false); // lock pitch/roll — no flipping

  const body = world.createRigidBody(bodyDesc);

  const colliderDesc = RAPIER.ColliderDesc.cuboid(
    K.colliderHalfExtents.x,
    K.colliderHalfExtents.y,
    K.colliderHalfExtents.z,
  )
    .setMass(K.mass)
    .setFriction(0.5)
    .setRestitution(0.2);
  world.createCollider(colliderDesc, body);

  return body;
}

/** Horizontal (XZ) unit heading vector from a body rotation quaternion. */
export function forwardFromRotation(r: RAPIER.Rotation): Vec3 {
  // Rotate (0,0,-1) by the quaternion. Pitch/roll are locked so the result is
  // effectively horizontal; we zero Y and renormalize for numerical safety.
  const { x, y, z, w } = r;
  let fx = -2 * (x * z + w * y);
  let fz = -(1 - 2 * (x * x + y * y));
  const len = Math.hypot(fx, fz) || 1;
  fx /= len;
  fz /= len;
  return { x: fx, y: 0, z: fz };
}

/** Yaw (radians about +Y) -> unit quaternion. */
export function yawToQuat(yawRad: number): { x: number; y: number; z: number; w: number } {
  return { x: 0, y: Math.sin(yawRad / 2), z: 0, w: Math.cos(yawRad / 2) };
}

/**
 * Extract the yaw angle (radians) from a body rotation quaternion, normalized
 * to (-π, π]. For yaw-only rotations (pitch/roll locked) this inverts
 * {@link yawToQuat} up to quaternion sign — the identical rotation — so
 * orientation round-trips over the wire.
 *
 * The normalization is load-bearing: 2·atan2 spans (-2π, 2π], but the snapshot
 * codec quantizes yaw into an int16 that only covers ±π. An un-wrapped yaw
 * (e.g. a 225° spawn = 3.93 rad) would CLAMP to π on the wire, telling clients
 * a heading up to 45° off — which made predicted karts drive on a different
 * bearing than the server and rubber-band harder the faster they went.
 */
export function yawFromRotation(r: RAPIER.Rotation): number {
  const a = 2 * Math.atan2(r.y, r.w);
  return a > Math.PI ? a - 2 * Math.PI : a <= -Math.PI ? a + 2 * Math.PI : a;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Move `current` toward `target` by at most `maxDelta`. */
function approach(current: number, target: number, maxDelta: number): number {
  if (Math.abs(target - current) <= maxDelta) return target;
  return current + Math.sign(target - current) * maxDelta;
}
