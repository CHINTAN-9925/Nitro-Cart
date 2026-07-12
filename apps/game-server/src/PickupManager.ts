import {
  PICKUP_WEAPON_POOL,
  type ArenaMap,
  type WeaponType,
  type WirePickup,
} from '@nitro-clash/shared';
import type { ServerPlayer } from './ServerPlayer';

const RESPAWN_MS = 10_000; // a replacement crate arms 10s after a collection
const TRIGGER_RADIUS = 1.6; // horizontal distance for a drive-over grant
/** Crates live at any moment. The map's pickupSpawns list is a larger CANDIDATE
 *  pool; which spots hold a crate is randomized, so farming one known corner
 *  stops being a strategy. */
const ACTIVE_CRATES = 8;

interface Pickup {
  id: number; // index into map.pickupSpawns (the wire id — position derives from it)
  x: number;
  z: number;
  active: boolean;
  weapon: WeaponType; // what an active crate currently offers
}

export interface Grant {
  pickupId: number;
  weapon: WeaponType;
}

/**
 * Owns weapon-crate state for a room. Authoritative: crates only grant on the
 * server, despawn on collection, and re-arm on a timer — at a RANDOM currently
 * empty candidate spot, not necessarily where they were taken. The client needs
 * no wire change for this: every candidate rides the snapshot as id+active bit
 * and positions still derive from the map. Overlap is a simple horizontal
 * distance test (no physical collider ⇒ karts never bounce off a crate).
 */
export class PickupManager {
  private readonly pickups: Pickup[];
  /** Respawn queue: each collection enqueues one arm-timestamp (FIFO — the
   *  delay is constant, so the queue is naturally sorted). */
  private respawnQueue: number[] = [];

  constructor(map: ArenaMap) {
    this.pickups = map.pickupSpawns.map((p, id) => ({
      id,
      x: p.x,
      z: p.z,
      active: false,
      weapon: randomWeapon(),
    }));
    this.activateRandom(Math.min(ACTIVE_CRATES, this.pickups.length));
  }

  /** Arm replacement crates whose respawn timer has elapsed. */
  update(now: number): void {
    while (this.respawnQueue.length > 0 && now >= this.respawnQueue[0]) {
      this.respawnQueue.shift();
      this.activateRandom(1);
    }
  }

  /** Turn `n` random empty candidate spots into live crates. */
  private activateRandom(n: number): void {
    const empty = this.pickups.filter((pk) => !pk.active);
    for (let i = 0; i < n && empty.length > 0; i++) {
      const idx = Math.floor(Math.random() * empty.length);
      const pk = empty.splice(idx, 1)[0];
      pk.active = true;
      pk.weapon = randomWeapon();
    }
  }

  /**
   * Grant weapons to any weaponless, living player standing on an active crate.
   * Returns the grants made this tick so the room can mutate players + broadcast.
   * Mutating the player is left to the caller to keep this class side-effect-lean.
   */
  collectFor(player: ServerPlayer, now: number): Grant | null {
    if (player.dead || player.weapon !== null) return null;
    const p = player.body.translation();
    for (const pk of this.pickups) {
      if (!pk.active) continue;
      if (Math.hypot(p.x - pk.x, p.z - pk.z) <= TRIGGER_RADIUS) {
        pk.active = false;
        this.respawnQueue.push(now + RESPAWN_MS);
        return { pickupId: pk.id, weapon: pk.weapon };
      }
    }
    return null;
  }

  /** Compact wire view over ALL candidates (id + active + offered weapon). */
  wire(): WirePickup[] {
    return this.pickups.map((pk) => ({
      id: pk.id,
      active: pk.active,
      weapon: pk.active ? pk.weapon : null,
    }));
  }

  reset(): void {
    for (const pk of this.pickups) pk.active = false;
    this.respawnQueue = [];
    this.activateRandom(Math.min(ACTIVE_CRATES, this.pickups.length));
  }
}

// Test seam: force every crate to grant one weapon (deterministic eval runs).
// Never set in production — pickups are random otherwise.
const FORCED = PICKUP_WEAPON_POOL.find((w) => w === process.env.NITRO_TEST_WEAPON);

function randomWeapon(): WeaponType {
  if (FORCED) return FORCED;
  return PICKUP_WEAPON_POOL[Math.floor(Math.random() * PICKUP_WEAPON_POOL.length)];
}
