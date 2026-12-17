// Monthly caps on the paid APIs (Google Places, Brave Search, Hunter), so a busy month can't run up a bill.
// Every request takes one from the month's allowance before it's sent (counted in api_usage, shared by every
// server); once it's used up, searches carry on without that source and say why. Months follow Pacific time,
// the time zone Google bills in, so the count starts again when Google's free amount does.
import { query } from '../../db.js';
import { getSettings } from '../../settings.js';

export const PAID_SOURCES = {
  google_places: { name: 'Google Places', setting: 'places_monthly_limit' },
  brave: { name: 'Brave Search', setting: 'brave_monthly_limit' },
  hunter_search: { name: 'Hunter Domain Search', setting: 'hunter_search_monthly_limit' },
  hunter_verify: { name: 'Hunter Email Verifier', setting: 'hunter_verify_monthly_limit' },
};
const BILLING_TZ = 'America/Los_Angeles';

/** The billing month a moment falls in, like '2026-12'. */
export function billingMonth(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: BILLING_TZ, year: 'numeric', month: '2-digit' }).formatToParts(now);
  return `${parts.find((p) => p.type === 'year').value}-${parts.find((p) => p.type === 'month').value}`;
}

const limitFor = (settings, source) => Math.max(0, Math.round(Number(settings.scraper?.[PAID_SOURCES[source].setting]) || 0));

/**
 * Takes one request from this month's allowance. Resolves null when the request may go ahead, or the line for
 * the search log (or, with inSearch false, the lead panel) when the month's limit is used up.
 */
export async function takeRequest(source, now = new Date(), { inSearch = true } = {}) {
  const limit = limitFor(await getSettings(), source);
  const { rows } = await query(
    `INSERT INTO api_usage (source, month, count) SELECT $1, $2, 1 WHERE $3::int > 0
     ON CONFLICT (source, month) DO UPDATE SET count = api_usage.count + 1, updated_at = NOW() WHERE api_usage.count < $3::int
     RETURNING count`,
    [source, billingMonth(now), limit],
  );
  if (rows[0]) return null;
  return `${PAID_SOURCES[source].name}: this month’s limit of ${limit.toLocaleString('en-AU')} requests is used up`
    + `${inSearch ? ', so this search goes on without it' : ''}. It starts again next month, or raise the limit in Settings → Data sources.`;
}

/** Requests used this month and the limit, for Settings: { google_places: { used, limit }, brave: { used, limit } }. */
export async function usageThisMonth(settings, now = new Date()) {
  const { rows } = await query('SELECT source, count FROM api_usage WHERE month = $1', [billingMonth(now)]);
  return Object.fromEntries(Object.keys(PAID_SOURCES).map((s) => [s, {
    used: rows.find((r) => r.source === s)?.count || 0,
    limit: limitFor(settings, s),
  }]));
}
