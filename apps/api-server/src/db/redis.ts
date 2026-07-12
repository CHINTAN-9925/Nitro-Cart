import Redis from 'ioredis';
import { config } from '../config';

let client: Redis | null = null;

export function getRedis(): Redis {
  if (!client) {
    client = new Redis(config.redisUrl, { maxRetriesPerRequest: 3, lazyConnect: false });
    client.on('error', (err) => {
      // Don't crash the process on a transient Redis blip; log and let commands retry.
      console.error('[redis] error:', err.message);
    });
  }
  return client;
}

export async function closeRedis(): Promise<void> {
  if (client) {
    await client.quit();
    client = null;
  }
}

// ---- Key helpers (leaderboards, queue, loadout cache) ----

export function leaderboardKey(scope: 'global' | 'weekly', type: string): string {
  return `leaderboard:${scope}:${type}`;
}
export const QUEUE_KEY = 'matchmaking:casual:ffa';
export function loadoutCacheKey(playerId: string): string {
  return `loadout:${playerId}`;
}
