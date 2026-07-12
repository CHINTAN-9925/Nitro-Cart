import type RAPIER from '@dimforge/rapier3d-compat';
import {
  SIM_DT,
  applyKartInput,
  yawFromRotation,
  yawToQuat,
  type PlayerInput,
  type Vec3,
} from '@nitro-clash/shared';

/** The local player's authoritative state, extracted from a server snapshot. */
export interface LocalServerState {
  position: Vec3;
  yaw: number;
  velocity: Vec3;
  lastInputSeq: number;
}

/** One predicted step: the input and the transform it produced locally. */
interface PredictedStep {
  seq: number;
  input: PlayerInput;
  position: Vec3;
  yaw: number;
  velocity: Vec3;
}

/** Error bands (metres of true divergence) that decide the correction.
 *
 * Real-browser measurements (headed Chromium, 60 fps, local server): clean
 * driving holds the true divergence under ~0.08m, but the instant the kart
 * grazes map geometry client/server collision timing differs by a tick or two
 * and the error spikes to ~0.7m for a few snapshots before both sides settle
 * against the same surface and re-converge on their own. With HARD_SNAP at
 * 0.5 those transients triggered a rewind *storm* (17 snaps in 6s): each snap
 * reset the body to the server's mid-bounce velocity, cratering forward speed
 * (+12 → -1.7) — the "kart lags when I accelerate" feel. So: hard-snap only on
 * errors collisions can't produce, and require them to PERSIST, since a real
 * desync keeps growing while a collision transient decays. */
const HARD_SNAP = 1.2; // above this: candidate desync — rewind if it persists
const HARD_SNAP_STREAK = 3; // consecutive over-threshold reconciles (~150ms @ 20Hz)
const TELEPORT_SNAP = 4; // above this: unambiguous desync — rewind immediately
const SOFT_CORRECT = 0.05; // above this: gentle positional smoothing; below: ignore
const SOFT_BLEND = 0.7; // fraction of the small error corrected per snapshot
const MAX_SOFT_STEP = 0.25; // cap (m) per snapshot so big transients ease, not pop
const MAX_HISTORY = 240; // ~8s of ticks — bounds memory

/**
 * Client-side prediction + reconciliation for the LOCAL kart only.
 *
 * The subtlety that makes this correct: the client is always several inputs
 * AHEAD of the server's last-processed input, so we must NOT compare the server
 * state to the current predicted position (that "error" is just the distance
 * travelled during the round-trip and would snap every frame). Instead we keep a
 * short history of the transform we predicted at each input seq, and compare the
 * server state to what we predicted AT THAT SAME SEQ. That error is the TRUE
 * divergence — ~0 while client and server agree — so we only rewind and replay
 * when something actually desynced.
 */
export class PredictionManager {
  private history: PredictedStep[] = [];
  private hardStreak = 0;

  /** Record the transform produced by `input` (call AFTER applying + stepping). */
  recordInput(input: PlayerInput, body: RAPIER.RigidBody): void {
    const p = body.translation();
    const v = body.linvel();
    this.history.push({
      seq: input.seq,
      input,
      position: { x: p.x, y: p.y, z: p.z },
      yaw: yawFromRotation(body.rotation()),
      velocity: { x: v.x, y: v.y, z: v.z },
    });
    if (this.history.length > MAX_HISTORY) this.history.shift();
  }

  get pendingCount(): number {
    return this.history.length;
  }

  /** Drop all pending prediction history (e.g. after a respawn teleport). */
  reset(): void {
    this.history.length = 0;
    this.hardStreak = 0;
  }

  /** Returns the TRUE divergence (metres) measured at the acked input seq. */
  reconcile(server: LocalServerState, body: RAPIER.RigidBody, world: RAPIER.World): number {
    // Compare authority against what we predicted at the SAME seq it processed.
    const acked = this.history.find((h) => h.seq === server.lastInputSeq);
    const ref = acked ?? this.history[0];
    const refPos = ref ? ref.position : body.translation();
    const ex = server.position.x - refPos.x;
    const ez = server.position.z - refPos.z;
    const error = Math.hypot(ex, ez);

    // Opt-in reconcile tracing (set window.__NITRO_NETDEBUG__ = true).
    if ((globalThis as unknown as { __NITRO_NETDEBUG__?: boolean }).__NITRO_NETDEBUG__) {
      const first = this.history[0]?.seq ?? -1;
      const last = this.history[this.history.length - 1]?.seq ?? -1;
      console.log(
        `[reconcile] err=${error.toFixed(3)} ack=${server.lastInputSeq} ` +
          `${acked ? 'aligned' : `MISALIGNED(hist ${first}..${last})`} ` +
          `srv=(${server.position.x.toFixed(2)},${server.position.z.toFixed(2)}) ` +
          `ref=(${refPos.x.toFixed(2)},${refPos.z.toFixed(2)}) streak=${this.hardStreak}`,
      );
    }

    // Keep only inputs the server hasn't processed yet.
    this.history = this.history.filter((h) => h.seq > server.lastInputSeq);

    this.hardStreak = error > HARD_SNAP ? this.hardStreak + 1 : 0;

    if (error > TELEPORT_SNAP || this.hardStreak >= HARD_SNAP_STREAK) {
      // Genuine desync (huge, or persisted across several snapshots — collision
      // transients decay by then): rewind to authority and re-simulate
      // unconfirmed inputs through the shared step to rebuild the trajectory.
      this.hardStreak = 0;
      body.setTranslation(server.position, true);
      body.setRotation(yawToQuat(server.yaw), true);
      body.setLinvel(server.velocity, true);
      for (const h of this.history) {
        applyKartInput(body, h.input, SIM_DT);
        world.step();
        const p = body.translation();
        const v = body.linvel();
        h.position = { x: p.x, y: p.y, z: p.z };
        h.yaw = yawFromRotation(body.rotation());
        h.velocity = { x: v.x, y: v.y, z: v.z };
      }
    } else if (error > SOFT_CORRECT) {
      // Divergence below the rewind bands: nudge the whole predicted trajectory
      // toward authority by a fraction of the error, capped per snapshot so even
      // a collision-sized transient eases in over a few snapshots instead of
      // popping. Converges because persistent error keeps re-applying the nudge.
      const scale = Math.min(SOFT_BLEND, MAX_SOFT_STEP / error);
      const ox = ex * scale;
      const oz = ez * scale;
      const p = body.translation();
      body.setTranslation({ x: p.x + ox, y: p.y, z: p.z + oz }, true);
      for (const h of this.history) {
        h.position.x += ox;
        h.position.z += oz;
      }
    }
    // else: within tolerance — leave prediction untouched (no visible change).

    return error;
  }
}
