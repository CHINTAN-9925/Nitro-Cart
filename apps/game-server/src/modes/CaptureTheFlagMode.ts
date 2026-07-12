import {
  CTF,
  MODE_CONFIG,
  TEAM_RED,
  TEAM_BLUE,
  balanceTeam,
  ctfCanCapture,
  type FlagState,
  type MatchResultEntry,
  type ObjectiveState,
  type Team,
} from '@nitro-clash/shared';
import type { ServerPlayer } from '../ServerPlayer';
import type { GameMode, ModeContext } from './GameMode';
import { countTeams, teamResults } from './TeamDeathmatchMode';

interface Flag {
  team: Team; // whose base this flag defends
  home: { x: number; z: number };
  x: number;
  z: number;
  carrierNetId: number | null;
  atHome: boolean;
  droppedAt: number; // ms epoch a dropped flag started its return timer
}

/**
 * Capture the Flag: grab the enemy flag and bring it to your base while your own
 * flag is home. Killing the carrier drops the flag (auto-returns after a delay).
 * First team to the capture cap wins. All flag state is server-authoritative.
 */
export class CaptureTheFlagMode implements GameMode {
  readonly id = 'ctf' as const;
  readonly config = MODE_CONFIG.ctf;
  private teamScores: [number, number] = [0, 0];
  private flags: Flag[] = [];

  private ensureFlags(ctx: ModeContext): void {
    if (this.flags.length) return;
    const halfZ = ctx.map.size[1] / 2 - 6;
    this.flags = [
      { team: TEAM_RED, home: { x: 0, z: -halfZ }, x: 0, z: -halfZ, carrierNetId: null, atHome: true, droppedAt: 0 },
      { team: TEAM_BLUE, home: { x: 0, z: halfZ }, x: 0, z: halfZ, carrierNetId: null, atHome: true, droppedAt: 0 },
    ];
  }

  assignTeam(ctx: ModeContext): Team {
    const { red, blue } = countTeams(ctx);
    return balanceTeam(red, blue);
  }

  respawns(): boolean {
    return true;
  }

  private ownFlagHome(team: Team): boolean {
    const flag = this.flags.find((f) => f.team === team);
    return flag ? flag.atHome : true;
  }

  private returnFlag(flag: Flag): void {
    flag.x = flag.home.x;
    flag.z = flag.home.z;
    flag.carrierNetId = null;
    flag.atHome = true;
    flag.droppedAt = 0;
  }

  onKill(_ctx: ModeContext, _killer: ServerPlayer | null, victim: ServerPlayer): void {
    // Dropping a carried flag where the carrier fell.
    const carried = this.flags.find((f) => f.carrierNetId === victim.netId);
    if (carried) {
      const p = victim.body.translation();
      carried.x = p.x;
      carried.z = p.z;
      carried.carrierNetId = null;
      carried.atHome = false;
      carried.droppedAt = Date.now();
    }
  }

  onTick(ctx: ModeContext, now: number): void {
    this.ensureFlags(ctx);

    // 1. Update carried flags; auto-return long-dropped flags.
    for (const flag of this.flags) {
      if (flag.carrierNetId !== null) {
        const carrier = ctx.playerByNetId(flag.carrierNetId);
        if (!carrier || carrier.dead) {
          // Carrier vanished (disconnect) without an onKill drop.
          flag.carrierNetId = null;
          flag.atHome = false;
          flag.droppedAt = now;
        } else {
          const p = carrier.body.translation();
          flag.x = p.x;
          flag.z = p.z;
        }
      } else if (!flag.atHome && now - flag.droppedAt >= CTF.flagReturnMs) {
        this.returnFlag(flag);
      }
    }

    // 2. Player interactions with flags.
    for (const player of ctx.players()) {
      if (player.dead || player.team === 0) continue;
      const pp = player.body.translation();
      for (const flag of this.flags) {
        const near = Math.hypot(pp.x - flag.x, pp.z - flag.z) <= CTF.grabRadius;
        if (flag.team === player.team) {
          // Touching your own dropped flag returns it home instantly.
          if (!flag.atHome && flag.carrierNetId === null && near) this.returnFlag(flag);
        } else if (flag.carrierNetId === null && near) {
          // Grab the enemy flag.
          flag.carrierNetId = player.netId;
          flag.atHome = false;
        }
      }

      // 3. Capture: carrying the enemy flag home while your own flag is home.
      const carried = this.flags.find((f) => f.carrierNetId === player.netId);
      if (carried && ctfCanCapture(this.ownFlagHome(player.team))) {
        const base = this.flags.find((f) => f.team === player.team)!.home;
        if (Math.hypot(pp.x - base.x, pp.z - base.z) <= CTF.grabRadius) {
          this.teamScores[player.team - 1] += 1;
          player.score += 1; // personal captures
          this.returnFlag(carried);
        }
      }
    }
  }

  isMatchOver(): boolean {
    return this.teamScores[0] >= CTF.capturesToWin || this.teamScores[1] >= CTF.capturesToWin;
  }

  results(ctx: ModeContext): MatchResultEntry[] {
    return teamResults(ctx, (t) => (t === 0 ? 0 : this.teamScores[t - 1]));
  }

  objectiveWire(): ObjectiveState {
    const flags: FlagState[] = this.flags.map((f) => ({
      team: f.team,
      carrierNetId: f.carrierNetId,
      position: { x: f.x, y: 0, z: f.z },
      atHome: f.atHome,
    }));
    return { mode: 'ctf', teamScores: [...this.teamScores] as [number, number], flags };
  }

  reset(): void {
    this.teamScores = [0, 0];
    this.flags = [];
  }
}
