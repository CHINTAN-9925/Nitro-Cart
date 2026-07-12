// Minimal forward-only migration runner. Applies every .sql file in ./migrations
// in lexical order exactly once, tracking applied files in a _migrations table.
// Also seeds the item catalog from the shared ITEM_CATALOG (content source of truth).
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ITEM_CATALOG } from '@nitro-clash/shared';
import { getPool, closeDb } from './connection';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(HERE, 'migrations');

export async function runMigrations(log: (m: string) => void = () => {}): Promise<void> {
  const pool = getPool();
  await pool.query(
    `CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  );
  const applied = new Set(
    (await pool.query<{ name: string }>('SELECT name FROM _migrations')).rows.map((r) => r.name),
  );

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO _migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
      log(`applied ${file}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  await seedCatalog(log);
}

/** Upsert the shared item catalog so the DB content matches the code. */
async function seedCatalog(log: (m: string) => void): Promise<void> {
  const pool = getPool();
  for (const item of ITEM_CATALOG) {
    await pool.query(
      `INSERT INTO item_catalog (id, category, name, rarity, is_default, unlock_level, price_soft, price_premium, season)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (id) DO UPDATE SET
         category=EXCLUDED.category, name=EXCLUDED.name, rarity=EXCLUDED.rarity,
         is_default=EXCLUDED.is_default, unlock_level=EXCLUDED.unlock_level,
         price_soft=EXCLUDED.price_soft, price_premium=EXCLUDED.price_premium, season=EXCLUDED.season`,
      [
        item.id,
        item.category,
        item.name,
        item.rarity,
        item.isDefault,
        item.unlockLevel,
        item.priceSoft,
        item.pricePremium,
        null,
      ],
    );
  }
  log(`seeded ${ITEM_CATALOG.length} catalog items`);
}

// Allow `npm run migrate` / `tsx src/db/migrate.ts` as a standalone command.
if (import.meta.url === `file://${process.argv[1]}`) {
  runMigrations((m) => console.log(`[migrate] ${m}`))
    .then(() => closeDb())
    .then(() => {
      console.log('[migrate] done');
      process.exit(0);
    })
    .catch((err) => {
      console.error('[migrate] failed:', err);
      process.exit(1);
    });
}
