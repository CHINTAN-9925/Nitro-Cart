import {
  DAILY_SHOP_SIZE,
  hashString,
  ITEM_CATALOG,
  getCatalogItem,
  type CatalogItem,
  type PurchaseResponse,
  type ShopItem,
  type ShopResponse,
} from '@nitro-clash/shared';
import { getDb } from '../db/connection';
import { ApiError } from '../util/validation';
import { todayUtc } from '../util/date';

/** Items in the weekly rotation. */
const WEEKLY_SHOP_SIZE = 6;

/** Deterministic shuffle seeded by an integer (mulberry32). */
function seededShuffle<T>(arr: T[], seed: number): T[] {
  let s = seed >>> 0;
  const rand = (): number => {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** Items eligible for the shop: purchasable, not free defaults, not season-exclusive. */
function eligible(): CatalogItem[] {
  return ITEM_CATALOG.filter((i) => !i.isDefault && (i.priceSoft !== null || i.pricePremium !== null));
}

/** The deterministic daily rotation for a given date. */
export function dailyRotation(date = todayUtc()): CatalogItem[] {
  const seed = hashString(date + 'daily');
  return seededShuffle(eligible(), seed).slice(0, DAILY_SHOP_SIZE);
}

/** ISO-week bucket for a UTC date string, so the weekly rotation is stable for 7 days. */
function weekKey(date: string): string {
  const week = Math.floor(Date.parse(date + 'T00:00:00Z') / (7 * 86_400_000));
  return String(week);
}

/** The deterministic weekly rotation (6 items). */
export function weeklyRotation(date = todayUtc()): CatalogItem[] {
  const seed = hashString(weekKey(date) + 'weekly');
  return seededShuffle(eligible(), seed).slice(0, WEEKLY_SHOP_SIZE);
}

/** The deterministic featured item — always a premium-priced cosmetic. */
export function featuredItem(date = todayUtc()): CatalogItem | null {
  const premiumEligible = eligible().filter((i) => i.pricePremium !== null);
  if (premiumEligible.length === 0) return null;
  const seed = hashString(date + 'featured');
  return seededShuffle(premiumEligible, seed)[0] ?? null;
}

/** Every item currently purchasable across all rotations. */
function currentRotationIds(date = todayUtc()): Set<string> {
  const ids = new Set<string>();
  for (const i of dailyRotation(date)) ids.add(i.id);
  for (const i of weeklyRotation(date)) ids.add(i.id);
  const f = featuredItem(date);
  if (f) ids.add(f.id);
  return ids;
}

function nextUtcMidnight(): string {
  const d = new Date();
  d.setUTCHours(24, 0, 0, 0);
  return d.toISOString();
}

/** Next weekly rollover: UTC midnight starting the next ISO-week bucket. */
function nextWeeklyRollover(): string {
  const bucketMs = 7 * 86_400_000;
  return new Date((Math.floor(Date.now() / bucketMs) + 1) * bucketMs).toISOString();
}

function toShopItem(i: CatalogItem, owned: Set<string>): ShopItem {
  return {
    id: i.id,
    category: i.category,
    name: i.name,
    rarity: i.rarity,
    priceSoft: i.priceSoft,
    pricePremium: i.pricePremium,
    owned: owned.has(i.id),
  };
}

export async function getShop(playerId: string): Promise<ShopResponse> {
  const ownedRows = await getDb().selectFrom('player_items').select('item_id').where('player_id', '=', playerId).execute();
  const owned = new Set(ownedRows.map((r) => r.item_id));
  const featured = featuredItem();
  return {
    rotationEndsAt: nextUtcMidnight(),
    weeklyEndsAt: nextWeeklyRollover(),
    items: dailyRotation().map((i) => toShopItem(i, owned)),
    weekly: weeklyRotation().map((i) => toShopItem(i, owned)),
    featured: featured ? toShopItem(featured, owned) : null,
  };
}

export async function purchase(
  playerId: string,
  itemId: string,
  currency: 'soft' | 'premium',
): Promise<PurchaseResponse> {
  const item = getCatalogItem(itemId);
  if (!item) throw new ApiError(404, 'Unknown item');
  if (!currentRotationIds().has(itemId)) throw new ApiError(400, 'Item not in current shop');

  const price = currency === 'soft' ? item.priceSoft : item.pricePremium;
  if (price === null || price === undefined) throw new ApiError(400, `Item not purchasable with ${currency} currency`);

  return getDb().transaction().execute(async (tx): Promise<PurchaseResponse> => {
    const player = await tx
      .selectFrom('players')
      .select(['currency_soft', 'currency_premium'])
      .where('id', '=', playerId)
      .forUpdate()
      .executeTakeFirst();
    if (!player) throw new ApiError(404, 'Player not found');

    const already = await tx
      .selectFrom('player_items')
      .select('item_id')
      .where('player_id', '=', playerId)
      .where('item_id', '=', itemId)
      .executeTakeFirst();
    if (already) throw new ApiError(409, 'Already owned');

    const balance = currency === 'soft' ? player.currency_soft : player.currency_premium;
    if (balance < price) throw new ApiError(402, 'Insufficient funds');

    await tx
      .updateTable('players')
      .set((eb) =>
        currency === 'soft'
          ? { currency_soft: eb('currency_soft', '-', price), updated_at: new Date() }
          : { currency_premium: eb('currency_premium', '-', price), updated_at: new Date() },
      )
      .where('id', '=', playerId)
      .execute();
    await tx.insertInto('player_items').values({ player_id: playerId, item_id: itemId }).execute();

    const updated = await tx
      .selectFrom('players')
      .select(['currency_soft', 'currency_premium'])
      .where('id', '=', playerId)
      .executeTakeFirstOrThrow();

    return {
      success: true,
      newBalanceSoft: updated.currency_soft,
      newBalancePremium: updated.currency_premium,
      itemId,
    };
  });
}
