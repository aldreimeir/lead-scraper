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

// Time limits, so a database that stops answering gives an error instead of requests that wait for ever and
// use up the pool. Generous: the longest real work is a booking or a send waiting on Google (up to about a
// minute and a half) while holding a lock, and migrations at startup.
export const DB_LIMITS = {
  connectionTimeoutMillis: 15_000, // getting a connection (a free one from the pool, or a new one)
  statement_timeout: 120_000, // one statement, lock waits included
  idle_in_transaction_session_timeout: 300_000, // a transaction left open (a crash half-way) frees its locks
};

export function poolConfig(connectionString, overrides = {}) {
  return {
    connectionString,
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
    max: 12,
    idleTimeoutMillis: 30000,
    keepAlive: true, // notice a connection the network dropped without saying so
    ...DB_LIMITS,
    ...overrides,
  };
}

export const pool = new Pool(poolConfig(config.databaseUrl));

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
