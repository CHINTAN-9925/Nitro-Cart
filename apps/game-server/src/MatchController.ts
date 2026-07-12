import {
  COUNTDOWN_S,
  MATCH_DURATION_S,
  MIN_PLAYERS,
  RESULTS_S,
  MatchPhase,
} from '@nitro-clash/shared';

// Dev/eval overrides: start matches with fewer players (2-tab testing, harness)
// and optionally shorten the pre-match countdown (netcode harnesses want the
// karts drivable immediately, without the 10s lobby wait).
const MIN_TO_START = Number(process.env.NITRO_MIN_PLAYERS ?? MIN_PLAYERS);
const COUNTDOWN_MS = Number(process.env.NITRO_COUNTDOWN_S ?? COUNTDOWN_S) * 1000;

/**
 * Server-authoritative FFA match lifecycle:
 *   WAITING → COUNTDOWN → PLAYING → ENDED → (cleanup) → WAITING
 * The room ticks this with the wall clock and current head-count; it exposes the
 * current phase + remaining phase clock for `MatchState` broadcasts, and flags
 * the single tick where a phase transition happened so the room can react
 * (broadcast MatchState / MatchEnd, freeze karts, reset the world).
 */
export class MatchController {
  private phaseVal: MatchPhase = MatchPhase.WAITING;
  private phaseEnd = 0; // ms epoch the current timed phase ends (0 = untimed)

  /** Min players / countdown default to the env-tuned constants; injectable for
   *  deterministic FSM unit tests. Match duration is per-mode (Phase 5). */
  constructor(
    private readonly minPlayers = MIN_TO_START,
    private readonly countdownMs = COUNTDOWN_MS,
    private readonly matchDurationMs = MATCH_DURATION_S * 1000,
  ) {}

  /**
   * End the live match early (a mode win condition fired). No-op unless PLAYING;
   * returns true if it actually transitioned so the room runs end-of-match side
   * effects exactly once.
   */
  forceEnd(now: number): boolean {
    if (this.phaseVal !== MatchPhase.PLAYING) return false;
    this.phaseVal = MatchPhase.ENDED;
    this.phaseEnd = now + RESULTS_S * 1000;
    return true;
  }

  get phase(): MatchPhase {
    return this.phaseVal;
  }

  /** Combat + driving only run while PLAYING. */
  get isPlaying(): boolean {
    return this.phaseVal === MatchPhase.PLAYING;
  }

  /** Milliseconds remaining in the current phase (0 when untimed). */
  clockMs(now: number): number {
    return this.phaseEnd === 0 ? 0 : Math.max(0, this.phaseEnd - now);
  }

  /**
   * Advance the FSM. Returns which one-off transitions fired this tick so the
   * room can broadcast/reset exactly once.
   */
  update(now: number, playerCount: number): { changed: boolean; ended: boolean; cleaned: boolean } {
    const prev = this.phaseVal;
    let ended = false;
    let cleaned = false;

    switch (this.phaseVal) {
      case MatchPhase.WAITING:
        if (playerCount >= this.minPlayers) {
          this.phaseVal = MatchPhase.COUNTDOWN;
          this.phaseEnd = now + this.countdownMs;
        }
        break;

      case MatchPhase.COUNTDOWN:
        if (playerCount < this.minPlayers) {
          this.phaseVal = MatchPhase.WAITING;
          this.phaseEnd = 0;
        } else if (now >= this.phaseEnd) {
          this.phaseVal = MatchPhase.PLAYING;
          this.phaseEnd = now + this.matchDurationMs;
        }
        break;

      case MatchPhase.PLAYING:
        if (now >= this.phaseEnd || playerCount === 0) {
          this.phaseVal = MatchPhase.ENDED;
          this.phaseEnd = now + RESULTS_S * 1000;
          ended = true;
        }
        break;

      case MatchPhase.ENDED:
        // No one left to read the results screen — reset immediately so the
        // next joiner gets a fresh WAITING lobby instead of a spectator slot.
        if (now >= this.phaseEnd || playerCount === 0) {
          this.phaseVal = MatchPhase.WAITING;
          this.phaseEnd = 0;
          cleaned = true;
        }
        break;
    }

    return { changed: this.phaseVal !== prev, ended, cleaned };
  }
}
