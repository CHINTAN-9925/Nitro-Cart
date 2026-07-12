import { randomUUID } from 'node:crypto';
import {
  DEFAULT_ITEM_IDS,
  LEAVE_PENALTY,
  getCatalogItem,
  tierForRating,
  xpForLevel,
  type AuthProvider,
  type LeavePenaltyResponse,
  type PlayerProfile,
} from '@nitro-clash/shared';
import type { Selectable } from 'kysely';
import type { PlayersTable } from '../db/schema';
import { getDb } from '../db/connection';
import { ApiError, sanitizeDisplayName } from '../util/validation';
import { assignDailyChallenges } from './ChallengeService';

export type PlayerRow = Selectable<PlayersTable>;

export interface CreatePlayerInput {
  authProvider: AuthProvider;
  displayName: string;
  email?: string | null;
  passwordHash?: string | null;
  googleSub?: string | null;
  region?: string;
}

/** Create a player and seed their starter items, loadout, and daily challenges,
 *  all in one transaction. */
export async function createPlayer(input: CreatePlayerInput): Promise<PlayerRow> {
  const db = getDb();
  const id = randomUUID();
  return db.transaction().execute(async (tx) => {
    const player = await tx
      .insertInto('players')
      .values({
        id,
        auth_provider: input.authProvider,
        display_name: input.displayName,
        email: input.email ?? null,
        password_hash: input.passwordHash ?? null,
        google_sub: input.googleSub ?? null,
        region: input.region ?? 'na',
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    // Grant default items.
    if (DEFAULT_ITEM_IDS.length > 0) {
      await tx
        .insertInto('player_items')
        .values(DEFAULT_ITEM_IDS.map((item_id) => ({ player_id: id, item_id })))
        .onConflict((oc) => oc.doNothing())
        .execute();
      // Equip one default per slot.
      const loadout = DEFAULT_ITEM_IDS.map((item_id) => {
        const cat = getCatalogItem(item_id)!.category;
        return { player_id: id, slot: cat, item_id };
      });
      await tx
        .insertInto('player_loadout')
        .values(loadout)
        .onConflict((oc) => oc.columns(['player_id', 'slot']).doNothing())
        .execute();
    }

    await assignDailyChallenges(tx, id);
    return player;
  });
}

export function toProfile(row: PlayerRow): PlayerProfile {
  return {
    id: row.id,
    displayName: row.display_name,
    authProvider: row.auth_provider,
    level: row.level,
    xp: row.xp,
    xpToNext: xpForLevel(row.level),
    currencySoft: row.currency_soft,
    currencyPremium: row.currency_premium,
    rankPoints: row.rank_points,
    rankTier: tierForRating(row.rank_points).name,
    rd: row.rd,
    rankedMatches: row.ranked_matches,
    region: row.region,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

export async function getPlayerRow(playerId: string): Promise<PlayerRow> {
  const row = await getDb().selectFrom('players').selectAll().where('id', '=', playerId).executeTakeFirst();
  if (!row) throw new ApiError(404, 'Player not found');
  return row;
}

export async function getProfile(playerId: string): Promise<PlayerProfile> {
  return toProfile(await getPlayerRow(playerId));
}

/** Apply the ranked leave penalty: deduct rank points + set a queue ban. */
export async function applyLeavePenalty(playerId: string): Promise<LeavePenaltyResponse> {
  const bannedUntil = new Date(Date.now() + LEAVE_PENALTY.banMs);
  const row = await getDb()
    .updateTable('players')
    .set((eb) => ({
      rank_points: eb('rank_points', '-', LEAVE_PENALTY.rankPoints),
      ranked_ban_until: bannedUntil,
      updated_at: new Date(),
    }))
    .where('id', '=', playerId)
    .returning('rank_points')
    .executeTakeFirst();
  if (!row) throw new ApiError(404, 'Player not found');
  return { rankPoints: row.rank_points, bannedUntil: bannedUntil.toISOString() };
}

export async function updateDisplayName(playerId: string, rawName: string): Promise<PlayerProfile> {
  const name = sanitizeDisplayName(rawName);
  if (name.length < 3) throw new ApiError(400, 'Display name must be at least 3 characters');
  const row = await getDb()
    .updateTable('players')
    .set({ display_name: name, updated_at: new Date() })
    .where('id', '=', playerId)
    .returningAll()
    .executeTakeFirst();
  if (!row) throw new ApiError(404, 'Player not found');
  return toProfile(row);
}
