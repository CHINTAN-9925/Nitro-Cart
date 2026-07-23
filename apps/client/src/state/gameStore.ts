import { createStore } from 'zustand/vanilla';
import type { WeaponType, MatchResultEntry, ObjectiveState } from '@nitro-clash/shared';
import { MATCH_DURATION_S, MatchPhase } from '@nitro-clash/shared';

export interface KillFeedEntry {
  id: number;
  killer: string;
  victim: string;
  /** Killing-blow weapon (null = environment — "the arena"). */
  weapon: WeaponType | null;
  own: boolean;
}

export interface ScoreRow {
  netId: number;
  name: string;
  kills: number;
  deaths: number;
  score: number;
  isLocal: boolean;
}

export interface DeathState {
  active: boolean;
  killerName: string;
}

export interface GameUIState {
  speed: number; // units/sec
  fps: number;
  health: number;
  weapon: WeaponType | null;
  ammo: number;
  score: number;
  /** Style meter 0–100 + whether the Nitro Nova ultimate is armed. */
  style: number;
  novaReady: boolean;
  kills: KillFeedEntry[];
  matchTime: number; // seconds remaining (drives the HUD timer)

  // Phase 3 combat/lifecycle UI.
  matchPhase: MatchPhase;
  scoreboard: ScoreRow[];
  results: MatchResultEntry[] | null; // populated at match end
  death: DeathState;
  /** Mode-specific objective state (Phase 5): team scores, flags, hill, safe-zone. */
  objective: ObjectiveState | null;

  setSpeed: (s: number) => void;
  setFps: (f: number) => void;
  setHealth: (h: number) => void;
  setWeapon: (w: WeaponType | null, ammo: number) => void;
  setScore: (s: number) => void;
  setStyle: (style: number, novaReady: boolean) => void;
  setMatchTime: (t: number) => void;
  addKill: (killer: string, victim: string, weapon: WeaponType | null, own: boolean) => void;
  setMatchPhase: (p: MatchPhase) => void;
  setScoreboard: (rows: ScoreRow[]) => void;
  setResults: (r: MatchResultEntry[] | null) => void;
  setDeath: (active: boolean, killerName?: string) => void;
  setObjective: (o: ObjectiveState | null) => void;
}

/**
 * Vanilla Zustand store. The engine writes to it each frame; the DOM HUD
 * subscribes and reads from it. Single source of truth for UI state.
 */
export const gameStore = createStore<GameUIState>((set) => ({
  speed: 0,
  fps: 0,
  health: 100,
  weapon: null,
  ammo: 0,
  score: 0,
  style: 0,
  novaReady: false,
  kills: [],
  matchTime: MATCH_DURATION_S,

  matchPhase: MatchPhase.WAITING,
  scoreboard: [],
  results: null,
  death: { active: false, killerName: '' },
  objective: null,

  setSpeed: (speed) => set({ speed }),
  setFps: (fps) => set({ fps }),
  setHealth: (health) => set({ health }),
  setWeapon: (weapon, ammo) => set({ weapon, ammo }),
  setScore: (score) => set({ score }),
  setStyle: (style, novaReady) => set({ style, novaReady }),
  setMatchTime: (matchTime) => set({ matchTime }),
  addKill: (killer, victim, weapon, own) =>
    set((state) => ({
      kills: [...state.kills, { id: Date.now() + Math.random(), killer, victim, weapon, own }].slice(-5),
    })),
  setMatchPhase: (matchPhase) => set({ matchPhase }),
  setScoreboard: (scoreboard) => set({ scoreboard }),
  setResults: (results) => set({ results }),
  setDeath: (active, killerName = '') => set({ death: { active, killerName } }),
  setObjective: (objective) => set({ objective }),
}));

/** Placeholder display name until accounts land in Phase 4. */
export function playerName(netId: number): string {
  return `P${netId}`;
}
