// Battle pass — a seasonal 50-tier reward track (free + premium). The API server
// is authority (it advances tiers and grants rewards inside the same idempotent
// match-report transaction that grants XP); this module is the shared source of
// truth for the tier curve, the active season, and the reward tables so the
// client can preview progress without the server trusting the client. Feature 5.3.

export const BATTLE_PASS_TIERS = 50;

export interface Season {
  number: number;
  name: string;
  startDate: string; // ISO
  endDate: string; // ISO
}

/** The active season. In production this is a DB row; Phase 5 ships Season 1. */
export const SEASON: Season = {
  number: 1,
  name: 'Season 1: Scrapyard Rising',
  startDate: '2026-07-01T00:00:00.000Z',
  endDate: '2026-09-23T00:00:00.000Z', // ~12 weeks
};

/**
 * XP required to advance FROM `tier` to `tier + 1`.
 *   Tiers 1–10: 1000 · 11–30: 1500 · 31–49: 2000.
 * At the max tier there is nothing further to earn.
 */
export function xpForBattlePassTier(tier: number): number {
  if (tier >= BATTLE_PASS_TIERS) return Infinity;
  if (tier <= 10) return 1000;
  if (tier <= 30) return 1500;
  return 2000;
}

export interface BattlePassPosition {
  tier: number; // 1-based, capped at BATTLE_PASS_TIERS
  xpIntoTier: number; // XP accumulated toward the next tier (0 when maxed)
}

/** Resolve cumulative season XP (from tier 1) into a tier + carry-over XP. */
export function tierForBattlePassXp(totalXp: number): BattlePassPosition {
  let tier = 1;
  let xp = Math.max(0, totalXp);
  while (tier < BATTLE_PASS_TIERS && xp >= xpForBattlePassTier(tier)) {
    xp -= xpForBattlePassTier(tier);
    tier += 1;
  }
  return { tier, xpIntoTier: tier >= BATTLE_PASS_TIERS ? 0 : xp };
}

/** Total cumulative XP required to reach the START of `tier`. */
export function cumulativeXpForTier(tier: number): number {
  let sum = 0;
  for (let t = 1; t < tier; t++) sum += xpForBattlePassTier(t);
  return sum;
}

// ---- Reward tracks ----

/** A tier reward: an item grant, a currency grant, or both. */
export interface BattlePassReward {
  itemId?: string;
  softCurrency?: number;
  premiumCurrency?: number;
}

export interface TierRewards {
  tier: number;
  free: BattlePassReward | null;
  premium: BattlePassReward | null;
}

/**
 * Per-tier rewards. Item ids reference the shared catalog (reused rather than
 * inventing season-exclusive art in this phase). Free track leans on currency;
 * premium track hands out cosmetics + premium currency.
 */
export const BATTLE_PASS_REWARDS: TierRewards[] = [
  { tier: 1, free: { softCurrency: 100 }, premium: { itemId: 'kart_flame_rider' } },
  { tier: 2, free: { itemId: 'emote_taunt' }, premium: { itemId: 'wheel_chrome' } },
  { tier: 5, free: { softCurrency: 150 }, premium: { itemId: 'driver_ninja' } },
  { tier: 10, free: { itemId: 'emote_taunt' }, premium: { itemId: 'driver_ninja' } },
  { tier: 15, free: { softCurrency: 200 }, premium: { premiumCurrency: 75 } },
  { tier: 20, free: { softCurrency: 200 }, premium: { itemId: 'trail_rainbow' } },
  { tier: 25, free: { softCurrency: 300 }, premium: { itemId: 'kart_gold' } },
  { tier: 30, free: { itemId: 'wheel_flame' }, premium: { premiumCurrency: 100 } },
  { tier: 35, free: { softCurrency: 200 }, premium: { itemId: 'driver_captain' } },
  { tier: 40, free: { softCurrency: 250 }, premium: { itemId: 'kart_rocket' } },
  { tier: 45, free: { softCurrency: 500 }, premium: { itemId: 'trail_sparkle' } },
  { tier: 50, free: { softCurrency: 1000 }, premium: { itemId: 'emote_victory_dance' } },
];

const REWARDS_BY_TIER = new Map(BATTLE_PASS_REWARDS.map((r) => [r.tier, r]));

/** Rewards defined at exactly `tier` (either track), or null. */
export function rewardsAtTier(tier: number): TierRewards | null {
  return REWARDS_BY_TIER.get(tier) ?? null;
}

/** Cost (premium currency) to buy the premium pass for the current season. */
export const BATTLE_PASS_PREMIUM_COST = 950;
