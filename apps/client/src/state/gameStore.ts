import { createStore } from 'zustand/vanilla';
import type { WeaponType } from '@nitro-clash/shared';
import { MATCH_DURATION_S } from '@nitro-clash/shared';

export interface KillFeedEntry {
  id: number;
  text: string;
  own: boolean;
}

export interface GameUIState {
  speed: number; // units/sec
  fps: number;
  health: number;
  weapon: WeaponType | null;
  ammo: number;
  score: number;
  kills: KillFeedEntry[];
  matchTime: number; // seconds remaining

  setSpeed: (s: number) => void;
  setFps: (f: number) => void;
  setHealth: (h: number) => void;
  setWeapon: (w: WeaponType | null, ammo: number) => void;
  setScore: (s: number) => void;
  setMatchTime: (t: number) => void;
  addKill: (text: string, own: boolean) => void;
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
  kills: [],
  matchTime: MATCH_DURATION_S,

  setSpeed: (speed) => set({ speed }),
  setFps: (fps) => set({ fps }),
  setHealth: (health) => set({ health }),
  setWeapon: (weapon, ammo) => set({ weapon, ammo }),
  setScore: (score) => set({ score }),
  setMatchTime: (matchTime) => set({ matchTime }),
  addKill: (text, own) =>
    set((state) => ({
      kills: [...state.kills, { id: Date.now() + Math.random(), text, own }].slice(-5),
    })),
}));
