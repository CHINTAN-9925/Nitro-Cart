import {
  applyXp,
  calculateMatchXP,
  updateFfaField,
  type Glicko,
  type MatchCompleteRequest,
  type MatchCompleteResponse,
  type MatchHistoryEntry,
  type PlayerMatchResult,
  type PlayerXpAward,
} from '@nitro-clash/shared';
import { getDb } from '../db/connection';
import { applyMatchToChallenges } from './ChallengeService';
import { updateLeaderboards } from './LeaderboardService';
import { applyBattlePassXp } from './BattlePassService';

/** Soft currency (Bolts) earned from a single match — separate from challenge payouts. */
function matchSoftCurrency(r: PlayerMatchResult): number {
  return 20 + r.kills * 10 + (r.placement === 1 ? 50 : r.placement <= 3 ? 20 : 0);
}

/**
 * Apply a finished match. Per player:
 *  - inserts an idempotent `match_results` row (unique match_id+player_id) — a
 *    replayed report grants nothing a second time,
 *  - grants XP (+ level-ups + unlock items),
 *  - advances daily challenges (bonus XP/currency on completion),
 *  - grants soft currency,
 *  - updates the leaderboards (only on first, real processing).
 */
export async function applyMatchComplete(req: MatchCompleteRequest): Promise<MatchCompleteResponse> {
  const db = getDb();
  const awards: (PlayerXpAward & { _fresh?: boolean })[] = [];

  for (const result of req.results) {
    const award = await db.transaction().execute((tx) =>
      applyMatchToChallengesGuarded(tx, req, result, calculateMatchXP(result)),
    );
    awards.push(award);
  }

  // Leaderboards live in Redis (outside the SQL tx). Only update for
  // freshly-processed results (never on an idempotent replay).
  for (let i = 0; i < awards.length; i++) {
    if (awards[i]._fresh) await updateLeaderboards(req.results[i]);
  }

  // Ranked: update Glicko-2 ratings from the finish order, over the freshly
  // processed field only (a replay has no fresh results → no rating change).
  if (req.ranked) {
    const freshResults = req.results.filter((_, i) => awards[i]._fresh);
    const deltas = await applyRankedUpdate(freshResults);
    for (let i = 0; i < awards.length; i++) {
      const d = deltas.get(awards[i].playerId);
      if (d) {
        awards[i].rankPoints = d.rankPoints;
        awards[i].rankDelta = d.rankDelta;
      }
    }
  }

  // Strip the internal freshness flag before returning.
  return { awards: awards.map(({ _fresh, ...a }) => a) };
}

/**
 * Recompute every fresh participant's Glicko-2 rating from the match finish
 * order (pairwise FFA), and persist rating/rd/volatility + a ranked-match count.
 * Returns each player's resulting rank points + signed delta.
 */
async function applyRankedUpdate(
  results: PlayerMatchResult[],
): Promise<Map<string, { rankPoints: number; rankDelta: number }>> {
  const out = new Map<string, { rankPoints: number; rankDelta: number }>();
  if (results.length === 0) return out;

  return getDb().transaction().execute(async (tx) => {
    const ids = results.map((r) => r.playerId);
    const rows = await tx
      .selectFrom('players')
      .select(['id', 'rank_points', 'rd', 'volatility'])
      .where('id', 'in', ids)
      .execute();
    const byId = new Map(rows.map((r) => [r.id, r]));

    // Build the rating field aligned to `results` (skip any vanished player).
    const field: { glicko: Glicko; placement: number; playerId: string }[] = [];
    for (const r of results) {
      const row = byId.get(r.playerId);
      if (!row) continue;
      field.push({
        glicko: { rating: row.rank_points, rd: row.rd, volatility: row.volatility },
        placement: r.placement,
        playerId: r.playerId,
      });
    }
    const updated = updateFfaField(field);

    for (let i = 0; i < field.length; i++) {
      const before = field[i].glicko.rating;
      const g = updated[i];
      const rankPoints = Math.round(g.rating);
      await tx
        .updateTable('players')
        .set((eb) => ({
          rank_points: rankPoints,
          rd: g.rd,
          volatility: g.volatility,
          ranked_matches: eb('ranked_matches', '+', 1),
          updated_at: new Date(),
        }))
        .where('id', '=', field[i].playerId)
        .execute();
      out.set(field[i].playerId, { rankPoints, rankDelta: rankPoints - Math.round(before) });
    }
    return out;
  });
}

async function applyMatchToChallengesGuarded(
  tx: Parameters<typeof applyMatchToChallenges>[0],
  req: MatchCompleteRequest,
  result: PlayerMatchResult,
  baseXp: number,
): Promise<PlayerXpAward & { _fresh?: boolean }> {
  // Insert the result row; on conflict, this match was already recorded for the player.
  const inserted = await tx
    .insertInto('match_results')
    .values({
      match_id: req.matchId,
      player_id: result.playerId,
      mode: req.mode,
      map_id: req.mapId,
      kills: result.kills,
      deaths: result.deaths,
      score: result.score,
      placement: result.placement,
      xp_earned: 0,
      ranked: req.ranked ?? false,
    })
    .onConflict((oc) => oc.columns(['match_id', 'player_id']).doNothing())
    .returning('id')
    .executeTakeFirst();

  if (!inserted) {
    // Idempotent replay — return the already-granted amount, grant nothing new.
    const prior = await tx
      .selectFrom('match_results')
      .select('xp_earned')
      .where('match_id', '=', req.matchId)
      .where('player_id', '=', result.playerId)
      .executeTakeFirst();
    return {
      playerId: result.playerId,
      xpEarned: prior?.xp_earned ?? 0,
      newLevel: 0,
      unlocks: [],
      currencyEarned: 0,
      _fresh: false,
    };
  }

  const challenge = await applyMatchToChallenges(tx, result.playerId, result);
  const totalXp = baseXp + challenge.bonusXp;
  const currency = matchSoftCurrency(result) + challenge.bonusCurrency;

  const player = await tx
    .selectFrom('players')
    .select(['level', 'xp'])
    .where('id', '=', result.playerId)
    .executeTakeFirst();
  if (!player) {
    // Player vanished mid-report; keep the result row but grant nothing.
    return { playerId: result.playerId, xpEarned: 0, newLevel: 0, unlocks: [], currencyEarned: 0, _fresh: true };
  }

  const leveled = applyXp(player.level, player.xp, totalXp);

  await tx
    .updateTable('players')
    .set((eb) => ({
      xp: leveled.xp,
      level: leveled.level,
      currency_soft: eb('currency_soft', '+', currency),
      updated_at: new Date(),
    }))
    .where('id', '=', result.playerId)
    .execute();

  // Grant unlock items (idempotent).
  if (leveled.unlocks.length > 0) {
    await tx
      .insertInto('player_items')
      .values(leveled.unlocks.map((item_id) => ({ player_id: result.playerId, item_id })))
      .onConflict((oc) => oc.columns(['player_id', 'item_id']).doNothing())
      .execute();
  }

  // Battle pass advances on the same XP, in the same transaction (idempotent by
  // inheritance — only fresh results reach here).
  const battlePassTier = await applyBattlePassXp(tx, result.playerId, totalXp);

  await tx
    .updateTable('match_results')
    .set({ xp_earned: totalXp })
    .where('id', '=', inserted.id)
    .execute();

  return {
    playerId: result.playerId,
    xpEarned: totalXp,
    newLevel: leveled.level,
    unlocks: leveled.unlocks,
    currencyEarned: currency,
    battlePassTier,
    _fresh: true,
  };
}

export async function getMatchHistory(playerId: string, limit = 20): Promise<MatchHistoryEntry[]> {
  const rows = await getDb()
    .selectFrom('match_results')
    .selectAll()
    .where('player_id', '=', playerId)
    .orderBy('created_at', 'desc')
    .limit(limit)
    .execute();
  return rows.map((r) => ({
    matchId: r.match_id,
    mode: r.mode,
    mapId: r.map_id,
    kills: r.kills,
    deaths: r.deaths,
    score: r.score,
    placement: r.placement,
    xpEarned: r.xp_earned,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}
