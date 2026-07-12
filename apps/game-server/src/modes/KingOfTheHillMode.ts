import {
  KOTH,
  MODE_CONFIG,
  SIM_DT,
  TEAM_NONE,
  kothZoneAt,
  type MatchResultEntry,
  type ObjectiveState,
  type Team,
} from '@nitro-clash/shared';
import type { ServerPlayer } from '../ServerPlayer';
import { resultsByScore, type GameMode, type ModeContext } from './GameMode';

/**
 * King of the Hill: a control zone that relocates on a schedule. A LONE occupant
 * earns points per second; a contested zone (2+) scores nobody. First to the
 * point cap wins. Free-for-all (no teams).
 */
export class KingOfTheHillMode implements GameMode {
  readonly id = 'koth' as const;
  readonly config = MODE_CONFIG.koth;
  /** Fractional point accumulator per netId (player.score is the floored int). */
  private acc = new Map<number, number>();
  private controller = 255; // netId of the current sole occupant, 255 = none/contested

  assignTeam(): Team {
    return TEAM_NONE;
  }

  respawns(): boolean {
    return true;
  }

  onKill(_ctx: ModeContext, killer: ServerPlayer | null, _victim: ServerPlayer): void {
    if (killer) killer.kills += 1; // kills tracked, but score is hill points
  }

  private zoneAt(ctx: ModeContext, now: number): { x: number; z: number } {
    const index = Math.floor(ctx.matchElapsedMs(now) / KOTH.relocateMs);
    return kothZoneAt(index, ctx.map.size);
  }

  onTick(ctx: ModeContext, now: number): void {
    const zone = this.zoneAt(ctx, now);
    const occupants: ServerPlayer[] = [];
    for (const p of ctx.players()) {
      if (p.dead) continue;
      const pp = p.body.translation();
      if (Math.hypot(pp.x - zone.x, pp.z - zone.z) <= KOTH.zoneRadius) occupants.push(p);
    }

    if (occupants.length === 1) {
      const king = occupants[0];
      const next = (this.acc.get(king.netId) ?? 0) + KOTH.pointsPerSecond * SIM_DT;
      this.acc.set(king.netId, next);
      king.score = Math.floor(next);
      this.controller = king.netId;
    } else {
      this.controller = 255; // empty or contested
    }
  }

  isMatchOver(ctx: ModeContext): boolean {
    for (const p of ctx.players()) if (p.score >= KOTH.scoreToWin) return true;
    return false;
  }

  results(ctx: ModeContext): MatchResultEntry[] {
    return resultsByScore(ctx);
  }

  objectiveWire(ctx: ModeContext, now: number): ObjectiveState {
    const zone = this.zoneAt(ctx, now);
    return {
      mode: 'koth',
      hill: { position: { x: zone.x, y: 0, z: zone.z }, radius: KOTH.zoneRadius, controller: this.controller },
    };
  }

  reset(): void {
    this.acc.clear();
    this.controller = 255;
  }
}
