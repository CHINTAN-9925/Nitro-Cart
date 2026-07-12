// Global game constants shared by client and (future) server.

export const TICK_RATE = 30; // Server ticks per second
export const TICK_INTERVAL = 1000 / TICK_RATE; // ~33.33ms
export const MAX_PLAYERS = 12;
export const MIN_PLAYERS = 4;
export const SNAPSHOT_RATE = 20; // Snapshots per second
export const MAX_RTT_MS = 400; // Kick threshold
export const ARENA_SIZE = 50; // Half-width of arena in units

/**
 * Fixed simulation step (seconds). Client prediction and server authority MUST
 * advance the world by exactly this much per input so their physics stay in
 * lock-step. One input == one tick == one `world.step()` at this dt.
 */
export const SIM_DT = 1 / TICK_RATE; // ~33.33ms — matches the server tick

/** @deprecated legacy Phase-1 render-rate step; use SIM_DT for simulation. */
export const FIXED_DT = 1 / 60;

/** How many ticks between broadcast snapshots (>=1). */
export const SNAPSHOT_EVERY_TICKS = Math.max(1, Math.round(TICK_RATE / SNAPSHOT_RATE));

/** Default free-for-all match length in seconds. */
export const MATCH_DURATION_S = 180;

/** Pre-match lobby countdown once MIN_PLAYERS have joined (seconds). */
export const COUNTDOWN_S = 10;

/** How long the results screen is shown before the room loops (seconds). */
export const RESULTS_S = 10;

/** Delay between death and respawn (ms). */
export const RESPAWN_MS = 3000;

/** Hard ceiling on simultaneous server projectiles (bounds the snapshot). */
export const MAX_PROJECTILES = 48;
