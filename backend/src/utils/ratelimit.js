import { query } from '../db.js';
import { sign } from '../crypto.js';

// A small in-memory limit on how often one visitor can do something: at most `max` times in `windowMs`,
// per key (the visitor's IP address). Used for looking at the booking page's free times, which costs
// nothing (the answer is shared): a restart starting the count again does no harm there.
export function rateLimiter({ max, windowMs }) {
  const hits = new Map(); // key -> timestamps
  return function overLimit(key) {
    const now = Date.now();
    if (hits.size > 10000) { // forget visitors who've gone quiet, so the map can't grow without bound
      for (const [k, list] of hits) if (!list.some((t) => now - t < windowMs)) hits.delete(k);
    }
    const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length >= max) {
      hits.set(key, list);
      return true;
    }
    list.push(now);
    hits.set(key, list);
    return false;
  };
}

// ---- Limits that hold across restarts and servers (the rate_hits table) ----
// For signing in, and booking or changing a call: a restart, or a second server during a deploy, must
// not start the count again. A visitor is a keyed hash of their IP address, never the address.
const keyOf = (key) => sign(String(key), 'rate-limit').slice(0, 32);
let lastSweep = 0;
function sweep() {
  if (Date.now() - lastSweep < 10 * 60_000) return;
  lastSweep = Date.now();
  query(`DELETE FROM rate_hits WHERE at < NOW() - INTERVAL '1 day'`).catch(() => {});
}

/** How many times `key` has been counted in `bucket` in the last `windowMs`. */
export async function recentHits(bucket, key, windowMs) {
  const { rows } = await query(
    `SELECT COUNT(*)::int AS n FROM rate_hits WHERE bucket = $1 AND key = $2 AND at > NOW() - ($3::int * INTERVAL '1 millisecond')`,
    [bucket, keyOf(key), Math.round(windowMs)],
  );
  return rows[0].n;
}

export async function recordHit(bucket, key) {
  sweep();
  await query('INSERT INTO rate_hits (bucket, key) VALUES ($1, $2)', [bucket, keyOf(key)]);
}

export async function clearHits(bucket, key) {
  await query('DELETE FROM rate_hits WHERE bucket = $1 AND key = $2', [bucket, keyOf(key)]);
}

/** Like rateLimiter, kept in the database: counts a try, and says when it's one too many (not counted). */
export function sharedRateLimiter({ bucket, max, windowMs }) {
  return async function overLimit(key) {
    sweep();
    const { rows } = await query(
      `INSERT INTO rate_hits (bucket, key)
       SELECT $1, $2
       WHERE (SELECT COUNT(*) FROM rate_hits
              WHERE bucket = $1 AND key = $2 AND at > NOW() - ($3::int * INTERVAL '1 millisecond')) < $4::int
       RETURNING 1`,
      [bucket, keyOf(key), Math.round(windowMs), max],
    );
    return rows.length === 0;
  };
}
