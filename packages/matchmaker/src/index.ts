// Pure matchmaking logic — no Redis, no I/O — so it is deterministic and unit
// testable (the api-server's MatchmakingService wraps it with Redis + allocation).
// Playbook Feature 4.3.
import { MAX_PLAYERS, MIN_PLAYERS, type QueueEntry, type Region } from '@nitro-clash/shared';

export interface FormMatchOptions {
  now: number;
  minPlayers?: number;
  maxPlayers?: number;
  /** Base Elo range within which players are considered compatible. */
  baseRatingRange?: number;
  /** How much the range widens per this many ms of the seed's wait. */
  relaxPerMs?: number;
  relaxStep?: number;
}

const DEFAULTS = {
  minPlayers: MIN_PLAYERS,
  maxPlayers: MAX_PLAYERS,
  baseRatingRange: 200,
  relaxPerMs: 15_000,
  relaxStep: 100,
};

function groupByRegion(entries: QueueEntry[]): Map<Region, QueueEntry[]> {
  const map = new Map<Region, QueueEntry[]>();
  for (const e of entries) {
    const arr = map.get(e.region) ?? [];
    arr.push(e);
    map.set(e.region, arr);
  }
  return map;
}

/**
 * Try to form one match from the current queue. Groups by region, sorts by rating,
 * seeds from the longest-waiting-compatible cohort, and relaxes the rating window
 * based on how long the seed has waited. Returns the matched group, or null if no
 * region can field MIN_PLAYERS within range.
 */
export function tryFormMatch(entries: QueueEntry[], opts: FormMatchOptions): QueueEntry[] | null {
  const o = { ...DEFAULTS, ...opts };
  if (entries.length < o.minPlayers) return null;

  for (const [, regionPlayers] of groupByRegion(entries)) {
    if (regionPlayers.length < o.minPlayers) continue;
    // Oldest first so long-waiting players anchor the match.
    const sorted = [...regionPlayers].sort((a, b) => a.enqueuedAt - b.enqueuedAt);
    const seed = sorted[0];
    const waited = Math.max(0, o.now - seed.enqueuedAt);
    const range = o.baseRatingRange + Math.floor(waited / o.relaxPerMs) * o.relaxStep;

    const group = sorted
      .filter((p) => Math.abs(p.rating - seed.rating) <= range)
      .slice(0, o.maxPlayers);

    if (group.length >= o.minPlayers) return group;
  }
  return null;
}

/** Round-robin allocator over a fixed pool of game-server URLs. */
export class ServerAllocator {
  private idx = 0;
  constructor(private pool: string[]) {}
  next(): string {
    if (this.pool.length === 0) throw new Error('empty game-server pool');
    const url = this.pool[this.idx % this.pool.length];
    this.idx += 1;
    return url;
  }
}

export function newMatchId(): string {
  return `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
