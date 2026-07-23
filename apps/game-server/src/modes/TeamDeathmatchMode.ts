import {
  MODE_CONFIG,
  TEAM_RED,
  TEAM_BLUE,
  balanceTeam,
  type MatchResultEntry,
  type ObjectiveState,
  type Team,
} from '@nitro-clash/shared';
import type { ServerPlayer } from '../ServerPlayer';
import type { GameMode, ModeContext } from './GameMode';

/** Shared team bookkeeping for two-team modes (TDM, CTF). */
export function countTeams(ctx: ModeContext): { red: number; blue: number } {
  let red = 0;
  let blue = 0;
  for (const p of ctx.players()) {
    if (p.team === TEAM_RED) red += 1;
    else if (p.team === TEAM_BLUE) blue += 1;
  }
  return { red, blue };
}

/** Standings for a team mode: winning team first, then personal kills. */
export function teamResults(ctx: ModeContext, teamScore: (t: Team) => number): MatchResultEntry[] {
  return [...ctx.players()]
    .map((p) => ({ netId: p.netId, score: p.score, kills: p.kills, deaths: p.deaths, team: p.team }))
    .sort(
      (a, b) => teamScore(b.team) - teamScore(a.team) || b.kills - a.kills || a.deaths - b.deaths,
    )
    .map(({ team: _t, ...r }) => r);
}

/**
 * Team Deathmatch: two balanced teams; each kill scores for the killer's team.
 * First team to the score cap (or the higher team at time) wins.
 */
export class TeamDeathmatchMode implements GameMode {
  readonly id = 'tdm' as const;
  readonly config = MODE_CONFIG.tdm;
  private teamScores: [number, number] = [0, 0]; // [red, blue]

  assignTeam(ctx: ModeContext): Team {
    const { red, blue } = countTeams(ctx);
    return balanceTeam(red, blue);
  }

  respawns(): boolean {
    return true;
  }

  onKill(_ctx: ModeContext, killer: ServerPlayer | null, victim: ServerPlayer): void {
    if (!killer) return;
    killer.kills += 1;
    // Fold in loop bonuses (heat bounty / revenge) so they survive later kills.
    killer.score = killer.kills + killer.bonusScore;
    // Only credit the team when the kill was cross-team (guard team-kills).
    if (killer.team !== victim.team && killer.team !== 0) {
      this.teamScores[killer.team - 1] += 1;
    }
  }

  onTick(): void {
    /* scoring is on-kill */
  }

  isMatchOver(): boolean {
    return this.teamScores[0] >= this.config.scoreToWin || this.teamScores[1] >= this.config.scoreToWin;
  }

  results(ctx: ModeContext): MatchResultEntry[] {
    return teamResults(ctx, (t) => (t === 0 ? 0 : this.teamScores[t - 1]));
  }

  objectiveWire(): ObjectiveState {
    return { mode: 'tdm', teamScores: [...this.teamScores] as [number, number] };
  }

  reset(): void {
    this.teamScores = [0, 0];
  }
}
