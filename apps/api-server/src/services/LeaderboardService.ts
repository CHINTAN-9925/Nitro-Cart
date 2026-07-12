import type {
  LeaderboardEntry,
  LeaderboardResponse,
  LeaderboardScope,
  LeaderboardType,
  PlayerMatchResult,
} from '@nitro-clash/shared';
import { getDb } from '../db/connection';
import { getRedis, leaderboardKey } from '../db/redis';

const TYPES: LeaderboardType[] = ['kills', 'wins', 'score'];
const SCOPES: LeaderboardScope[] = ['global', 'weekly'];

/** Fold one match result into every leaderboard sorted set (global + weekly). */
export async function updateLeaderboards(result: PlayerMatchResult): Promise<void> {
  const redis = getRedis();
  const pipe = redis.pipeline();
  const deltas: Record<LeaderboardType, number> = {
    kills: result.kills,
    wins: result.placement === 1 ? 1 : 0,
    score: Math.max(0, result.score),
  };
  for (const scope of SCOPES) {
    for (const type of TYPES) {
      if (deltas[type] !== 0) {
        pipe.zincrby(leaderboardKey(scope, type), deltas[type], result.playerId);
      }
    }
  }
  await pipe.exec();
}

export async function getLeaderboard(
  scope: LeaderboardScope,
  type: LeaderboardType,
  offset: number,
  limit: number,
): Promise<LeaderboardResponse> {
  const redis = getRedis();
  const raw = await redis.zrevrange(leaderboardKey(scope, type), offset, offset + limit - 1, 'WITHSCORES');
  const ids: string[] = [];
  const scores: number[] = [];
  for (let i = 0; i < raw.length; i += 2) {
    ids.push(raw[i]);
    scores.push(Number(raw[i + 1]));
  }
  const names = await displayNames(ids);
  const entries: LeaderboardEntry[] = ids.map((playerId, i) => ({
    rank: offset + i + 1,
    playerId,
    displayName: names.get(playerId) ?? 'Unknown',
    score: scores[i],
  }));
  return { scope, type, entries };
}

export async function getMyRank(
  scope: LeaderboardScope,
  type: LeaderboardType,
  playerId: string,
): Promise<{ rank: number | null; score: number }> {
  const redis = getRedis();
  const key = leaderboardKey(scope, type);
  const [rank, score] = await Promise.all([redis.zrevrank(key, playerId), redis.zscore(key, playerId)]);
  return { rank: rank === null ? null : rank + 1, score: score === null ? 0 : Number(score) };
}

/** Weekly reset: archive current weekly totals to match_results? No — just clear the
 *  weekly sets (global persists). Called by a Monday-midnight cron in production. */
export async function resetWeekly(): Promise<void> {
  const redis = getRedis();
  await redis.del(...TYPES.map((t) => leaderboardKey('weekly', t)));
}

async function displayNames(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await getDb().selectFrom('players').select(['id', 'display_name']).where('id', 'in', ids).execute();
  return new Map(rows.map((r) => [r.id, r.display_name]));
}
