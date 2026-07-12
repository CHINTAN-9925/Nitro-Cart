import {
  MIN_PLAYERS,
  type MatchmakingStatus,
  type QueueEntry,
  type Region,
  REGIONS,
} from '@nitro-clash/shared';
import { ServerAllocator, newMatchId, tryFormMatch } from '@nitro-clash/matchmaker';
import { getDb } from '../db/connection';
import { getRedis, QUEUE_KEY } from '../db/redis';
import { config } from '../config';
import { ApiError } from '../util/validation';

const ENTRY_HASH = 'matchmaking:entries';
const assignedKey = (playerId: string): string => `matchmaking:assigned:${playerId}`;
const ASSIGN_TTL_S = 60;

const allocator = new ServerAllocator(config.gameServerPool);

// Dev/eval override: form a lobby with fewer than MIN_PLAYERS so a single tab can
// test end-to-end (mirrors the game-server's NITRO_MIN_PLAYERS knob). Defaults to
// MIN_PLAYERS, so production and the harness are unaffected unless set.
const MM_MIN_PLAYERS = Number(process.env.NITRO_MM_MIN_PLAYERS ?? MIN_PLAYERS);

function normalizeRegion(r: string): Region {
  return (REGIONS as string[]).includes(r) ? (r as Region) : 'na';
}

export async function enqueue(playerId: string): Promise<void> {
  const player = await getDb()
    .selectFrom('players')
    .select(['rank_points', 'region'])
    .where('id', '=', playerId)
    .executeTakeFirst();
  if (!player) throw new ApiError(404, 'Player not found');

  const now = Date.now();
  const entry: QueueEntry = {
    playerId,
    rating: player.rank_points,
    region: normalizeRegion(player.region),
    enqueuedAt: now,
  };
  const redis = getRedis();
  await redis.del(assignedKey(playerId)); // clear any stale assignment on re-queue
  await redis.zadd(QUEUE_KEY, now, playerId);
  await redis.hset(ENTRY_HASH, playerId, JSON.stringify(entry));
}

export async function dequeue(playerId: string): Promise<void> {
  const redis = getRedis();
  await redis.zrem(QUEUE_KEY, playerId);
  await redis.hdel(ENTRY_HASH, playerId);
}

export async function status(playerId: string): Promise<MatchmakingStatus> {
  const redis = getRedis();
  const assigned = await redis.get(assignedKey(playerId));
  if (assigned) {
    const { serverUrl, matchId } = JSON.parse(assigned) as { serverUrl: string; matchId: string };
    return { state: 'matched', serverUrl, matchId };
  }
  const score = await redis.zscore(QUEUE_KEY, playerId);
  if (score === null) return { state: 'idle' };
  const count = await redis.zcard(QUEUE_KEY);
  const waitedMs = Date.now() - Number(score);
  return { state: 'queued', playersInQueue: count, etaSeconds: estimateEta(count), waitedMs };
}

function estimateEta(count: number): number {
  if (count >= MIN_PLAYERS) return 5;
  return Math.max(5, (MIN_PLAYERS - count) * 10);
}

async function readQueue(): Promise<QueueEntry[]> {
  const map = await getRedis().hgetall(ENTRY_HASH);
  const entries: QueueEntry[] = [];
  for (const json of Object.values(map)) {
    try {
      entries.push(JSON.parse(json) as QueueEntry);
    } catch {
      /* skip malformed */
    }
  }
  return entries;
}

/** Run one formation pass; forms as many matches as the queue allows. Returns the
 *  number of matches formed (used by the harness). Exported for direct testing. */
export async function formMatchesOnce(now = Date.now()): Promise<number> {
  const redis = getRedis();
  let formed = 0;
  // Bound the loop so a huge queue can't monopolize one tick.
  for (let i = 0; i < 32; i++) {
    const entries = await readQueue();
    const group = tryFormMatch(entries, { now, minPlayers: MM_MIN_PLAYERS });
    if (!group) break;

    const matchId = newMatchId();
    const serverUrl = allocator.next();
    const pipe = redis.pipeline();
    for (const p of group) {
      pipe.set(assignedKey(p.playerId), JSON.stringify({ serverUrl, matchId }), 'EX', ASSIGN_TTL_S);
      pipe.zrem(QUEUE_KEY, p.playerId);
      pipe.hdel(ENTRY_HASH, p.playerId);
    }
    await pipe.exec();
    formed += 1;
  }
  return formed;
}

/** Start the 2s background formation loop. Returns a stop function. */
export function startMatchmakingLoop(intervalMs = 2000): () => void {
  const timer = setInterval(() => {
    formMatchesOnce().catch((err) => console.error('[matchmaking] loop error:', err));
  }, intervalMs);
  return () => clearInterval(timer);
}
