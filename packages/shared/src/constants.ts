// Global game constants shared by client and (future) server.

export const TICK_RATE = 30; // Server ticks per second
export const TICK_INTERVAL = 1000 / TICK_RATE; // ~33.33ms
export const MAX_PLAYERS = 12;
export const MIN_PLAYERS = 4;
export const SNAPSHOT_RATE = 20; // Snapshots per second
export const MAX_RTT_MS = 400; // Kick threshold
export const ARENA_SIZE = 50; // Half-width of arena in units

/** Fixed simulation step used by the client physics loop (seconds). */
export const FIXED_DT = 1 / 60;

/** Default free-for-all match length in seconds. */
export const MATCH_DURATION_S = 180;
