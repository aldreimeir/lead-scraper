import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { pool } from './db.js';
import { migrateSettings } from './settings.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function migrate() {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(sql);
  await migrateSettings();
}

// Run directly: `node src/migrate.js`
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!config.databaseUrl) {
    console.error('[migrate] DATABASE_URL is not set. On Railway add a Postgres database and set DATABASE_URL=${{Postgres.DATABASE_URL}} on this service.');
    process.exit(1);
  }
  migrate()
    .then(() => { console.log('[migrate] schema applied'); return pool.end(); })
    .catch((err) => { console.error('[migrate] failed:', err); process.exit(1); });
}
