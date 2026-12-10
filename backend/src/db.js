import pg from 'pg';
import { config } from './config.js';

const { Pool, types } = pg;

// Return NUMERIC as JS numbers (prices, ratings) instead of strings.
types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
// BIGINT counts (COUNT(*)) as numbers.
types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

if (!config.databaseUrl) {
  console.warn('[db] DATABASE_URL is not set: queries will fail until it is provided.');
}

const needsSsl = /railway|render|neon|supabase|amazonaws|sslmode=require/i.test(config.databaseUrl)
  && !/sslmode=disable/i.test(config.databaseUrl);

export const pool = new Pool({
  connectionString: config.databaseUrl,
  ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
  max: 12,
  idleTimeoutMillis: 30000,
});

pool.on('error', (err) => console.error('[db] idle client error', err.message));

export const query = (text, params) => pool.query(text, params);

export async function one(text, params) {
  const { rows } = await pool.query(text, params);
  return rows[0] || null;
}

export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
