import { MODE_CONFIG, TEAM_NONE, type MatchResultEntry, type ObjectiveState, type Team } from '@nitro-clash/shared';
import type { ServerPlayer } from '../ServerPlayer';
import { resultsByScore, type GameMode, type ModeContext } from './GameMode';

/**
 * Free-for-all: the Phase 3 model, now expressed as a GameMode. Every kill is a
 * personal point; the timer alone ends the match; no teams, no objective.
 */
export class FfaMode implements GameMode {
  readonly id = 'ffa' as const;
  readonly config = MODE_CONFIG.ffa;

  assignTeam(): Team {
    return TEAM_NONE;
  }

  respawns(): boolean {
    return true;
  }

  onKill(_ctx: ModeContext, killer: ServerPlayer | null, _victim: ServerPlayer): void {
    if (killer) {
      killer.kills += 1;
      // Fold in loop bonuses (heat bounty / revenge) so they survive later kills.
      killer.score = killer.kills + killer.bonusScore;
    }
  }

  onTick(): void {
    /* no objective */
  }

  isMatchOver(): boolean {
    return false; // timer only
  }

  results(ctx: ModeContext): MatchResultEntry[] {
    return resultsByScore(ctx);
  }

  objectiveWire(): ObjectiveState | null {
    return null;
  }

  reset(): void {
    /* stateless */
  }
}
