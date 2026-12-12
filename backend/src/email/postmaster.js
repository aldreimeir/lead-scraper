// Google Postmaster Tools: Gmail's own daily numbers for the sending domain (the share of email that
// Gmail users reported as spam, SPF/DKIM/DMARC pass rates and delivery errors), read through the
// Postmaster Tools API v2 with a read-only permission. Google publishes a day's numbers a day or two
// later, and only for days when enough email reached Gmail users, so a small sender has blank days.
import { config } from '../config.js';
import { query } from '../db.js';
import { encrypt, decrypt } from '../crypto.js';
import { getState, setState } from '../settings.js';
import { getOAuthClient, tokenRequest } from './gmail.js';

export const POSTMASTER_SCOPE = 'https://www.googleapis.com/auth/postmaster.traffic.readonly';
const SCOPES = ['openid', 'email', POSTMASTER_SCOPE];
const ACCOUNT_KEY = 'postmaster_account';
const SYNC_KEY = 'postmaster_sync';
export const HISTORY_DAYS = 120;
export const API_LIBRARY_URL = 'https://console.cloud.google.com/apis/library/gmailpostmastertools.googleapis.com';

export class PostmasterError extends Error {
  constructor(message, { kind = 'other', status } = {}) {
    super(message);
    this.kind = kind; // not_connected | no_client | reconnect | scope | api_disabled | no_access | rate_limited | network | other
    this.status = status;
  }
}

/** Google's sign-in address for a read-only Postmaster Tools permission (any account that can see the domain). */
export function postmasterAuthUrl({ clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline', // keeps working without signing in again
    prompt: 'consent select_account',
    state,
  });
  return `${config.google.authUrl}?${params}`;
}

/** The signed-in account's address, from the ID token Google's token endpoint returned (over TLS). */
export function emailFromIdToken(idToken) {
  try {
    const payload = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8'));
    return payload.email ? String(payload.email).toLowerCase() : null;
  } catch {
    return null;
  }
}

let memToken = null; // { token, expiresAt }

export async function completePostmasterConnection(tokens) {
  if (!String(tokens.scope || '').includes(POSTMASTER_SCOPE)) {
    throw new PostmasterError('Postmaster Tools permission wasn’t granted. Connect again and allow it on Google’s screen.', { kind: 'scope' });
  }
  if (!tokens.refresh_token) throw new PostmasterError('Google didn’t give a lasting permission. Click Connect again.', { kind: 'reconnect' });
  const account = {
    email: emailFromIdToken(tokens.id_token),
    refresh_token_enc: encrypt(tokens.refresh_token),
    connected_at: new Date().toISOString(),
  };
  await setState(ACCOUNT_KEY, account);
  await setState(SYNC_KEY, null);
  memToken = tokens.access_token ? { token: tokens.access_token, expiresAt: Date.now() + ((Number(tokens.expires_in) || 3600) - 60) * 1000 } : null;
  return { email: account.email, connectedAt: account.connected_at };
}

export async function disconnectPostmaster() {
  const account = await getState(ACCOUNT_KEY);
  const refresh = account?.refresh_token_enc ? decrypt(account.refresh_token_enc) : null;
  if (refresh) {
    await fetch(`${config.google.revokeUrl}?token=${encodeURIComponent(refresh)}`, { method: 'POST', signal: AbortSignal.timeout(10000) }).catch(() => {});
  }
  memToken = null;
  await setState(ACCOUNT_KEY, null);
  await setState(SYNC_KEY, null);
}

export async function postmasterConnection() {
  const [account, sync, client] = await Promise.all([getState(ACCOUNT_KEY), getState(SYNC_KEY), getOAuthClient()]);
  return {
    connected: Boolean(account?.refresh_token_enc),
    email: account?.email || null,
    connectedAt: account?.connected_at || null,
    clientConfigured: Boolean(client),
    sync: sync || null,
  };
}

async function accessToken() {
  if (memToken && memToken.expiresAt > Date.now()) return memToken.token;
  const account = await getState(ACCOUNT_KEY);
  const refresh = account?.refresh_token_enc ? decrypt(account.refresh_token_enc) : null;
  if (!refresh) throw new PostmasterError('Postmaster Tools isn’t connected.', { kind: 'not_connected' });
  const client = await getOAuthClient();
  if (!client) throw new PostmasterError('The Google OAuth client (Client ID and secret) is missing. Add it in Outreach → Settings under Sign in with Google.', { kind: 'no_client' });
  try {
    const json = await tokenRequest({
      client_id: client.clientId, client_secret: client.clientSecret, refresh_token: refresh, grant_type: 'refresh_token',
    });
    memToken = { token: json.access_token, expiresAt: Date.now() + ((Number(json.expires_in) || 3600) - 60) * 1000 };
    return json.access_token;
  } catch (err) {
    if (err.reconnect) throw new PostmasterError('Google stopped the app’s access to Postmaster Tools (the permission was removed or ran out). Click Connect again.', { kind: 'reconnect' });
    throw new PostmasterError(err.message, { kind: 'other' });
  }
}

/** Turns Google's error into one the owner can act on. */
export function readPostmasterError(status, json, domain = config.sender.domain) {
  const e = json?.error || {};
  const text = `${e.status || ''} ${e.message || ''} ${JSON.stringify(e.details || [])}`;
  if (status === 401) {
    return new PostmasterError('Google turned down the app’s permission. Click Connect again.', { kind: 'reconnect', status });
  }
  if (/SERVICE_DISABLED|accessNotConfigured|has not been used in project|API has not been used|it is disabled/i.test(text)) {
    return new PostmasterError('The Gmail Postmaster Tools API isn’t switched on in your Google Cloud project. Open the API page in Google Cloud (the same project as your OAuth client), click Enable, wait a minute, then click Refresh.', { kind: 'api_disabled', status });
  }
  if (status === 403 || status === 404) {
    return new PostmasterError(`This Google account can’t see ${domain} in Postmaster Tools. Connect with the account that added ${domain} there, or add this account under the domain’s users in Postmaster Tools.`, { kind: 'no_access', status });
  }
  if (status === 429) return new PostmasterError('Google asked the app to slow down. It will try again later.', { kind: 'rate_limited', status });
  return new PostmasterError(`Google Postmaster Tools answered ${status}${e.message ? `: ${e.message}` : ''}.`, { kind: 'other', status });
}

async function postmasterApi(path, { method = 'GET', body } = {}) {
  const token = await accessToken();
  let resp;
  try {
    resp = await fetch(`${config.google.postmasterBase}/v2/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    throw new PostmasterError(`Couldn’t reach Google Postmaster Tools (${err.message}).`, { kind: 'network' });
  }
  const json = await resp.json().catch(() => ({}));
  if (resp.ok) return json;
  if (resp.status === 401) memToken = null;
  throw readPostmasterError(resp.status, json);
}

const dateParts = (d) => ({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() });
const dateKey = (o) => `${o.year}-${String(o.month).padStart(2, '0')}-${String(o.day).padStart(2, '0')}`;

/** A StatisticValue as a number (or null). */
export function numberValue(v) {
  if (!v) return null;
  const n = v.doubleValue ?? v.floatValue ?? (v.intValue != null ? Number(v.intValue) : null);
  return Number.isFinite(Number(n)) && n !== null ? Number(n) : null;
}

/**
 * Google's v2 API doesn't say whether rates are fractions (0.001) or percentages (0.1), so this reads the
 * scale off the authentication pass rates, which sit near 1 or near 100. Without them it assumes
 * fractions, as the older API did. Rows: [{ date, spam, spf, dkim, dmarc, errors }] → same, as fractions.
 */
export function normaliseRates(rows) {
  const keys = ['spam', 'spf', 'dkim', 'dmarc', 'errors'];
  const values = rows.flatMap((r) => keys.map((k) => r[k])).filter((v) => Number.isFinite(v));
  const percent = values.some((v) => v > 1.000001);
  const f = percent ? 0.01 : 1;
  return {
    scale: percent ? 'percent' : 'fraction',
    rows: rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, keys.includes(k) && Number.isFinite(v) ? v * f : v]))),
  };
}

async function queryStats(domain, metricDefinitions, start, end) {
  const byDate = new Map();
  let pageToken;
  for (let page = 0; page < 25; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const json = await postmasterApi(`domains/${encodeURIComponent(domain)}/domainStats:query`, {
      method: 'POST',
      body: {
        metricDefinitions,
        timeQuery: { dateRanges: { dateRanges: [{ start: dateParts(start), end: dateParts(end) }] } },
        aggregationGranularity: 'DAILY',
        pageSize: 200,
        ...(pageToken ? { pageToken } : {}),
      },
    });
    for (const s of json.domainStats || []) {
      if (!s.date?.year) continue;
      const key = dateKey(s.date);
      const row = byDate.get(key) || { date: key };
      row[s.metric] = numberValue(s.value);
      byDate.set(key, row);
    }
    pageToken = json.nextPageToken;
    if (!pageToken) break;
  }
  return byDate;
}

/** Daily numbers for the last `days` days: { scale, rows: [{ date, spam, spf, dkim, dmarc, errors }] }. */
export async function fetchDomainStats(domain, { days = HISTORY_DAYS, now = new Date() } = {}) {
  const start = new Date(now.getTime() - days * 86400000);
  // The spam rate is what matters, so it's asked for on its own; the extra numbers can't break it.
  const rows = await queryStats(domain, [{ name: 'spam', baseMetric: { standardMetric: 'SPAM_RATE' } }], start, now);
  try {
    const extra = await queryStats(domain, [
      { name: 'spf', baseMetric: { standardMetric: 'AUTH_SUCCESS_RATE' }, filter: 'auth_type = "spf"' },
      { name: 'dkim', baseMetric: { standardMetric: 'AUTH_SUCCESS_RATE' }, filter: 'auth_type = "dkim"' },
      { name: 'dmarc', baseMetric: { standardMetric: 'AUTH_SUCCESS_RATE' }, filter: 'auth_type = "dmarc"' },
      { name: 'errors', baseMetric: { standardMetric: 'DELIVERY_ERROR_RATE' } },
    ], start, now);
    for (const [key, r] of extra) rows.set(key, { ...(rows.get(key) || { date: key }), ...r });
  } catch (err) {
    if (['reconnect', 'api_disabled', 'no_access'].includes(err.kind)) throw err;
  }
  return normaliseRates([...rows.values()].sort((a, b) => (a.date < b.date ? -1 : 1)));
}

const status = (s) => s?.status || 'STATE_UNSPECIFIED';

/** Google's compliance checklist for bulk senders (SPF, DKIM, DMARC, spam rate, unsubscribe…). */
export async function fetchCompliance(domain) {
  const json = await postmasterApi(`domains/${encodeURIComponent(domain)}/complianceStatus`);
  const data = json.complianceData || {};
  return {
    rows: (data.rowData || []).map((r) => ({ requirement: r.requirement, status: status(r.status) })),
    oneClickUnsubscribe: data.oneClickUnsubscribeVerdict ? { status: status(data.oneClickUnsubscribeVerdict.status), reason: data.oneClickUnsubscribeVerdict.reason || null } : null,
    honorUnsubscribe: data.honorUnsubscribeVerdict ? { status: status(data.honorUnsubscribeVerdict.status), reason: data.honorUnsubscribeVerdict.reason || null } : null,
    deliverability: data.deliverabilityStatusVerdict ? { status: status(data.deliverabilityStatusVerdict.state), reason: data.deliverabilityStatusVerdict.reason || null } : null,
  };
}

let running = null;

/** Fetches the latest numbers into postmaster_stats. Never throws: the outcome is kept for the dashboard. */
export function syncPostmaster(opts = {}) {
  if (!running) running = doSync(opts).finally(() => { running = null; });
  return running;
}

async function doSync({ now = new Date() } = {}) {
  const account = await getState(ACCOUNT_KEY);
  if (!account?.refresh_token_enc) return null;
  const domain = config.sender.domain;
  const previous = await getState(SYNC_KEY);
  const result = { at: now.toISOString(), domain, ok: true, error: null, errorKind: null, days: 0, latestDate: null, scale: null,
    compliance: previous?.domain === domain ? previous.compliance || null : null, complianceAt: previous?.complianceAt || null };
  try {
    const { rows, scale } = await fetchDomainStats(domain, { now });
    for (const r of rows) {
      // eslint-disable-next-line no-await-in-loop
      await query(
        `INSERT INTO postmaster_stats (domain, date, spam_rate, spf_rate, dkim_rate, dmarc_rate, delivery_error_rate, fetched_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
         ON CONFLICT (domain, date) DO UPDATE SET spam_rate = EXCLUDED.spam_rate, spf_rate = EXCLUDED.spf_rate,
           dkim_rate = EXCLUDED.dkim_rate, dmarc_rate = EXCLUDED.dmarc_rate, delivery_error_rate = EXCLUDED.delivery_error_rate, fetched_at = NOW()`,
        [domain, r.date, r.spam ?? null, r.spf ?? null, r.dkim ?? null, r.dmarc ?? null, r.errors ?? null],
      );
    }
    result.days = rows.length;
    result.latestDate = rows.length ? rows[rows.length - 1].date : null;
    result.scale = rows.length ? scale : null;
    try {
      result.compliance = await fetchCompliance(domain);
      result.complianceAt = now.toISOString();
    } catch (err) {
      result.complianceError = err.message;
    }
  } catch (err) {
    result.ok = false;
    result.error = err.message;
    result.errorKind = err.kind || 'other';
  }
  await setState(SYNC_KEY, result);
  if (!result.ok) console.warn(`[postmaster] ${result.error}`);
  return result;
}

let timer = null;
let first = null;
/** Syncs a minute after start, then every POSTMASTER_SYNC_MS (6 hours); afterSync runs after each good sync. */
export function startPostmasterSync({ afterSync } = {}) {
  const run = async () => {
    try {
      const result = await syncPostmaster();
      if (result?.ok && afterSync) await afterSync(result);
    } catch (err) {
      console.error('[postmaster] sync failed:', err.message);
    }
  };
  first = setTimeout(run, 60 * 1000);
  timer = setInterval(run, config.workers.postmasterSyncMs);
}
export function stopPostmasterSync() { clearTimeout(first); clearInterval(timer); }
