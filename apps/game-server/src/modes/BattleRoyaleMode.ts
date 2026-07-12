import {
  BR,
  MODE_CONFIG,
  SIM_DT,
  TEAM_NONE,
  brSafeRadius,
  type MatchResultEntry,
  type ObjectiveState,
  type Team,
} from '@nitro-clash/shared';
import type { ServerPlayer } from '../ServerPlayer';
import type { GameMode, ModeContext } from './GameMode';

/**
 * Battle Royale: one life, a shrinking safe zone (damage-over-time outside it),
 * last kart standing wins. Placement is the reverse of the elimination order.
 */
export class BattleRoyaleMode implements GameMode {
  readonly id = 'br' as const;
  readonly config = MODE_CONFIG.br;
  private eliminated: number[] = []; // netIds, in the order they died

  assignTeam(): Team {
    return TEAM_NONE;
  }

  respawns(): boolean {
    return false; // one life
  }

  onKill(_ctx: ModeContext, killer: ServerPlayer | null, victim: ServerPlayer): void {
    if (killer) {
      killer.kills += 1;
      killer.score = killer.kills;
    }
    if (!this.eliminated.includes(victim.netId)) this.eliminated.push(victim.netId);
  }

  onTick(ctx: ModeContext, now: number): void {
    const radius = brSafeRadius(ctx.matchElapsedMs(now), ctx.map.size);
    for (const p of ctx.players()) {
      if (p.dead) continue;
      const pp = p.body.translation();
      // Zone is centered on the arena origin.
      if (Math.hypot(pp.x, pp.z) > radius) {
        ctx.damage(p, BR.outsideDps * SIM_DT, now);
      }
    }
  }

  private livingCount(ctx: ModeContext): number {
    let n = 0;
    for (const p of ctx.players()) if (!p.dead) n += 1;
    return n;
  }

  isMatchOver(ctx: ModeContext): boolean {
    // Over once at most one kart survives (and at least one elimination happened,
    // so a lone late-joiner in an empty room doesn't insta-win the lobby).
    return this.livingCount(ctx) <= 1 && this.eliminated.length > 0;
  }

  results(ctx: ModeContext): MatchResultEntry[] {
    const byId = new Map([...ctx.players()].map((p) => [p.netId, p]));
    const survivors = [...ctx.players()]
      .filter((p) => !p.dead)
      .sort((a, b) => b.kills - a.kills)
      .map((p) => p.netId);
    const order = [...survivors, ...[...this.eliminated].reverse()];
    const seen = new Set<number>();
    const out: MatchResultEntry[] = [];
    for (const netId of order) {
      if (seen.has(netId)) continue;
      seen.add(netId);
      const p = byId.get(netId);
      if (p) out.push({ netId: p.netId, score: p.score, kills: p.kills, deaths: p.deaths });
    }
    return out;
  }

  objectiveWire(ctx: ModeContext, now: number): ObjectiveState {
    return { mode: 'br', safeRadius: brSafeRadius(ctx.matchElapsedMs(now), ctx.map.size) };
  }

  reset(): void {
    this.eliminated = [];
  }
}
