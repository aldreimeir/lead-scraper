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

const LOCAL_HOST = /^(localhost|127(?:\.\d{1,3}){3}|::1)$/;
const HOSTED_TLS = /railway|render|neon|supabase|amazonaws|sslmode=require/i; // hosts that need TLS (before CA checks)

/**
 * How the app reaches its database. Railway's private network (*.railway.internal) is encrypted by Railway and
 * reachable only inside the project; a link across the internet should check the database's certificate
 * (DATABASE_CA_CERT, or sslmode=verify-full in DATABASE_URL), and gets a warning (log and Settings) when it
 * doesn't. Only DATABASE_CA_CERT changes how the app connects; the rest keeps the TLS it always had.
 * Returns { kind: 'local' | 'private' | 'verified' | 'unverified' | 'plain' | 'unknown', url, ssl, warning }.
 */
export function databaseLink(url, caCert = process.env.DATABASE_CA_CERT) {
  let u;
  try { u = new URL(url); } catch { return { kind: 'unknown', url, ssl: undefined, warning: null }; }
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const mode = (u.searchParams.get('sslmode') || '').toLowerCase();
  const libpq = u.searchParams.get('uselibpqcompat') === 'true';
  if (LOCAL_HOST.test(host)) return { kind: 'local', url, ssl: undefined, warning: null };
  if (host.endsWith('.railway.internal')) return { kind: 'private', url, ssl: { rejectUnauthorized: false }, warning: null };
  const ca = String(caCert || '').replace(/\\n/g, '\n').trim();
  if (ca && mode !== 'disable') {
    // The URL's own ssl settings would replace these (pg reads the URL last), so they're left out.
    for (const k of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat']) u.searchParams.delete(k);
    return { kind: 'verified', url: u.toString(), ssl: { ca, rejectUnauthorized: true }, warning: null };
  }
  // pg checks the certificate for these modes (require and prefer too, unless uselibpqcompat=true).
  if (['verify-full', 'verify-ca'].includes(mode) || (['require', 'prefer'].includes(mode) && !libpq)) {
    return { kind: 'verified', url, ssl: undefined, warning: null };
  }
  const fix = 'On Railway, set DATABASE_URL to ${{Postgres.DATABASE_URL}} (the private network). Elsewhere, add the database’s CA certificate as DATABASE_CA_CERT, or add sslmode=verify-full to DATABASE_URL.';
  if (mode !== 'disable' && (mode === 'no-verify' || libpq || HOSTED_TLS.test(url))) {
    return {
      kind: 'unverified', url, ssl: { rejectUnauthorized: false },
      warning: `The database connection crosses the internet without checking the database’s certificate, so someone in between could read or change your leads. ${fix}`,
    };
  }
  return { kind: 'plain', url, ssl: undefined, warning: `The database connection crosses the internet unencrypted. ${fix}` };
}

const link = databaseLink(config.databaseUrl);
if (config.databaseUrl && link.warning) console.warn(`[db] ${link.warning}`);

// Time limits, so a database that stops answering gives an error instead of requests that wait for ever and
// use up the pool. Generous: the longest real work is a booking or a send waiting on Google (up to about a
// minute and a half) while holding a lock, and migrations at startup.
export const DB_LIMITS = {
  connectionTimeoutMillis: 15_000, // getting a connection (a free one from the pool, or a new one)
  statement_timeout: 120_000, // one statement, lock waits included
  idle_in_transaction_session_timeout: 300_000, // a transaction left open (a crash half-way) frees its locks
};

export function poolConfig(connectionString, overrides = {}) {
  const { url, ssl } = databaseLink(connectionString);
  return {
    connectionString: url,
    ssl,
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
