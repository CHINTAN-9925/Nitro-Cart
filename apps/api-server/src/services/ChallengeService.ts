import {
  CHALLENGE_POOL,
  DAILY_CHALLENGE_COUNT,
  getChallengeTemplate,
  type DailyChallengeView,
  type PlayerMatchResult,
} from '@nitro-clash/shared';
import type { Kysely, Transaction } from 'kysely';
import type { Database } from '../db/schema';
import { getDb } from '../db/connection';
import { todayUtc } from '../util/date';

type DB = Kysely<Database> | Transaction<Database>;

function pickRandom<T>(arr: T[], n: number): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, n);
}

/** Assign DAILY_CHALLENGE_COUNT random challenges for a player on `date`, once.
 *  No-op if the player already has challenges for that date. */
export async function assignDailyChallenges(
  db: DB,
  playerId: string,
  date = todayUtc(),
): Promise<void> {
  const existing = await db
    .selectFrom('daily_challenges')
    .select('challenge_id')
    .where('player_id', '=', playerId)
    .where('assigned_date', '=', date)
    .executeTakeFirst();
  if (existing) return;

  const chosen = pickRandom(CHALLENGE_POOL, DAILY_CHALLENGE_COUNT);
  await db
    .insertInto('daily_challenges')
    .values(
      chosen.map((c) => ({
        player_id: playerId,
        challenge_id: c.id,
        assigned_date: date,
        progress: 0,
        target: c.target,
        reward_xp: c.rewardXp,
        reward_currency: c.rewardCurrency,
        completed: false,
      })),
    )
    .onConflict((oc) => oc.columns(['player_id', 'challenge_id', 'assigned_date']).doNothing())
    .execute();
}

export async function getDailyChallenges(
  playerId: string,
  date = todayUtc(),
): Promise<{ challenges: DailyChallengeView[]; assignedDate: string }> {
  const db = getDb();
  await assignDailyChallenges(db, playerId, date);
  const rows = await db
    .selectFrom('daily_challenges')
    .selectAll()
    .where('player_id', '=', playerId)
    .where('assigned_date', '=', date)
    .execute();

  return {
    assignedDate: date,
    challenges: rows.map((r) => ({
      challengeId: r.challenge_id,
      description: getChallengeTemplate(r.challenge_id)?.description ?? r.challenge_id,
      progress: r.progress,
      target: r.target,
      rewardXp: r.reward_xp,
      rewardCurrency: r.reward_currency,
      completed: r.completed,
    })),
  };
}

/** How much a single match advances a given challenge metric. */
function metricDelta(challengeId: string, result: PlayerMatchResult): number {
  const t = getChallengeTemplate(challengeId);
  if (!t) return 0;
  switch (t.metric) {
    case 'kills':
      return result.kills;
    case 'score':
      return Math.max(0, result.score);
    case 'matches':
      return 1;
    case 'wins':
      // "wins" challenges count podium or first depending on target semantics; we
      // treat placement<=3 as progress for podium-style, placement===1 for win-style.
      return challengeId.startsWith('podium') ? (result.placement <= 3 ? 1 : 0) : result.placement === 1 ? 1 : 0;
    case 'missile_hits':
      return result.missileHits ?? 0;
    case 'survive_120':
      return result.survivedWithoutDying ? 1 : 0;
    default:
      return 0;
  }
}

/**
 * Advance a player's daily challenges from one match result, granting rewards on
 * first completion. Returns bonus XP + currency to fold into the match award.
 * Runs inside the match-completion transaction.
 */
export async function applyMatchToChallenges(
  tx: Transaction<Database>,
  playerId: string,
  result: PlayerMatchResult,
  date = todayUtc(),
): Promise<{ bonusXp: number; bonusCurrency: number; completed: string[] }> {
  const rows = await tx
    .selectFrom('daily_challenges')
    .selectAll()
    .where('player_id', '=', playerId)
    .where('assigned_date', '=', date)
    .execute();

  let bonusXp = 0;
  let bonusCurrency = 0;
  const completed: string[] = [];

  for (const row of rows) {
    if (row.completed) continue;
    const delta = metricDelta(row.challenge_id, result);
    if (delta <= 0) continue;
    const progress = row.progress + delta;
    const nowComplete = progress >= row.target;
    await tx
      .updateTable('daily_challenges')
      .set({ progress, completed: nowComplete })
      .where('player_id', '=', playerId)
      .where('challenge_id', '=', row.challenge_id)
      .where('assigned_date', '=', date)
      .execute();
    if (nowComplete) {
      bonusXp += row.reward_xp;
      bonusCurrency += row.reward_currency;
      completed.push(row.challenge_id);
    }
  }
  return { bonusXp, bonusCurrency, completed };
}
