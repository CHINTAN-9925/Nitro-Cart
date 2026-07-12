import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { config } from '../config';
import type { Database } from './schema';

// Postgres numeric/bigint columns come back as strings by default; parse the
// small integer types we use (int4/int8) into JS numbers so the API returns
// numbers, not strings.
pg.types.setTypeParser(20, (v) => parseInt(v, 10)); // int8 / bigint
pg.types.setTypeParser(1700, (v) => parseFloat(v)); // numeric

let pool: pg.Pool | null = null;
let dbInstance: Kysely<Database> | null = null;

export function getPool(): pg.Pool {
  if (!pool) pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
  return pool;
}

export function getDb(): Kysely<Database> {
  if (!dbInstance) {
    dbInstance = new Kysely<Database>({ dialect: new PostgresDialect({ pool: getPool() }) });
  }
  return dbInstance;
}

export async function closeDb(): Promise<void> {
  if (dbInstance) {
    await dbInstance.destroy();
    dbInstance = null;
    pool = null;
  }
}
