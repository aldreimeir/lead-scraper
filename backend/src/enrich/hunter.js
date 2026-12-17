// Hunter (hunter.io): the people it knows at a company's domain (Domain Search), and whether an address takes mail
// (Email Verifier). Used only when it's switched on in Settings → Data sources and HUNTER_API_KEY is set, and every
// request takes one from the month's allowance before it's sent (src/scraper/sources/quota.js).
//
// What Hunter finds is a suggestion only. An address it gives becomes emailable only once our own crawler has seen it
// on a public page of the brand's own site and the verifier says it's valid (src/enrich/runner.js).
//
// Hunter takes its key in the address (?api_key=), so the addresses asked for are never logged, stored or returned.
import { config } from '../config.js';
import { fetchText } from '../scraper/crawl/fetcher.js';
import { cleanEmail, linkedinPersonUrl } from '../scraper/crawl/extract.js';
import { takeRequest } from '../scraper/sources/quota.js';

export const hunterConfigured = () => Boolean(config.enrich.hunterKey);
export const hunterEnabled = (settings) => Boolean(settings?.scraper?.hunter_enabled) && hunterConfigured();

// What the verifier can say. Only 'valid' lets an address become a lead's main email.
export const VERIFIER_STATUSES = ['valid', 'invalid', 'accept_all', 'webmail', 'disposable', 'unknown'];

const MESSAGES = {
  400: 'Hunter didn’t accept the request',
  401: 'Hunter refused the API key. Check HUNTER_API_KEY in Railway',
  403: 'Hunter refused the request: too many at once, or not in your plan',
  404: 'Hunter has nothing for this',
  422: 'Hunter couldn’t use this domain or address',
  429: 'Hunter’s monthly allowance on your plan is used up',
  451: 'Hunter holds nothing for this person: they asked to be removed',
};

async function call(path, params, { signal } = {}) {
  const qs = new URLSearchParams({ ...params, api_key: config.enrich.hunterKey });
  const r = await fetchText(`${config.enrich.hunterBase}${path}?${qs}`, { kind: 'json', signal, timeoutMs: 30000, maxBytes: 2_000_000 });
  let json = null;
  try { json = JSON.parse(r.text || 'null'); } catch { /* not JSON */ }
  if (!r.ok) {
    const detail = json?.errors?.[0]?.details;
    const known = MESSAGES[r.status];
    const why = known || (typeof detail === 'string' ? detail.slice(0, 160) : null) || (r.status ? `HTTP ${r.status}` : String(r.error || 'no answer'));
    // Never r.url or r.error with the address in it: the address carries the key.
    return { ok: false, status: r.status || null, error: `Hunter: ${why}.`, removed: r.status === 451 };
  }
  return { ok: true, status: r.status, json };
}

/** A LinkedIn profile address from Hunter's `linkedin` field (a full address or just the name in it). */
function hunterLinkedin(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  if (/linkedin\.com\//i.test(s)) return linkedinPersonUrl(/^https?:/i.test(s) ? s : `https://${s.replace(/^\/+/, '')}`);
  return /^[A-Za-z0-9_-]{3,100}$/.test(s) ? linkedinPersonUrl(`https://www.linkedin.com/in/${s}`) : null;
}

const bare = (h) => String(h || '').toLowerCase().replace(/^www\d?\./, '');
/**
 * A page on the brand's own site: its domain (or one under it), or the host its website actually answered on.
 * Never another site, so never LinkedIn, Instagram or Facebook.
 */
export function ownSiteUrl(uri, domains) {
  const list = (Array.isArray(domains) ? domains : [domains]).map(bare).filter(Boolean);
  try {
    const u = new URL(uri);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return null;
    const host = bare(u.host); // with its port, when it has one
    return list.some((d) => host === d || host.endsWith(`.${d}`)) ? u.toString() : null;
  } catch { return null; }
}

/**
 * Hunter's Domain Search answer as the people we keep: a name, an address at the domain itself, and the pages on the
 * brand's own site where Hunter saw it (ours to check). Pages elsewhere are left out, and so is anyone without a name.
 */
export function parseDomainSearch(json, domain, { siteHosts = [] } = {}) {
  const d = bare(domain);
  const own = [d, ...siteHosts];
  const out = [];
  for (const e of json?.data?.emails || []) {
    const email = cleanEmail(e?.value);
    if (!email || bare(email.split('@')[1]) !== d) continue;
    const name = [e.first_name, e.last_name].map((x) => String(x || '').trim()).filter(Boolean).join(' ');
    if (!name || !e.first_name || !e.last_name) continue;
    const sources = (Array.isArray(e.sources) ? e.sources : [])
      .filter((s) => s && s.still_on_page !== false)
      .map((s) => ownSiteUrl(s.uri, own))
      .filter(Boolean);
    const status = String(e.verification?.status || '').toLowerCase();
    out.push({
      full_name: name.replace(/\s+/g, ' ').slice(0, 80),
      title: String(e.position || '').trim().slice(0, 120) || null,
      email,
      linkedin_url: hunterLinkedin(e.linkedin),
      confidence: Number.isFinite(Number(e.confidence)) ? Number(e.confidence) : null,
      seen_on: [...new Set(sources)].slice(0, 5),
      verification: VERIFIER_STATUSES.includes(status) ? status : null,
      verified_at: status && e.verification?.date ? e.verification.date : null,
    });
  }
  return out;
}

/** Hunter's Email Verifier answer: one of VERIFIER_STATUSES, or 'unknown' while Hunter is still checking (HTTP 202). */
export function parseVerifier(json, httpStatus) {
  if (httpStatus === 202) return 'unknown';
  const s = String(json?.data?.status || '').toLowerCase();
  return VERIFIER_STATUSES.includes(s) ? s : 'unknown';
}

/**
 * The people Hunter knows at a domain, at most 10, senior first. One request from the month's allowance.
 * Resolves { ok, people } or { ok: false, error, capped }.
 */
export async function domainSearch(domain, { signal, siteHosts = [] } = {}) {
  if (!hunterConfigured()) return { ok: false, error: 'Hunter: HUNTER_API_KEY isn’t set.' };
  const capped = await takeRequest('hunter_search', new Date(), { inSearch: false });
  if (capped) return { ok: false, error: capped, capped: true };
  const r = await call('/domain-search', { domain: bare(domain), type: 'personal', limit: '10' }, { signal });
  if (!r.ok) return r;
  return { ok: true, people: parseDomainSearch(r.json, domain, { siteHosts }) };
}

/** Whether an address takes mail. One request from the month's allowance. Resolves { ok, status } or { ok: false, error }. */
export async function verifyAddress(email, { signal } = {}) {
  if (!hunterConfigured()) return { ok: false, error: 'Hunter: HUNTER_API_KEY isn’t set.' };
  const capped = await takeRequest('hunter_verify', new Date(), { inSearch: false });
  if (capped) return { ok: false, error: capped, capped: true };
  const r = await call('/email-verifier', { email }, { signal });
  if (!r.ok) return r;
  return { ok: true, status: parseVerifier(r.json, r.status) };
}
