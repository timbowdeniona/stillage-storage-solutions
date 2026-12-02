// Applies schema SQL files in db/migrations to the Postgres at DATABASE_URL_UNPOOLED
// (falling back to DATABASE_URL). Tracks applied files in a _migrations table.
// Skips demo seed migrations (*_seed_*.sql) unless --include-seeds is passed.
// Usage: node --env-file=.env.local scripts/db-migrate.mjs
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';

const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL_UNPOOLED / DATABASE_URL is not set');
  process.exit(1);
}

const includeSeeds = process.argv.includes('--include-seeds');
const dir = 'db/migrations';
const files = (await readdir(dir))
  .filter((f) => f.endsWith('.sql') && (includeSeeds || !f.includes('_seed_')))
  .sort();
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query(
    'CREATE TABLE IF NOT EXISTS _migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())'
  );
  const { rows } = await client.query('SELECT name FROM _migrations');
  const done = new Set(rows.map((r) => r.name));
  for (const file of files) {
    if (done.has(file)) {
      console.log(`skip   ${file}`);
      continue;
    }
    const sql = await readFile(join(dir, file), 'utf8');
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('INSERT INTO _migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
      console.log(`apply  ${file}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  }
} finally {
  await client.end();
}
