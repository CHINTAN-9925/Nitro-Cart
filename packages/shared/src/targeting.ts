import type { Vec3 } from './types';

/** A potential auto-aim victim (horizontal plane only — combat is 2D). */
export interface TargetCandidate {
  netId: number;
  x: number;
  z: number;
}

/** Everything the target picker needs to know about the shooter. */
export interface Shooter {
  x: number;
  z: number;
  /** Heading, radians (same convention as yawFromRotation). */
  yaw: number;
}

/**
 * Pick the kart a fired weapon should auto-aim at: the best candidate inside a
 * view cone of `fovRad` centred on the shooter's heading, within `range`.
 *
 * "Best" is deliberately deterministic rather than random: candidates are
 * scored by how centred they are in the view (60%) and how close (40%), lowest
 * score wins. Deterministic selection is what makes the client-side lock
 * reticle possible — the player can see WHO they'll hit before pressing fire,
 * and aiming becomes a positioning skill instead of a dice roll. The same
 * function runs on the server (authority) and the client (reticle UI) so the
 * two always agree.
 *
 * Returns the winning candidate or null when nothing is in view. Line-of-sight
 * is NOT checked here (no physics access in shared) — callers with a world
 * should verify LOS on the returned pick and fall back to `exclude`-ing it.
 */
export function selectTarget(
  shooter: Shooter,
  candidates: Iterable<TargetCandidate>,
  fovRad: number,
  range: number,
  exclude?: (netId: number) => boolean,
): TargetCandidate | null {
  const halfFov = fovRad / 2;
  let best: TargetCandidate | null = null;
  let bestScore = Infinity;

  for (const c of candidates) {
    if (exclude?.(c.netId)) continue;
    const dx = c.x - shooter.x;
    const dz = c.z - shooter.z;
    const dist = Math.hypot(dx, dz);
    if (dist > range || dist < 1e-3) continue;

    // Bearing to candidate in the yaw convention: forward = (-sin yaw, -cos yaw).
    const bearing = Math.atan2(-dx, -dz);
    const off = Math.abs(wrapAngle(bearing - shooter.yaw));
    if (off > halfFov) continue;

    const score = 0.6 * (off / halfFov) + 0.4 * (dist / range);
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

/** Unit direction (horizontal) from the shooter to a target position. */
export function directionTo(from: Vec3, to: { x: number; z: number }): Vec3 {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const len = Math.hypot(dx, dz) || 1;
  return { x: dx / len, y: 0, z: dz / len };
}

/** Wrap an angle into (-π, π]. */
export function wrapAngle(a: number): number {
  const t = a % (2 * Math.PI);
  return t > Math.PI ? t - 2 * Math.PI : t <= -Math.PI ? t + 2 * Math.PI : t;
}
