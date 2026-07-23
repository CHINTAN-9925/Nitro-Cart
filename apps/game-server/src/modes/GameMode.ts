import type {
  ArenaMap,
  GameModeId,
  MatchResultEntry,
  ModeConfig,
  ObjectiveState,
  Team,
  WeaponType,
} from '@nitro-clash/shared';
import type { ServerPlayer } from '../ServerPlayer';

/**
 * The read/mutate surface a GameMode is given by the GameRoom. The room owns the
 * physics world, sockets, and combat; a mode never touches Rapier directly — it
 * reads player state and requests damage/eliminations through this context. This
 * keeps every mode a pure-ish rules object that the eval can drive headlessly.
 */
export interface ModeContext {
  readonly map: ArenaMap;
  /** All connected players (living or dead). */
  players(): IterableIterator<ServerPlayer>;
  playerByNetId(netId: number): ServerPlayer | undefined;
  /** Milliseconds since the PLAYING phase began (0 before it starts). */
  matchElapsedMs(now: number): number;
  /** Apply splash-style damage (no knockback) from a hazard/zone; attacker-less. */
  damage(victim: ServerPlayer, amount: number, now: number): void;
  /** Instantly eliminate a player (hazard/void/zone kill), no killer credited.
   *  `weapon` labels the kill-feed chip (e.g. the Timebomb's blast). */
  eliminate(victim: ServerPlayer, now: number, weapon?: WeaponType): void;
}

/**
 * A game mode: assigns teams, scores kills/objectives, decides respawn policy and
 * the win condition, and produces the objective wire state + final results. The
 * GameRoom delegates all of these so adding a mode never touches the combat core.
 */
export interface GameMode {
  readonly id: GameModeId;
  readonly config: ModeConfig;

  /** Team for a joining/re-spawning player (TEAM_NONE for FFA modes). */
  assignTeam(ctx: ModeContext, player: ServerPlayer): Team;

  /** Do dead players respawn? (Battle Royale = one life.) */
  respawns(): boolean;

  /** A kill happened (killer may be null for environment kills). Update scoring. */
  onKill(ctx: ModeContext, killer: ServerPlayer | null, victim: ServerPlayer): void;

  /** Per-tick objective logic (hill scoring, flags, safe-zone). */
  onTick(ctx: ModeContext, now: number): void;

  /** True once a win condition is met — the room ends the match early. */
  isMatchOver(ctx: ModeContext, now: number): boolean;

  /** Final standings, best-first (drives MatchEnd + ranked/XP reporting). */
  results(ctx: ModeContext): MatchResultEntry[];

  /** Objective state to broadcast (null for FFA, which has none). */
  objectiveWire(ctx: ModeContext, now: number): ObjectiveState | null;

  /** Reset per-match mode state (called on room reset between matches). */
  reset(ctx: ModeContext): void;
}

/** Default results: standings by displayed score, then kills, then fewest deaths. */
export function resultsByScore(ctx: ModeContext): MatchResultEntry[] {
  return [...ctx.players()]
    .map((p) => ({ netId: p.netId, score: p.score, kills: p.kills, deaths: p.deaths }))
    .sort((a, b) => b.score - a.score || b.kills - a.kills || a.deaths - b.deaths);
}
