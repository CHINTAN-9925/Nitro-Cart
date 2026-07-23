import {
  BOMB,
  MODE_CONFIG,
  TEAM_NONE,
  WeaponType,
  type MatchResultEntry,
  type ObjectiveState,
  type Team,
} from '@nitro-clash/shared';
import type { ServerPlayer } from '../ServerPlayer';
import { resultsByScore, type GameMode, type ModeContext } from './GameMode';

/**
 * Timebomb (detonation tag): one live player carries an armed bomb on a fuse
 * that NEVER resets on a pass — ram someone to hand it off. When the fuse
 * blows the carrier dies (with blast splash around them), every other live
 * player scores a survival point, and the bomb re-arms on a random survivor
 * after a short breather. Last-second passes are the whole game.
 *
 * Free-for-all, respawns on, timer decides the winner (most survival points).
 */
export class TimebombMode implements GameMode {
  readonly id = 'bomb' as const;
  readonly config = MODE_CONFIG.bomb;

  private carrierNetId: number | null = null;
  private fuseDeadline = 0;
  /** Epoch the next arm may happen (initial arm + post-detonation breather). */
  private rearmAt = 0;
  /** Tag-back immunity: the previous carrier can't be re-tagged until this epoch. */
  private immuneNetId: number | null = null;
  private immuneUntil = 0;

  assignTeam(): Team {
    return TEAM_NONE;
  }

  respawns(): boolean {
    return true;
  }

  onKill(_ctx: ModeContext, killer: ServerPlayer | null, _victim: ServerPlayer): void {
    if (killer) killer.kills += 1; // kills tracked, but score is surviving detonations
  }

  private live(ctx: ModeContext): ServerPlayer[] {
    return [...ctx.players()].filter((p) => !p.dead);
  }

  onTick(ctx: ModeContext, now: number): void {
    if (ctx.matchElapsedMs(now) <= 0) return; // fuse only burns once PLAYING starts

    const live = this.live(ctx);
    const carrier = this.carrierNetId !== null ? ctx.playerByNetId(this.carrierNetId) : undefined;

    // Carrier died to combat or left → the bomb fizzles; re-arm after the breather.
    if (this.carrierNetId !== null && (!carrier || carrier.dead)) {
      this.disarm(now);
      return;
    }

    if (this.carrierNetId === null || !carrier) {
      // Arm (or re-arm) on a random live player once the breather has passed.
      // Needs 2+ live karts — solo warm-up shouldn't be a death sentence.
      if (live.length >= 2 && now >= this.rearmAt) {
        const pick = live[Math.floor(Math.random() * live.length)];
        this.carrierNetId = pick.netId;
        this.fuseDeadline = now + BOMB.fuseMs;
        this.immuneNetId = null;
      }
      return;
    }

    // Pass on ram: the first live kart in range takes the bomb. The fuse keeps
    // burning — passing buys YOU time, not the table.
    const cp = carrier.body.translation();
    for (const p of live) {
      if (p.netId === carrier.netId) continue;
      if (p.netId === this.immuneNetId && now < this.immuneUntil) continue;
      const pp = p.body.translation();
      if (Math.hypot(pp.x - cp.x, pp.z - cp.z) <= BOMB.passRadius) {
        this.carrierNetId = p.netId;
        this.immuneNetId = carrier.netId;
        this.immuneUntil = now + BOMB.immunityMs;
        break;
      }
    }

    if (now >= this.fuseDeadline) this.detonate(ctx, now);
  }

  private detonate(ctx: ModeContext, now: number): void {
    const carrier = this.carrierNetId !== null ? ctx.playerByNetId(this.carrierNetId) : undefined;
    this.disarm(now);
    if (!carrier || carrier.dead) return;

    // Splash the neighbours FIRST (the carrier's own death must not gate it),
    // linear falloff to the rim. ctx.damage can itself kill — anyone it fells
    // misses the survival point below, which is exactly the rule.
    const cp = carrier.body.translation();
    for (const p of this.live(ctx)) {
      if (p.netId === carrier.netId) continue;
      const pp = p.body.translation();
      const dist = Math.hypot(pp.x - cp.x, pp.z - cp.z);
      if (dist <= BOMB.blastRadius) {
        ctx.damage(p, BOMB.blastDamage * (1 - dist / BOMB.blastRadius), now);
      }
    }
    ctx.eliminate(carrier, now, WeaponType.BOMB);

    // Everyone still standing outlived the bomb.
    for (const p of this.live(ctx)) p.score += BOMB.survivorPoints;
  }

  private disarm(now: number): void {
    this.carrierNetId = null;
    this.fuseDeadline = 0;
    this.rearmAt = now + BOMB.rearmDelayMs;
    this.immuneNetId = null;
  }

  isMatchOver(): boolean {
    return false; // timer-only — the clock decides
  }

  results(ctx: ModeContext): MatchResultEntry[] {
    return resultsByScore(ctx);
  }

  objectiveWire(_ctx: ModeContext, now: number): ObjectiveState {
    return {
      mode: 'bomb',
      bomb: {
        carrierNetId: this.carrierNetId ?? 255,
        fuseRemainingMs: this.carrierNetId === null ? 0 : Math.max(0, this.fuseDeadline - now),
      },
    };
  }

  reset(): void {
    this.carrierNetId = null;
    this.fuseDeadline = 0;
    this.rearmAt = 0;
    this.immuneNetId = null;
    this.immuneUntil = 0;
  }
}
