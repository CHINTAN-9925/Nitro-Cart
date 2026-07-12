import {
  ITEM_CATALOG,
  getCatalogItem,
  LOADOUT_SLOTS,
  type InventoryItem,
  type ItemCategory,
  type Loadout,
} from '@nitro-clash/shared';
import { getDb } from '../db/connection';
import { getRedis, loadoutCacheKey } from '../db/redis';
import { ApiError } from '../util/validation';

async function ownedItemIds(playerId: string): Promise<Set<string>> {
  const rows = await getDb().selectFrom('player_items').select('item_id').where('player_id', '=', playerId).execute();
  return new Set(rows.map((r) => r.item_id));
}

export async function getLoadout(playerId: string): Promise<Loadout> {
  // Redis cache first (the game-server reads this at match start).
  const cached = await getRedis().get(loadoutCacheKey(playerId));
  if (cached) {
    try {
      return JSON.parse(cached) as Loadout;
    } catch {
      /* fall through to DB */
    }
  }
  const loadout = await loadoutFromDb(playerId);
  await cacheLoadout(playerId, loadout);
  return loadout;
}

async function loadoutFromDb(playerId: string): Promise<Loadout> {
  const rows = await getDb().selectFrom('player_loadout').selectAll().where('player_id', '=', playerId).execute();
  const loadout: Loadout = {};
  for (const r of rows) loadout[r.slot as ItemCategory] = r.item_id;
  return loadout;
}

async function cacheLoadout(playerId: string, loadout: Loadout): Promise<void> {
  await getRedis().set(loadoutCacheKey(playerId), JSON.stringify(loadout), 'EX', 3600);
}

export async function getInventory(playerId: string): Promise<InventoryItem[]> {
  const [owned, loadout] = await Promise.all([ownedItemIds(playerId), loadoutFromDb(playerId)]);
  return ITEM_CATALOG.map((item) => ({
    id: item.id,
    category: item.category,
    name: item.name,
    rarity: item.rarity,
    owned: owned.has(item.id),
    equipped: loadout[item.category] === item.id,
    unlockLevel: item.unlockLevel,
    priceSoft: item.priceSoft,
    pricePremium: item.pricePremium,
  }));
}

export async function equip(playerId: string, slot: ItemCategory, itemId: string): Promise<Loadout> {
  if (!LOADOUT_SLOTS.includes(slot)) throw new ApiError(400, 'Invalid slot');
  const item = getCatalogItem(itemId);
  if (!item) throw new ApiError(404, 'Unknown item');
  if (item.category !== slot) throw new ApiError(400, 'Item does not fit that slot');

  const owns = await getDb()
    .selectFrom('player_items')
    .select('item_id')
    .where('player_id', '=', playerId)
    .where('item_id', '=', itemId)
    .executeTakeFirst();
  if (!owns) throw new ApiError(403, 'You do not own that item');

  await getDb()
    .insertInto('player_loadout')
    .values({ player_id: playerId, slot, item_id: itemId })
    .onConflict((oc) => oc.columns(['player_id', 'slot']).doUpdateSet({ item_id: itemId }))
    .execute();

  const loadout = await loadoutFromDb(playerId);
  await cacheLoadout(playerId, loadout);
  return loadout;
}
