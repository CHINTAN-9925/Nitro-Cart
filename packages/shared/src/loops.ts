/**
 * In-match "dopamine loop" tuning — killstreak heat, nemesis revenge, and the
 * style-meter ultimate. Lives in shared for the same reason as KART_PHYSICS /
 * COMBAT: the server is authoritative over all of it, but the client must
 * predict the heat speed bonus (from status bits) and preview meter/callout
 * state with the exact same numbers.
 */

// ---- Nitro Heat: kills without dying build tiers of fire ----

export const HEAT = {
  /** Streak needed to reach tier 1/2/3 ("ON FIRE" / "RAMPAGE" / "UNSTOPPABLE"). */
  tierStreaks: [2, 4, 6] as const,
  /** Top-speed multiplier bonus per tier (predicted client-side from status). */
  speedBonusPerTier: 0.03,
  /** Bonus score per victim heat tier for whoever puts the fire out. */
  bountyPerTier: 1,
};

/** Heat tier (0–3) for a kill streak. */
export function heatTier(streak: number): number {
  let tier = 0;
  for (const t of HEAT.tierStreaks) if (streak >= t) tier++;
  return tier;
}

// ---- Nemesis: killing the player who last killed you ----

/** Bonus score for a revenge kill. */
export const REVENGE_BONUS = 1;

// ---- Style meter -> Nitro Nova ultimate ----

export const STYLE = {
  max: 100,
  /** Style per point of damage dealt. */
  perDamage: 0.5,
  /** Style per kill. */
  perKill: 15,
  /** Airtime shorter than this earns nothing (ramp bumps don't count). */
  airtimeMinMs: 500,
  /** Style per airborne millisecond, capped at airtimeCapMs. */
  airtimePerMs: 0.02,
  airtimeCapMs: 1000, // = up to 20 style per jump
};

/** The ultimate: a radial shockwave centred on the kart. */
export const NOVA = {
  radius: 10,
  damage: 45, // at the centre, falling off linearly to the rim
  /** Outward impulse (kart mass 50 → ~2.8 u/s shove at full strength). */
  knockback: 140,
};
