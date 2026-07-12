import type { Vec3, WirePlayer } from '@nitro-clash/shared';
import type { SnapshotBuffer } from './SnapshotBuffer';

export interface RemoteTransform {
  position: Vec3;
  yaw: number;
}

/** Distance (units) between two snapshots that reads as a teleport, not motion. */
const TELEPORT_THRESHOLD = 5;

/**
 * Renders remote karts at `now - INTERP_DELAY` by interpolating between the two
 * snapshots that bracket that time. The delay buys a cushion of buffered
 * snapshots so playback stays smooth despite jittery arrival — at the cost of
 * showing remotes slightly in the past (never the local player, who is
 * predicted).
 */
export class InterpolationManager {
  /** ~100ms — a couple of snapshot intervals of headroom. */
  constructor(private readonly delay = 100) {}

  interpolate(buffer: SnapshotBuffer, renderTime: number): Map<number, RemoteTransform> {
    const out = new Map<number, RemoteTransform>();
    const interpTime = renderTime - this.delay;
    const { before, after } = buffer.getBracketing(interpTime);

    // Not enough history to interpolate — snap to whatever single sample exists.
    if (!before || !after) {
      const only = after ?? before;
      if (only) for (const p of only.snap.players) out.set(p.netId, snap(p));
      return out;
    }

    const span = after.time - before.time;
    const t = span > 0 ? clamp01((interpTime - before.time) / span) : 1;
    const beforeById = new Map(before.snap.players.map((p) => [p.netId, p]));

    for (const pa of after.snap.players) {
      const pb = beforeById.get(pa.netId);
      if (!pb) {
        out.set(pa.netId, snap(pa)); // newly appeared — snap
        continue;
      }
      const dist = Math.hypot(pa.position.x - pb.position.x, pa.position.z - pb.position.z);
      if (dist > TELEPORT_THRESHOLD) {
        out.set(pa.netId, snap(pa)); // respawn/teleport — don't sweep across the map
        continue;
      }
      out.set(pa.netId, {
        position: lerpVec3(pb.position, pa.position, t),
        yaw: lerpAngle(pb.yaw, pa.yaw, t),
      });
    }
    return out;
  }
}

function snap(p: WirePlayer): RemoteTransform {
  return { position: p.position, yaw: p.yaw };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
}

/** Interpolate angles along the shortest arc. */
function lerpAngle(a: number, b: number, t: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
