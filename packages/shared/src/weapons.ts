import { WeaponType } from './types';

export interface WeaponStat {
  damage: number;
  speed: number; // Infinity = hitscan
  radius: number; // splash radius
  cooldown: number; // ms between shots
  ammo: number;
  lifetime: number; // ms before despawn
}

// Weapon stat table. Combat is implemented in Phase 3; this table exists
// so shared types resolve and the HUD weapon slot has data to reference.
export const WEAPON_STATS: Record<WeaponType, WeaponStat> = {
  [WeaponType.MISSILE]: { damage: 40, speed: 25, radius: 2.5, cooldown: 0, ammo: 1, lifetime: 4000 },
  [WeaponType.MACHINE_GUN]: { damage: 8, speed: Infinity, radius: 0, cooldown: 100, ammo: 30, lifetime: 0 },
  [WeaponType.MINE]: { damage: 40, speed: 0, radius: 3, cooldown: 0, ammo: 1, lifetime: 30000 },
  [WeaponType.SHIELD]: { damage: 0, speed: 0, radius: 0, cooldown: 0, ammo: 1, lifetime: 8000 },
  [WeaponType.BOOST]: { damage: 20, speed: 0, radius: 0, cooldown: 0, ammo: 1, lifetime: 3000 },
  [WeaponType.EMP]: { damage: 0, speed: 0, radius: 8, cooldown: 0, ammo: 1, lifetime: 1500 },
  [WeaponType.LASER]: { damage: 25, speed: Infinity, radius: 0, cooldown: 500, ammo: 10, lifetime: 0 },
};
