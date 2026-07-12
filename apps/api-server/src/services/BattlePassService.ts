import {
  BATTLE_PASS_PREMIUM_COST,
  BATTLE_PASS_REWARDS,
  BATTLE_PASS_TIERS,
  SEASON,
  rewardsAtTier,
  tierForBattlePassXp,
  xpForBattlePassTier,
  type BattlePassPurchaseResponse,
  type BattlePassReward,
  type BattlePassView,
} from '@nitro-clash/shared';
import type { Kysely, Transaction } from 'kysely';
import type { Database } from '../db/schema';
import { getDb } from '../db/connection';
import { ApiError } from '../util/validation';

type DB = Kysely<Database> | Transaction<Database>;

interface ProgressRow {
  xp: number;
  tier: number;
  is_premium: boolean;
}

async function loadProgress(db: DB, playerId: string): Promise<ProgressRow> {
  const row = await db
    .selectFrom('battle_pass_progress')
    .select(['xp', 'tier', 'is_premium'])
    .where('player_id', '=', playerId)
    .where('season', '=', SEASON.number)
    .executeTakeFirst();
  return row ?? { xp: 0, tier: 1, is_premium: false };
}

async function upsertProgress(db: DB, playerId: string, xp: number, tier: number, isPremium: boolean): Promise<void> {
  await db
    .insertInto('battle_pass_progress')
    .values({ player_id: playerId, season: SEASON.number, xp, tier, is_premium: isPremium })
    .onConflict((oc) =>
      oc.columns(['player_id', 'season']).doUpdateSet({ xp, tier, is_premium: isPremium }),
    )
    .execute();
}

/** Grant an item (idempotent) + accumulate currency from a reward. */
async function grantReward(
  db: DB,
  playerId: string,
  reward: BattlePassReward | null,
  currency: { soft: number; premium: number },
  items: string[],
): Promise<void> {
  if (!reward) return;
  if (reward.itemId) {
    await db
      .insertInto('player_items')
      .values({ player_id: playerId, item_id: reward.itemId })
      .onConflict((oc) => oc.columns(['player_id', 'item_id']).doNothing())
      .execute();
    items.push(reward.itemId);
  }
  if (reward.softCurrency) currency.soft += reward.softCurrency;
  if (reward.premiumCurrency) currency.premium += reward.premiumCurrency;
}

async function addCurrency(db: DB, playerId: string, soft: number, premium: number): Promise<void> {
  if (soft === 0 && premium === 0) return;
  await db
    .updateTable('players')
    .set((eb) => ({
      currency_soft: eb('currency_soft', '+', soft),
      currency_premium: eb('currency_premium', '+', premium),
      updated_at: new Date(),
    }))
    .where('id', '=', playerId)
    .execute();
}

/**
 * Advance a player's battle-pass XP inside the caller's transaction (the same one
 * that records the match + grants account XP — so it's idempotent by inheritance:
 * only fresh match results reach here). Grants the FREE reward of every tier newly
 * crossed, plus the PREMIUM reward if the pass is owned. Returns the new tier.
 */
export async function applyBattlePassXp(db: DB, playerId: string, gainedXp: number): Promise<number> {
  const existing = await db
    .selectFrom('battle_pass_progress')
    .select('xp')
    .where('player_id', '=', playerId)
    .where('season', '=', SEASON.number)
    .executeTakeFirst();
  const prev = await loadProgress(db, playerId);
  const newXp = prev.xp + Math.max(0, gainedXp);
  const oldPos = tierForBattlePassXp(prev.xp);
  const newPos = tierForBattlePassXp(newXp);

  const currency = { soft: 0, premium: 0 };
  const items: string[] = [];
  // Players start AT tier 1, so the first XP application also grants tier-1 rewards.
  const from = existing ? oldPos.tier + 1 : 1;
  for (let t = from; t <= newPos.tier; t++) {
    const rewards = rewardsAtTier(t);
    if (!rewards) continue;
    await grantReward(db, playerId, rewards.free, currency, items);
    if (prev.is_premium) await grantReward(db, playerId, rewards.premium, currency, items);
  }
  await addCurrency(db, playerId, currency.soft, currency.premium);
  await upsertProgress(db, playerId, newXp, newPos.tier, prev.is_premium);
  return newPos.tier;
}

/**
 * Buy the premium pass: deduct premium currency, flip is_premium, and
 * retroactively grant every premium reward up to the current tier. Atomic; a
 * second purchase is rejected.
 */
export async function purchasePremiumPass(playerId: string): Promise<BattlePassPurchaseResponse> {
  return getDb().transaction().execute(async (tx): Promise<BattlePassPurchaseResponse> => {
    const progress = await loadProgress(tx, playerId);
    if (progress.is_premium) throw new ApiError(409, 'Premium pass already owned');

    const player = await tx
      .selectFrom('players')
      .select(['currency_premium'])
      .where('id', '=', playerId)
      .forUpdate()
      .executeTakeFirst();
    if (!player) throw new ApiError(404, 'Player not found');
    if (player.currency_premium < BATTLE_PASS_PREMIUM_COST) throw new ApiError(402, 'Insufficient premium currency');

    await tx
      .updateTable('players')
      .set((eb) => ({ currency_premium: eb('currency_premium', '-', BATTLE_PASS_PREMIUM_COST), updated_at: new Date() }))
      .where('id', '=', playerId)
      .execute();

    // Retroactive premium grants for tiers already reached.
    const currency = { soft: 0, premium: 0 };
    const items: string[] = [];
    for (let t = 1; t <= progress.tier; t++) {
      const rewards = rewardsAtTier(t);
      if (rewards) await grantReward(tx, playerId, rewards.premium, currency, items);
    }
    await addCurrency(tx, playerId, currency.soft, currency.premium);
    await upsertProgress(tx, playerId, progress.xp, progress.tier, true);

    const updated = await tx
      .selectFrom('players')
      .select(['currency_premium'])
      .where('id', '=', playerId)
      .executeTakeFirstOrThrow();

    return { success: true, isPremium: true, newBalancePremium: updated.currency_premium, grantedItems: items };
  });
}

export async function getBattlePassView(playerId: string): Promise<BattlePassView> {
  const progress = await loadProgress(getDb(), playerId);
  const pos = tierForBattlePassXp(progress.xp);
  return {
    season: SEASON.number,
    seasonName: SEASON.name,
    tier: pos.tier,
    xpIntoTier: pos.xpIntoTier,
    xpForTier: pos.tier >= BATTLE_PASS_TIERS ? 0 : xpForBattlePassTier(pos.tier),
    isPremium: progress.is_premium,
    maxTier: BATTLE_PASS_TIERS,
    premiumCost: BATTLE_PASS_PREMIUM_COST,
    tiers: BATTLE_PASS_REWARDS.map((r) => ({
      tier: r.tier,
      free: r.free,
      premium: r.premium,
      reached: pos.tier >= r.tier,
    })),
  };
}
