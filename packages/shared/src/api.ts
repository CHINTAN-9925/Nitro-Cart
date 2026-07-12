// Wire DTOs for the REST API + matchmaking, shared by api-server, game-server,
// and the client so request/response shapes never drift. Phase 4.

import type { ItemCategory } from './progression';
import type { BattlePassReward } from './battlepass';

// ---- Auth ----

export type AuthProvider = 'guest' | 'email' | 'google';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  playerId: string;
}

export interface RegisterRequest {
  email: string;
  password: string;
  displayName?: string;
}
export interface LoginRequest {
  email: string;
  password: string;
}
export interface RefreshRequest {
  refreshToken: string;
}
export interface RefreshResponse {
  accessToken: string;
}
/** Guest → permanent account upgrade (preserves all progress). */
export interface LinkRequest {
  email: string;
  password: string;
}
export interface GoogleAuthRequest {
  idToken: string;
}

// ---- Player profile ----

export interface PlayerProfile {
  id: string;
  displayName: string;
  authProvider: AuthProvider;
  level: number;
  xp: number; // XP accumulated toward the current level
  xpToNext: number; // XP needed to reach the next level
  currencySoft: number;
  currencyPremium: number;
  rankPoints: number;
  /** Rank tier name derived from rankPoints (Bronze…Champion). Phase 5. */
  rankTier: string;
  /** Glicko-2 rating deviation; high early (placement), shrinks as it settles. */
  rd: number;
  /** Ranked matches played (drives placement behaviour). */
  rankedMatches: number;
  region: string;
  createdAt: string;
}

export interface UpdateProfileRequest {
  displayName?: string;
}

// ---- Matches (server-to-server + history) ----

export interface PlayerMatchResult {
  playerId: string;
  kills: number;
  deaths: number;
  score: number;
  placement: number; // 1-based
  /** Optional per-match stats that feed challenges. */
  missileHits?: number;
  survivedWithoutDying?: boolean;
}

/** Body of POST /matches/complete (game-server → API, server-to-server auth). */
export interface MatchCompleteRequest {
  matchId: string;
  mode: string;
  mapId: string;
  duration: number;
  results: PlayerMatchResult[];
  /** Ranked match → update Glicko-2 ratings from the finish order. Phase 5. */
  ranked?: boolean;
}

export interface PlayerXpAward {
  playerId: string;
  xpEarned: number;
  newLevel: number;
  unlocks: string[];
  currencyEarned: number;
  /** Ranked matches only: resulting rank points + signed delta. Phase 5. */
  rankPoints?: number;
  rankDelta?: number;
  /** Battle-pass tier after applying this match's XP. */
  battlePassTier?: number;
}
export interface MatchCompleteResponse {
  awards: PlayerXpAward[];
}

export interface MatchHistoryEntry {
  matchId: string;
  mode: string;
  mapId: string;
  kills: number;
  deaths: number;
  score: number;
  placement: number;
  xpEarned: number;
  createdAt: string;
}

// ---- Inventory & loadout ----

export interface InventoryItem {
  id: string;
  category: ItemCategory;
  name: string;
  rarity: string;
  owned: boolean;
  equipped: boolean;
  /** Set when not owned: how to obtain it. */
  unlockLevel: number | null;
  priceSoft: number | null;
  pricePremium: number | null;
}

export interface InventoryResponse {
  items: InventoryItem[];
}

export type Loadout = Partial<Record<ItemCategory, string>>;
export interface LoadoutResponse {
  loadout: Loadout;
}
export interface EquipRequest {
  slot: ItemCategory;
  itemId: string;
}

// ---- Shop ----

export interface ShopItem {
  id: string;
  category: ItemCategory;
  name: string;
  rarity: string;
  priceSoft: number | null;
  pricePremium: number | null;
  owned: boolean;
}
export interface ShopResponse {
  /** Daily rotation (4 items). Kept as `items` for backward compatibility. */
  items: ShopItem[];
  /** Weekly rotation (6 items). Phase 5. */
  weekly: ShopItem[];
  /** A single featured item (may be premium-priced). Phase 5. */
  featured: ShopItem | null;
  rotationEndsAt: string; // next daily rotation (UTC midnight)
  weeklyEndsAt: string; // next weekly rotation
}
export interface PurchaseRequest {
  itemId: string;
  currency: 'soft' | 'premium';
}
export interface PurchaseResponse {
  success: boolean;
  newBalanceSoft: number;
  newBalancePremium: number;
  itemId: string;
}

// ---- Daily challenges ----

export interface DailyChallengeView {
  challengeId: string;
  description: string;
  progress: number;
  target: number;
  rewardXp: number;
  rewardCurrency: number;
  completed: boolean;
}
export interface DailyChallengesResponse {
  challenges: DailyChallengeView[];
  assignedDate: string;
}

// ---- Leaderboard ----

export type LeaderboardType = 'kills' | 'wins' | 'score';
export type LeaderboardScope = 'global' | 'weekly';

export interface LeaderboardEntry {
  rank: number;
  playerId: string;
  displayName: string;
  score: number;
}
export interface LeaderboardResponse {
  scope: LeaderboardScope;
  type: LeaderboardType;
  entries: LeaderboardEntry[];
}
export interface LeaderboardMeResponse {
  rank: number | null; // null if unranked
  score: number;
}

// ---- Matchmaking ----

export type Region = 'na' | 'eu' | 'asia' | 'sa' | 'oce';
export const REGIONS: Region[] = ['na', 'eu', 'asia', 'sa', 'oce'];

export interface QueueRequest {
  mode?: string; // default 'ffa'
}

export type MatchmakingStatus =
  | { state: 'idle' }
  | { state: 'queued'; playersInQueue: number; etaSeconds: number; waitedMs: number }
  | { state: 'matched'; serverUrl: string; matchId: string };

/** One player waiting in the matchmaking queue (Redis zset payload). */
export interface QueueEntry {
  playerId: string;
  rating: number;
  region: Region;
  enqueuedAt: number;
}

// ---- Ranked (Phase 5) ----

/** Response to POST /players/leave-penalty (ranked rage-quit). */
export interface LeavePenaltyResponse {
  rankPoints: number; // resulting rank points after the deduction
  bannedUntil: string; // ISO — queue ban expiry
}

// ---- Battle pass (Phase 5) ----

export interface BattlePassTierView {
  tier: number;
  free: BattlePassReward | null;
  premium: BattlePassReward | null;
  /** True once the player's tier has reached/passed this tier. */
  reached: boolean;
}

export interface BattlePassView {
  season: number;
  seasonName: string;
  tier: number;
  xpIntoTier: number;
  xpForTier: number; // XP needed to leave the current tier
  isPremium: boolean;
  maxTier: number;
  premiumCost: number;
  tiers: BattlePassTierView[];
}

export interface BattlePassPurchaseResponse {
  success: boolean;
  isPremium: boolean;
  newBalancePremium: number;
  grantedItems: string[];
}
