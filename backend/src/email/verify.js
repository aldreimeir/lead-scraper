// Recipient checks before an address is used: syntax, role/blocked inboxes, and a live MX lookup.
import dns from 'node:dns/promises';
import { query } from '../db.js';
import { cleanEmail } from '../scraper/crawl/extract.js';

const MX_TTL_DAYS = 14;
const memo = new Map(); // domain -> { ok, detail, at }

async function lookupMx(domain) {
  try {
    const mx = await Promise.race([
      dns.resolveMx(domain),
      new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), 6000)),
    ]);
    const usable = (mx || []).filter((r) => r.exchange && r.exchange !== '.');
    if (usable.length) return { ok: true, detail: usable.sort((a, b) => a.priority - b.priority).map((r) => r.exchange).slice(0, 3).join(', ') };
    return { ok: false, detail: 'null MX (domain accepts no email)' };
  } catch (err) {
    if (err.code === 'ENODATA' || err.code === 'ENOTFOUND') {
      // RFC 5321: no MX but an A record means mail goes to the host itself. Rare for real businesses.
      try {
        const a = await dns.resolve4(domain);
        if (a?.length) return { ok: true, detail: 'no MX, falls back to A record' };
      } catch { /* fall through */ }
      return { ok: false, detail: err.code === 'ENOTFOUND' ? 'domain does not exist' : 'no MX record' };
    }
    return { ok: null, detail: `lookup failed (${err.code || err.message})` }; // unknown: don't penalise
  }
}

// If DNS itself is broken (no resolver, network outage), every lookup fails with ENOTFOUND.
// Never treat that as "this domain has no mail server": check a domain that always has MX.
let dnsHealth = { ok: null, at: 0 };
export async function dnsWorks() {
  if (Date.now() - dnsHealth.at < 5 * 60 * 1000 && dnsHealth.ok !== null) return dnsHealth.ok;
  const r = await lookupMx('gmail.com');
  dnsHealth = { ok: r.ok === true, at: Date.now() };
  if (!dnsHealth.ok) console.warn('[verify] DNS lookups are failing on this server: MX checks are skipped for now.');
  return dnsHealth.ok;
}

/** true = domain accepts mail, false = it can't, null = couldn't tell. Cached in memory and in Postgres. */
export async function domainAcceptsMail(domain) {
  const d = String(domain || '').toLowerCase().trim();
  if (!d) return { ok: false, detail: 'no domain' };
  if (!(await dnsWorks())) return { ok: null, detail: 'DNS unavailable on this server', at: Date.now() };
  const m = memo.get(d);
  if (m && Date.now() - m.at < 6 * 3600 * 1000) return m;
  try {
    const row = (await query(`SELECT ok, detail FROM mx_cache WHERE domain = $1 AND checked_at > NOW() - ($2 || ' days')::INTERVAL`, [d, String(MX_TTL_DAYS)])).rows[0];
    if (row) {
      const v = { ok: row.ok, detail: row.detail, at: Date.now() };
      memo.set(d, v);
      return v;
    }
  } catch { /* DB optional here */ }
  const res = await lookupMx(d);
  const v = { ...res, at: Date.now() };
  memo.set(d, v);
  if (res.ok !== null) {
    query(`INSERT INTO mx_cache (domain, ok, detail, checked_at) VALUES ($1, $2, $3, NOW())
           ON CONFLICT (domain) DO UPDATE SET ok = EXCLUDED.ok, detail = EXCLUDED.detail, checked_at = NOW()`, [d, res.ok, res.detail]).catch(() => {});
  }
  return v;
}

/** Full check for one address. status: ok | invalid | no_mx | unknown */
export async function verifyEmail(raw) {
  const email = cleanEmail(raw);
  if (!email) return { email: null, status: 'invalid', detail: 'not a valid address' };
  const mx = await domainAcceptsMail(email.split('@')[1]);
  if (mx.ok === false) return { email, status: 'no_mx', detail: mx.detail };
  if (mx.ok === null) return { email, status: 'unknown', detail: mx.detail };
  return { email, status: 'ok', detail: mx.detail };
}
