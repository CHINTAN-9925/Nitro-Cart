import type { WireSnapshot } from '@nitro-clash/shared';

interface BufferedSnapshot {
  /** Local receipt time (ms, performance.now) — interpolation happens in local
   *  time to sidestep client/server clock skew. */
  time: number;
  snap: WireSnapshot;
}

/**
 * Ring buffer of recent snapshots (~1s worth). Used to (a) find the two
 * snapshots that bracket a delayed render time for entity interpolation, and
 * (b) hand the newest snapshot to reconciliation.
 */
export class SnapshotBuffer {
  private readonly items: BufferedSnapshot[] = [];
  private readonly capacity: number;

  constructor(capacity = 60) {
    this.capacity = capacity;
  }

  push(snap: WireSnapshot, time = performance.now()): void {
    this.items.push({ time, snap });
    if (this.items.length > this.capacity) this.items.shift();
  }

  get size(): number {
    return this.items.length;
  }

  latest(): WireSnapshot | null {
    return this.items.length ? this.items[this.items.length - 1].snap : null;
  }

  /**
   * Return the snapshots immediately before and after local time `t`. When `t`
   * is past the newest sample, `after` is null (caller snaps to `before`). When
   * the buffer is empty, both are null.
   */
  getBracketing(t: number): { before: BufferedSnapshot | null; after: BufferedSnapshot | null } {
    if (this.items.length === 0) return { before: null, after: null };

    for (let i = this.items.length - 1; i >= 0; i--) {
      if (this.items[i].time <= t) {
        return { before: this.items[i], after: this.items[i + 1] ?? null };
      }
    }
    // `t` predates everything we have — clamp to the oldest.
    return { before: null, after: this.items[0] };
  }

  clear(): void {
    this.items.length = 0;
  }
}

export type { BufferedSnapshot };
