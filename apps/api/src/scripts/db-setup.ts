/**
 * PostgreSQL (Supabase): the console's tables. Prints the SQL; with --apply it also runs it on DATABASE_URL.
 *   pnpm --filter @kgp/api db-setup            look first
 *   pnpm --filter @kgp/api db-setup --apply    create what is missing (safe to run again)
 */
import { loadConfig } from '../config.ts';
import { createDb } from '../store/db.ts';
import { ensurePostgres, schemaSql } from '../store/postgres.ts';

const config = loadConfig({ ...process.env, REQUIRE_ORIGIN_VERIFY: 'false' });
const db = createDb(config);
if (!db.sql) throw new Error('Set DATABASE_URL first.');
if (process.argv.includes('--apply')) {
  await ensurePostgres(db.sql, db.t);
  console.log(`Tables ${config.tablePrefix}* are ready.`);
} else {
  console.log(schemaSql(db.t));
}
await db.sql.end();
