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
  // Singularity: damage is PER GRAVITY PULSE (see COMBAT.vortex*), radius is the
  // vortex pull radius, lifetime is the orb's flight time before it collapses.
  [WeaponType.SINGULARITY]: { damage: 6, speed: 14, radius: 6.5, cooldown: 0, ammo: 1, lifetime: 1800 },
  // Nova: the style-meter ultimate. Real tuning lives in loops.ts NOVA; this
  // entry exists so the WeaponType record stays total (kill-feed attribution).
  [WeaponType.NOVA]: { damage: 45, speed: 0, radius: 10, cooldown: 0, ammo: 0, lifetime: 0 },
  // Timebomb: real tuning lives in modes.ts BOMB; this entry exists so the
  // WeaponType record stays total (kill-feed attribution).
  [WeaponType.BOMB]: { damage: 60, speed: 0, radius: 6, cooldown: 0, ammo: 0, lifetime: 0 },
};

/**
 * Weapons offered by pickup crates. `LASER` exists in the stat table but is
 * intentionally held out of the random pool for Phase 3 (documented deviation):
 * the phase specs exactly six weapons and the laser lacks bespoke FX/tuning.
 * SINGULARITY joined the pool post-Phase 5 with bespoke FX + vortex tuning.
 */
export const PICKUP_WEAPON_POOL: WeaponType[] = [
  WeaponType.MISSILE,
  WeaponType.MACHINE_GUN,
  WeaponType.MINE,
  WeaponType.SHIELD,
  WeaponType.BOOST,
  WeaponType.EMP,
  WeaponType.SINGULARITY,
];

/**
 * Cross-cutting combat tuning that isn't a per-weapon stat. Lives in shared so
 * client prediction (boost speed cap, stun coast) and server authority read the
 * exact same numbers.
 */
export const COMBAT = {
  /** Muzzle offset ahead of / above the kart centre when spawning shots. Height
   *  is kept low so projectiles + hitscan travel at kart-body height and connect
   *  with enemy karts directly (colliders only reach ~0.4 above centre). */
  muzzleForward: 1.4,
  muzzleHeight: 0.2,

  /** Missile splash: impulse magnitude pushed outward from the blast centre. */
  missileKnockback: 16,
  /** Boost ram: damage + knockback when a boosting kart hits an enemy. */
  boostRamDamage: 20,
  boostRamKnockback: 12,
  boostRamCooldownMs: 500, // per victim, so one shove ≠ many ticks of damage

  /** Mine arm delay before it can trigger (ms) and its trigger radius. */
  mineArmMs: 1000,
  mineTriggerRadius: 2.2,

  /** Shield: hits absorbed before it breaks (timeout is WEAPON_STATS lifetime). */
  shieldCharges: 2,

  /** Machine gun / laser ray length (units). */
  hitscanRange: 50,

  /** EMP stun + any knockback briefly disable steering/throttle for this long. */
  empStunMs: 1500,
  knockbackControlLossMs: 260,

  // ---- Auto-aim / homing (server authority + client lock-reticle UI) ----
  /** Missile target acquisition: anything except directly behind the kart. */
  autoAimFovRad: (270 * Math.PI) / 180,
  autoAimRange: 45,
  /** Hitscan aim assist uses a tighter cone — guns shouldn't shoot backwards. */
  hitscanAssistFovRad: Math.PI / 2, // ±45°
  /** Random hitscan spread so assisted machine-gun fire isn't a pixel laser. */
  hitscanJitterRad: 0.03,
  /** Max steering rate of a homing missile (rad/s). At missile speed 25 this
   *  is a ~6m turn radius: it visibly chases a dodging kart, but ducking
   *  behind geometry (missile can't see walls) or a late hard cut still beats
   *  it — the counter-play is what keeps it fun. */
  missileTurnRate: 4.0,

  // ---- Singularity vortex ----
  /** How long a collapsed vortex keeps pulling (ms). */
  vortexDurationMs: 2800,
  /** Gravity is applied as discrete PULSES so it rides the same battle-tested
   *  impulse + brief-control-loss path as knockback: the kart's velocity-driven
   *  step would silently erase a continuous force, and pulses stay reconcilable
   *  for client prediction (the coast window survives the shove). */
  vortexPulseMs: 350,
  /** Inward impulse per pulse (kart mass 50 → ~2.6 u/s toward the core). */
  vortexPullImpulse: 130,
} as const;
