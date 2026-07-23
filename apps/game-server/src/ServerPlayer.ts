import type RAPIER from '@dimforge/rapier3d-compat';
import type { WebSocket } from 'ws';
import type { PlayerInput, Team, WeaponType } from '@nitro-clash/shared';

/**
 * Authoritative per-player state on the server. The `body` is the source of
 * truth for position — the server NEVER trusts a client-reported position, only
 * its inputs. Phase 3 activates the combat fields and adds weapon/effect state.
 */
export interface ServerPlayer {
  id: string; // UUID (per-connection)
  netId: number; // 1-byte wire identity
  /** Backend account id (from the API), if the client authenticated. Drives
   *  persistent match reporting; undefined for anonymous direct-connects. */
  accountId?: string;
  /** Account display name, shown in kill feed / scoreboard when present. */
  displayName?: string;
  /** Synthetic practice dummy (dev NITRO_DEMO_BOT): doesn't collect pickups. */
  isBot?: boolean;
  socket: WebSocket;
  body: RAPIER.RigidBody;
  active: boolean; // false once removed (guards deferred/latency callbacks)

  /** Bounded queue of pending inputs; one is drained per tick. */
  inputQueue: PlayerInput[];
  lastInputSeq: number;
  /** Last input applied — re-used to extrapolate through a starved tick. */
  lastInput: PlayerInput | null;

  // ---- Combat state (Phase 3) ----
  health: number;
  weapon: WeaponType | null;
  ammo: number;
  /** Displayed score: kills (FFA/TDM/BR) or objective points (KotH). */
  score: number;
  kills: number;
  /** Loop bonuses (heat bounty, revenge). Kill-scored modes fold this into
   *  score (= kills + bonusScore) so bonuses survive later kills. */
  bonusScore: number;
  deaths: number;
  /** Team id (Phase 5): 0=none/FFA, 1=red, 2=blue. Set by the active GameMode. */
  team: Team;

  /** Dead players are frozen (body disabled) and immune until they respawn. */
  dead: boolean;
  respawnAt: number; // ms epoch when a dead player respawns (0 = n/a)

  /** Cooldown gate for repeat-fire weapons (machine gun). */
  lastFireTime: number;
  /** Edge tracking so single-use weapons fire once per fire-press, not per tick. */
  firePressed: boolean;

  // Active effects (ms epoch expiries; 0 = inactive).
  shieldExpiry: number;
  shieldHits: number; // charges remaining while shielded
  boostExpiry: number;
  /** Steering/throttle ignored until this time (EMP stun or knockback coast). */
  disabledUntil: number;

  /** Per-victim ram-damage cooldown (attacker netId view). */
  ramCooldown: Map<number, number>;

  // ---- In-match loops (heat / nemesis / style) ----
  /** Kills since last death — drives the heat tier in the status byte. */
  streak: number;
  /** netId of whoever last killed this player (revenge target), or null. */
  lastKilledBy: number | null;
  /** Style meter 0–100; full = Nitro Nova armed. */
  style: number;
  /** ms epoch this kart left the ground (0 = grounded) — airtime style. */
  airborneSince: number;
  /** Edge tracking for the ultimate button (fires once per press). */
  ultPressed: boolean;

  // ---- Netcode diagnostics (logged by the [stats] line; no gameplay effect) ----
  /** Ticks where the input queue was empty and lastInput was re-applied. */
  dbgStarvedTicks: number;
  /** Ticks where a fresh queued input was applied. */
  dbgFreshTicks: number;
}
