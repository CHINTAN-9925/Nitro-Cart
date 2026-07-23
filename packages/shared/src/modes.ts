// Game-mode definitions + the provider-independent math each mode needs. The
// server (GameRoom + apps/game-server/src/modes/*) is authority for all mode
// state; these pure helpers let both runtimes agree on numbers and let the eval
// harness unit-test the rules without a physics world.

export type GameModeId = 'ffa' | 'tdm' | 'ctf' | 'koth' | 'br' | 'bomb';

/** Team id on the wire. 0 = no team (FFA / free agents). */
export type Team = 0 | 1 | 2;
export const TEAM_NONE: Team = 0;
export const TEAM_RED: Team = 1;
export const TEAM_BLUE: Team = 2;

export interface ModeConfig {
  id: GameModeId;
  name: string;
  /** Match length in seconds (the timer cap; a mode may end earlier on its win condition). */
  durationS: number;
  maxPlayers: number;
  /** Do dead players respawn? (Battle Royale = one life.) */
  respawns: boolean;
  /** Two-team mode (TDM/CTF) vs. free-for-all (FFA/KotH/BR). */
  teams: boolean;
  /** Primary score-to-win (kills for TDM, captures for CTF, hill points for KotH). 0 = timer only. */
  scoreToWin: number;
}

export const MODE_CONFIG: Record<GameModeId, ModeConfig> = {
  ffa: { id: 'ffa', name: 'Free For All', durationS: 180, maxPlayers: 12, respawns: true, teams: false, scoreToWin: 0 },
  tdm: { id: 'tdm', name: 'Team Deathmatch', durationS: 240, maxPlayers: 12, respawns: true, teams: true, scoreToWin: 30 },
  ctf: { id: 'ctf', name: 'Capture the Flag', durationS: 300, maxPlayers: 12, respawns: true, teams: true, scoreToWin: 3 },
  koth: { id: 'koth', name: 'King of the Hill', durationS: 240, maxPlayers: 12, respawns: true, teams: false, scoreToWin: 150 },
  br: { id: 'br', name: 'Battle Royale', durationS: 300, maxPlayers: 12, respawns: false, teams: false, scoreToWin: 0 },
  bomb: { id: 'bomb', name: 'Timebomb', durationS: 240, maxPlayers: 12, respawns: true, teams: false, scoreToWin: 0 },
};

export function isGameModeId(s: string): s is GameModeId {
  return s in MODE_CONFIG;
}

// ---- Team assignment (TDM / CTF) ----

/** Assign the next joiner to the smaller team (ties → red), keeping teams within 1. */
export function balanceTeam(redCount: number, blueCount: number): Team {
  return redCount <= blueCount ? TEAM_RED : TEAM_BLUE;
}

/** The team a spawn belongs to, so team modes spawn players on their own side. */
export function teamOfSpawnIndex(index: number): Team {
  return index % 2 === 0 ? TEAM_RED : TEAM_BLUE;
}

// ---- Team Deathmatch ----

export const TDM = { scoreToWin: MODE_CONFIG.tdm.scoreToWin };

// ---- Capture the Flag ----

export const CTF = {
  capturesToWin: MODE_CONFIG.ctf.scoreToWin,
  /** A dropped flag auto-returns to base after this long untouched (ms). */
  flagReturnMs: 15_000,
  /** Pickup/capture proximity to a flag or base (units). */
  grabRadius: 2.0,
};

/** A team may only capture (score) while its OWN flag is safe at home. */
export function ctfCanCapture(ownFlagAtHome: boolean): boolean {
  return ownFlagAtHome;
}

// ---- Timebomb (detonation tag) ----

export const BOMB = {
  /** The fuse: seconds of life the carrier has to pass the bomb (it never resets on a pass). */
  fuseMs: 20_000,
  /** Ram distance that transfers the bomb (units, centre-to-centre). */
  passRadius: 1.8,
  /** After a pass the PREVIOUS carrier can't be tagged back for this long. */
  immunityMs: 1_500,
  /** Delay before the bomb re-arms on a random survivor after a detonation. */
  rearmDelayMs: 3_000,
  /** Blast splash on everyone else near the detonation (linear falloff to the rim). */
  blastRadius: 6,
  blastDamage: 60,
  /** Score for every live non-carrier when the bomb goes off. */
  survivorPoints: 1,
};

// ---- King of the Hill ----

export const KOTH = {
  zoneRadius: 5,
  relocateMs: 45_000,
  scoreToWin: MODE_CONFIG.koth.scoreToWin,
  /** Points awarded per second of uncontested control. */
  pointsPerSecond: 1,
};

/**
 * Deterministic hill position for the Nth relocation, within the arena bounds
 * (kept off the walls by a margin). Pure so client + server + tests agree.
 */
export function kothZoneAt(index: number, mapSize: [number, number]): { x: number; z: number } {
  // Small integer hash → two [0,1) values (mulberry32-style).
  let s = (index * 0x9e3779b1 + 0x85ebca6b) >>> 0;
  const rand = (): number => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const margin = KOTH.zoneRadius + 3;
  const halfW = mapSize[0] / 2 - margin;
  const halfH = mapSize[1] / 2 - margin;
  return { x: (rand() * 2 - 1) * halfW, z: (rand() * 2 - 1) * halfH };
}

// ---- Battle Royale ----

export const BR = {
  /** The safe zone shrinks one step every interval. */
  shrinkIntervalMs: 60_000,
  /** Fraction of the starting radius removed each step. */
  shrinkStep: 0.18,
  /** Smallest the safe radius ever gets (fraction of start). */
  minRadiusFrac: 0.12,
  /** Damage-per-second taken while outside the safe zone. */
  outsideDps: 10,
};

/** The starting safe radius (covers the whole arena) for a map. */
export function brStartRadius(mapSize: [number, number]): number {
  return Math.min(mapSize[0], mapSize[1]) / 2;
}

/** The current safe-zone radius given elapsed match time (ms). Monotonic shrink. */
export function brSafeRadius(elapsedMs: number, mapSize: [number, number]): number {
  const start = brStartRadius(mapSize);
  const steps = Math.floor(Math.max(0, elapsedMs) / BR.shrinkIntervalMs);
  const frac = Math.max(BR.minRadiusFrac, 1 - steps * BR.shrinkStep);
  return start * frac;
}
