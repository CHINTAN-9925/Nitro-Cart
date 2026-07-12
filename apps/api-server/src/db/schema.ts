// Kysely table interfaces — the typed mirror of the SQL migrations. Generated
// columns / defaults are optional on insert via Kysely's Generated<> and
// ColumnType helpers.
import type { Generated } from 'kysely';
import type { AuthProvider, ItemCategory, ItemRarity } from '@nitro-clash/shared';

// Timestamps come back as JS Date (node-postgres) and are DB-defaulted, so they
// are Generated<Date> — optional on insert, settable to a Date on update.
type Timestamp = Generated<Date>;

export interface PlayersTable {
  id: string; // uuid (app-generated)
  auth_provider: AuthProvider;
  email: string | null;
  password_hash: string | null;
  google_sub: string | null;
  display_name: string;
  xp: Generated<number>; // XP toward the current level
  level: Generated<number>;
  currency_soft: Generated<number>;
  currency_premium: Generated<number>;
  rank_points: Generated<number>; // doubles as the Glicko-2 rating `r`
  rd: Generated<number>; // Glicko-2 rating deviation
  volatility: Generated<number>; // Glicko-2 volatility σ
  ranked_matches: Generated<number>;
  ranked_ban_until: Date | null; // ranked leave penalty (queue ban)
  region: Generated<string>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ItemCatalogTable {
  id: string;
  category: ItemCategory;
  name: string;
  rarity: ItemRarity;
  is_default: boolean;
  unlock_level: number | null;
  price_soft: number | null;
  price_premium: number | null;
  season: number | null;
}

export interface PlayerItemsTable {
  player_id: string;
  item_id: string;
  acquired_at: Timestamp;
}

export interface PlayerLoadoutTable {
  player_id: string;
  slot: ItemCategory;
  item_id: string;
}

export interface MatchResultsTable {
  id: Generated<number>;
  match_id: string;
  player_id: string;
  mode: string;
  map_id: string;
  kills: number;
  deaths: number;
  score: number;
  placement: number;
  xp_earned: number;
  ranked: Generated<boolean>;
  created_at: Timestamp;
}

export interface SeasonsTable {
  season_number: number;
  name: string;
  start_date: Date;
  end_date: Date;
  is_active: Generated<boolean>;
}

export interface BattlePassProgressTable {
  player_id: string;
  season: number;
  xp: Generated<number>;
  tier: Generated<number>;
  is_premium: Generated<boolean>;
}

export interface DailyChallengesTable {
  player_id: string;
  challenge_id: string;
  assigned_date: string; // YYYY-MM-DD
  progress: Generated<number>;
  target: number;
  reward_xp: number;
  reward_currency: number;
  completed: Generated<boolean>;
}

export interface Database {
  players: PlayersTable;
  item_catalog: ItemCatalogTable;
  player_items: PlayerItemsTable;
  player_loadout: PlayerLoadoutTable;
  match_results: MatchResultsTable;
  daily_challenges: DailyChallengesTable;
  seasons: SeasonsTable;
  battle_pass_progress: BattlePassProgressTable;
}
