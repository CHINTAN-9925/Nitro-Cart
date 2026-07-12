// Progression, economy, and content tables — the single source of truth shared
// by the API server (authority) and the client (preview). Mirrors the way
// KART_PHYSICS / WEAPON_STATS keep gameplay numbers in one place so both
// runtimes read identical values. Playbook Features 4.4–4.7.

// ---- Currency ----

/** Soft currency, earned in-game. */
export const CURRENCY_SOFT = 'bolts';
/** Premium currency, bought with real money (Phase 6). */
export const CURRENCY_PREMIUM = 'nitro_coins';

// ---- Cosmetic catalog ----

export type ItemCategory = 'kart' | 'driver' | 'wheel' | 'trail' | 'emote';
export type ItemRarity = 'common' | 'rare' | 'epic' | 'legendary';

/** Loadout slots map 1:1 to item categories. */
export const LOADOUT_SLOTS: ItemCategory[] = ['kart', 'driver', 'wheel', 'trail', 'emote'];

export interface CatalogItem {
  id: string;
  category: ItemCategory;
  name: string;
  rarity: ItemRarity;
  /** Granted free to every new account (P4: one kart/driver/wheel). */
  isDefault: boolean;
  /** Auto-granted when the player reaches this level (via LEVEL_REWARDS). */
  unlockLevel: number | null;
  /** Buyable in the shop for soft currency, if set. */
  priceSoft: number | null;
  /** Buyable in the shop for premium currency, if set. */
  pricePremium: number | null;
}

/**
 * Master item catalog. Seeded into `item_catalog` on API boot so the DB and the
 * client read the same content. Anything referenced by LEVEL_REWARDS or the shop
 * must exist here.
 */
export const ITEM_CATALOG: CatalogItem[] = [
  // Defaults — every new player owns these and starts with them equipped.
  { id: 'kart_default', category: 'kart', name: 'Rookie Runner', rarity: 'common', isDefault: true, unlockLevel: null, priceSoft: null, pricePremium: null },
  { id: 'driver_default', category: 'driver', name: 'Cadet', rarity: 'common', isDefault: true, unlockLevel: null, priceSoft: null, pricePremium: null },
  { id: 'wheel_default', category: 'wheel', name: 'Standard Treads', rarity: 'common', isDefault: true, unlockLevel: null, priceSoft: null, pricePremium: null },

  // Level-unlock rewards (must match LEVEL_REWARDS below).
  { id: 'kart_basic_blue', category: 'kart', name: 'Azure Dash', rarity: 'common', isDefault: false, unlockLevel: 2, priceSoft: null, pricePremium: null },
  { id: 'driver_robot', category: 'driver', name: 'Unit-7', rarity: 'rare', isDefault: false, unlockLevel: 5, priceSoft: null, pricePremium: null },
  { id: 'wheel_flame', category: 'wheel', name: 'Flame Riders', rarity: 'rare', isDefault: false, unlockLevel: 10, priceSoft: null, pricePremium: null },
  { id: 'trail_sparkle', category: 'trail', name: 'Sparkle Trail', rarity: 'rare', isDefault: false, unlockLevel: 15, priceSoft: null, pricePremium: null },
  { id: 'kart_rocket', category: 'kart', name: 'Rocketeer', rarity: 'epic', isDefault: false, unlockLevel: 20, priceSoft: null, pricePremium: null },
  { id: 'emote_victory_dance', category: 'emote', name: 'Victory Dance', rarity: 'epic', isDefault: false, unlockLevel: 25, priceSoft: null, pricePremium: null },

  // Shop items — purchasable, not level-gated.
  { id: 'kart_flame_rider', category: 'kart', name: 'Flame Rider', rarity: 'rare', isDefault: false, unlockLevel: null, priceSoft: 1200, pricePremium: null },
  { id: 'driver_ninja', category: 'driver', name: 'Shadow', rarity: 'epic', isDefault: false, unlockLevel: null, priceSoft: 2500, pricePremium: null },
  { id: 'wheel_chrome', category: 'wheel', name: 'Chrome Spinners', rarity: 'rare', isDefault: false, unlockLevel: null, priceSoft: 900, pricePremium: null },
  { id: 'trail_rainbow', category: 'trail', name: 'Rainbow Road', rarity: 'epic', isDefault: false, unlockLevel: null, priceSoft: 3000, pricePremium: null },
  { id: 'emote_taunt', category: 'emote', name: 'Taunt', rarity: 'common', isDefault: false, unlockLevel: null, priceSoft: 500, pricePremium: null },
  { id: 'kart_gold', category: 'kart', name: 'Gilded Beast', rarity: 'legendary', isDefault: false, unlockLevel: null, priceSoft: null, pricePremium: 800 },
  { id: 'driver_captain', category: 'driver', name: 'Captain Nitro', rarity: 'legendary', isDefault: false, unlockLevel: null, priceSoft: null, pricePremium: 600 },
];

const CATALOG_BY_ID = new Map(ITEM_CATALOG.map((i) => [i.id, i]));
export function getCatalogItem(id: string): CatalogItem | undefined {
  return CATALOG_BY_ID.get(id);
}
/** The starter items granted to every new account. */
export const DEFAULT_ITEM_IDS: string[] = ITEM_CATALOG.filter((i) => i.isDefault).map((i) => i.id);

// ---- XP & levels (playbook Feature 4.4) ----

export interface MatchResultLike {
  kills: number;
  score: number;
  /** 1-based finishing position. */
  placement: number;
}

/** XP earned from a single match. Exact formula is authority-side and client-preview. */
export function calculateMatchXP(result: MatchResultLike): number {
  let xp = 50; // base for completing a match
  xp += result.kills * 20; // 20 per kill
  xp += Math.max(0, result.score) * 5; // 5 per score point
  if (result.placement === 1) xp += 100; // win bonus
  if (result.placement <= 3) xp += 50; // podium bonus
  return xp;
}

/** XP required to advance FROM `level` to `level + 1`. */
export function xpForLevel(level: number): number {
  if (level <= 10) return 500; // easy early levels
  if (level <= 30) return 500 + (level - 10) * 75; // scaling mid-game
  return 2000; // long-term grind
}

/** Items auto-granted on reaching a given level. */
export const LEVEL_REWARDS: Record<number, string[]> = {
  2: ['kart_basic_blue'],
  5: ['driver_robot'],
  10: ['wheel_flame'],
  15: ['trail_sparkle'],
  20: ['kart_rocket'],
  25: ['emote_victory_dance'],
};

export interface LevelUpResult {
  level: number; // resulting level
  xp: number; // resulting *carry-over* XP into the current level
  unlocks: string[]; // item ids granted by crossing level thresholds
}

/**
 * Apply an XP gain to a player's (level, xp-into-level) and roll up any levels
 * crossed, collecting the reward items. `xp` is XP already accumulated toward the
 * *current* level (0-based within the level), matching the DB convention.
 */
export function applyXp(level: number, xpIntoLevel: number, gained: number): LevelUpResult {
  let lvl = level;
  let xp = xpIntoLevel + gained;
  const unlocks: string[] = [];
  // Safety cap: never loop forever on absurd inputs.
  let guard = 0;
  while (xp >= xpForLevel(lvl) && guard < 10_000) {
    xp -= xpForLevel(lvl);
    lvl += 1;
    if (LEVEL_REWARDS[lvl]) unlocks.push(...LEVEL_REWARDS[lvl]);
    guard += 1;
  }
  return { level: lvl, xp, unlocks };
}

// ---- Daily challenges (playbook Feature 4.6) ----

export interface ChallengeTemplate {
  id: string;
  description: string;
  target: number;
  rewardXp: number;
  rewardCurrency: number;
  /** Which per-match stat drives progress. */
  metric: 'kills' | 'matches' | 'wins' | 'missile_hits' | 'survive_120' | 'score';
}

export const CHALLENGE_POOL: ChallengeTemplate[] = [
  { id: 'kill_5', description: 'Get 5 kills', target: 5, rewardXp: 150, rewardCurrency: 50, metric: 'kills' },
  { id: 'kill_10', description: 'Get 10 kills', target: 10, rewardXp: 300, rewardCurrency: 100, metric: 'kills' },
  { id: 'kill_15', description: 'Get 15 kills', target: 15, rewardXp: 400, rewardCurrency: 130, metric: 'kills' },
  { id: 'play_3', description: 'Play 3 matches', target: 3, rewardXp: 100, rewardCurrency: 30, metric: 'matches' },
  { id: 'play_5', description: 'Play 5 matches', target: 5, rewardXp: 180, rewardCurrency: 55, metric: 'matches' },
  { id: 'win_1', description: 'Win a match', target: 1, rewardXp: 200, rewardCurrency: 75, metric: 'wins' },
  { id: 'win_3', description: 'Win 3 matches', target: 3, rewardXp: 500, rewardCurrency: 200, metric: 'wins' },
  { id: 'podium_2', description: 'Reach the podium twice', target: 2, rewardXp: 220, rewardCurrency: 70, metric: 'wins' },
  { id: 'use_missile_10', description: 'Hit 10 missile shots', target: 10, rewardXp: 200, rewardCurrency: 60, metric: 'missile_hits' },
  { id: 'use_missile_20', description: 'Hit 20 missile shots', target: 20, rewardXp: 350, rewardCurrency: 110, metric: 'missile_hits' },
  { id: 'survive_120', description: 'Survive 120s without dying', target: 1, rewardXp: 250, rewardCurrency: 80, metric: 'survive_120' },
  { id: 'score_20', description: 'Score 20 points', target: 20, rewardXp: 160, rewardCurrency: 50, metric: 'score' },
  { id: 'score_40', description: 'Score 40 points', target: 40, rewardXp: 300, rewardCurrency: 95, metric: 'score' },
  { id: 'kill_7', description: 'Get 7 kills', target: 7, rewardXp: 210, rewardCurrency: 70, metric: 'kills' },
  { id: 'play_10', description: 'Play 10 matches', target: 10, rewardXp: 320, rewardCurrency: 100, metric: 'matches' },
  { id: 'win_2', description: 'Win 2 matches', target: 2, rewardXp: 340, rewardCurrency: 120, metric: 'wins' },
];

const CHALLENGE_BY_ID = new Map(CHALLENGE_POOL.map((c) => [c.id, c]));
export function getChallengeTemplate(id: string): ChallengeTemplate | undefined {
  return CHALLENGE_BY_ID.get(id);
}

/** Number of daily challenges assigned per player per day. */
export const DAILY_CHALLENGE_COUNT = 3;

// ---- Shop rotation (playbook Feature 5.4, brought forward minimally) ----

/** How many items are in the daily shop rotation. */
export const DAILY_SHOP_SIZE = 4;

/** Deterministic string hash (FNV-1a) for seeding the daily shop by date. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
