import dns from 'node:dns';
import net from 'node:net';
import { config } from '../../config.js';
import { Limiter, sleep } from '../../utils/pool.js';

// Global request limiter: N in flight overall, max 2 at once per host (polite + fast).
export const requestLimiter = new Limiter(
  Math.max(8, config.scraper.concurrency * 3),
  config.scraper.perHostConcurrency,
);

const BROWSER_HEADERS = {
  'User-Agent': config.scraper.userAgent,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.5',
  'Accept-Language': 'en-AU,en;q=0.9',
};

function charsetOf(contentType) {
  const m = /charset=([^;]+)/i.exec(contentType || '');
  const cs = (m ? m[1] : 'utf-8').trim().replace(/["']/g, '').toLowerCase();
  try { return new TextDecoder(cs) && cs; } catch { return 'utf-8'; }
}

// ---- Per-host backoff ----
// A site that answers 429/503 is given a pause (its Retry-After, or an increasing delay); one that
// keeps answering 403 is left alone for ten minutes. Requests to a paused host wait if the pause
// is short, otherwise they fail fast with 'host_backoff' instead of hammering it.
const hostState = new Map(); // host -> { until, strikes }
const MAX_WAIT_MS = 4000;
const MAX_PAUSE_MS = 120_000;
const BLOCK_MS = 10 * 60_000;

function retryAfterMs(value, now) {
  if (value == null || value === '') return null;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/** Records how a host answered; returns how long it should be left alone (ms). */
export function noteHostResponse(host, status, retryAfter = null, now = Date.now()) {
  if (!host) return 0;
  const st = hostState.get(host) || { until: 0, strikes: 0 };
  if (status === 429 || status === 503) {
    st.strikes += 1;
    const wait = retryAfterMs(retryAfter, now) ?? 1500 * 2 ** Math.min(st.strikes - 1, 6);
    st.until = now + Math.min(wait, MAX_PAUSE_MS);
  } else if (status === 403) {
    st.strikes += 1;
    if (st.strikes >= 3) st.until = now + BLOCK_MS;
  } else if (status >= 200 && status < 400) {
    if (!st.strikes) return 0;
    st.strikes = 0;
    st.until = 0;
  } else {
    return hostWaitMs(host, now);
  }
  hostState.delete(host);
  hostState.set(host, st);
  if (hostState.size > 5000) hostState.delete(hostState.keys().next().value);
  return Math.max(0, st.until - now);
}

/** How long until a host may be asked again (0 = now). */
export function hostWaitMs(host, now = Date.now()) {
  const st = hostState.get(host);
  return st && st.until > now ? st.until - now : 0;
}

export function resetHostBackoff() {
  hostState.clear();
}

// ---- Only public websites ----
// A brand's website, or a page it redirects to, could point at this server's own network: its
// database, Railway's private network (*.railway.internal) or the cloud's metadata address. Every
// address a request goes to, the first one and each redirect, must be a public one. Redirects are
// followed here, one at a time, rather than by fetch, so each one is checked before it is asked for.
// The addresses of the APIs this app is set up to use (Google Places, web search, OpenStreetMap)
// are trusted as configured. Left open: a site's DNS answering differently to fetch's own lookup a
// moment later; closing that would need another HTTP library.
const BLOCKED_ADDRESSES = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) BLOCKED_ADDRESSES.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) BLOCKED_ADDRESSES.addSubnet(address, prefix, 'ipv6');
const NAT64 = new net.BlockList();
NAT64.addSubnet('64:ff9b::', 96, 'ipv6');

// Names that only mean something inside a network (and names with no dot, like "postgres").
const INTERNAL_NAME = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home\.arpa)$/i;

/** True for loopback, private, link-local, shared, multicast and reserved addresses. */
export function isPrivateAddress(ip) {
  const address = String(ip || '').replace(/^\[|\]$/g, '');
  const family = net.isIP(address);
  if (!family) return true;
  if (family === 4) return BLOCKED_ADDRESSES.check(address, 'ipv4');
  if (BLOCKED_ADDRESSES.check(address, 'ipv6')) return true; // IPv4-mapped ones are checked as IPv4
  if (NAT64.check(address, 'ipv6')) {
    // 64:ff9b::a.b.c.d reaches a.b.c.d: check that.
    const [hi, lo] = ipv6Words(address).slice(6);
    return BLOCKED_ADDRESSES.check([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'), 'ipv4');
  }
  return false;
}

/** The eight 16-bit words of an IPv6 address ("::" expanded, a dotted IPv4 ending converted). */
function ipv6Words(address) {
  let a = address.toLowerCase().replace(/%.*$/, '');
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
  if (v4) a = `${a.slice(0, v4.index)}${((+v4[1] << 8) | +v4[2]).toString(16)}:${((+v4[3] << 8) | +v4[4]).toString(16)}`;
  const [head, tail] = a.includes('::') ? a.split('::') : [a, null];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const gap = tail === null ? [] : Array(8 - h.length - t.length).fill('0');
  return [...h, ...gap, ...t].map((w) => parseInt(w, 16));
}

// The tests' stand-in brand websites run on this machine; only the tests call this.
const testOrigins = new Set();
export function allowTestOrigin(url) {
  testOrigins.add(new URL(url).origin);
}

function trustedOrigin(origin) {
  if (testOrigins.has(origin)) return true;
  const { google, sources } = config;
  return [google.placesBase, sources.serpApiBase, sources.braveBase, sources.duckDuckGoUrl, ...(sources.overpassUrls || [])]
    .some((u) => { try { return new URL(u).origin === origin; } catch { return false; } });
}

function untilAborted(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

const lookups = new Map(); // host -> { at, problem }
const LOOKUP_MS = 5 * 60_000;

/**
 * Why a URL can't be fetched ('bad_url', 'blocked_address', or the DNS error, such as 'enotfound'),
 * or null when it can. `lookup` is for tests.
 */
export async function addressProblem(url, { signal, lookup = dns.promises.lookup } = {}) {
  let u;
  try { u = new URL(url); } catch { return 'bad_url'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'bad_url';
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  let problem;
  if (net.isIP(host)) problem = isPrivateAddress(host) ? 'blocked_address' : null;
  else if (!host.includes('.') || INTERNAL_NAME.test(host)) problem = 'blocked_address';
  else {
    const seen = lookups.get(host);
    if (seen && Date.now() - seen.at < LOOKUP_MS) problem = seen.problem;
    else {
      let found;
      try {
        found = await untilAborted(lookup(host, { all: true, verbatim: true }), signal);
      } catch (err) {
        if (signal?.aborted) throw err;
        // Not fetched at all when the name doesn't resolve: a second lookup by fetch could answer differently.
        return String(err?.code || 'dns_error').toLowerCase();
      }
      const list = Array.isArray(found) ? found : [found];
      problem = !list.length || list.some((a) => isPrivateAddress(a?.address ?? a)) ? 'blocked_address' : null;
      lookups.delete(host);
      lookups.set(host, { at: Date.now(), problem });
      if (lookups.size > 5000) lookups.delete(lookups.keys().next().value);
    }
  }
  if (problem === 'blocked_address' && trustedOrigin(u.origin)) return null;
  return problem;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 10;
// Headers that may follow a redirect to another website; the rest (cookies, API keys) stay behind.
const CROSS_SITE_HEADERS = new Set(['accept', 'accept-language', 'user-agent', 'content-type']);

/**
 * Fetch a URL with hard limits. Never throws: returns { ok:false, error } instead.
 * kind: 'html' accepts HTML/XHTML/text, 'json' accepts JSON, 'any' accepts anything textual.
 * A 429/503 with a short Retry-After is retried once, after the pause.
 */
export async function fetchText(url, opts = {}) {
  let host;
  try { host = new URL(url).host; } catch { return { ok: false, error: 'bad_url', url }; }
  const { signal } = opts;
  for (let attempt = 0; ; attempt += 1) {
    const wait = hostWaitMs(host);
    if (wait > 0) {
      if (wait > MAX_WAIT_MS || signal?.aborted) return { ok: false, url, status: 429, error: 'host_backoff' };
      // eslint-disable-next-line no-await-in-loop
      await sleep(wait, signal);
      if (signal?.aborted) return { ok: false, url, error: 'aborted' };
    }
    // eslint-disable-next-line no-await-in-loop
    const r = await fetchOnce(url, host, opts);
    if (attempt === 0 && (r.status === 429 || r.status === 503) && hostWaitMs(host) <= MAX_WAIT_MS && !signal?.aborted) continue;
    return r;
  }
}

async function fetchOnce(url, host, {
  timeoutMs = config.scraper.requestTimeoutMs,
  maxBytes = 1_500_000,
  kind = 'html',
  signal,
  headers = {},
  method = 'GET',
  body,
} = {}) {
  const started = Date.now();
  return requestLimiter.run(async () => {
    if (signal?.aborted) return { ok: false, error: 'aborted', url };
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
    try {
      let current = url;
      let ask = { method, body, headers: { ...BROWSER_HEADERS, ...(kind === 'json' ? { Accept: 'application/json' } : {}), ...headers } };
      let resp;
      for (let hops = 0; ; hops += 1) {
        // eslint-disable-next-line no-await-in-loop
        const problem = await addressProblem(current, { signal: combined });
        if (problem) return { ok: false, url, error: problem, ms: Date.now() - started };
        // eslint-disable-next-line no-await-in-loop
        resp = await fetch(current, { ...ask, redirect: 'manual', signal: combined });
        const location = REDIRECT_STATUSES.has(resp.status) ? resp.headers.get('location') : null;
        if (!location) break;
        resp.body?.cancel().catch(() => {});
        let next;
        try { next = new URL(location, current); } catch { return { ok: false, status: resp.status, url, error: 'bad_redirect', ms: Date.now() - started }; }
        if (hops >= MAX_REDIRECTS) return { ok: false, status: resp.status, url, error: 'too_many_redirects', ms: Date.now() - started };
        if (next.origin !== new URL(current).origin) {
          ask = { ...ask, headers: Object.fromEntries(Object.entries(ask.headers).filter(([k]) => CROSS_SITE_HEADERS.has(k.toLowerCase()))) };
        }
        // As browsers do: a 303, or a 301/302 after a POST, carries on as a GET without the body.
        if ((resp.status === 303 && ask.method !== 'HEAD') || ([301, 302].includes(resp.status) && ask.method === 'POST')) {
          ask = { method: 'GET', body: undefined, headers: Object.fromEntries(Object.entries(ask.headers).filter(([k]) => k.toLowerCase() !== 'content-type')) };
        }
        current = next.href;
      }
      noteHostResponse(host, resp.status, resp.headers.get('retry-after'));
      const contentType = resp.headers.get('content-type') || '';
      const finalUrl = current;
      const textual = /text\/|html|json|xml|javascript/i.test(contentType) || !contentType;
      if (!textual) {
        resp.body?.cancel().catch(() => {});
        return { ok: false, status: resp.status, url: finalUrl, error: 'not_text', contentType };
      }
      if (kind === 'json' && !/json/i.test(contentType)) {
        resp.body?.cancel().catch(() => {});
        return { ok: false, status: resp.status, url: finalUrl, error: 'not_json', contentType };
      }
      // Stream with a byte cap so a huge page can't stall the crawl.
      const reader = resp.body?.getReader();
      const chunks = [];
      let size = 0;
      if (reader) {
        // eslint-disable-next-line no-constant-condition
        while (true) {
          // eslint-disable-next-line no-await-in-loop
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          chunks.push(value);
          if (size >= maxBytes) { reader.cancel().catch(() => {}); break; }
        }
      }
      const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
      const text = new TextDecoder(charsetOf(contentType), { fatal: false }).decode(buf);
      return {
        ok: resp.ok, status: resp.status, url: finalUrl, contentType, text, ms: Date.now() - started,
        error: resp.ok ? null : `http_${resp.status}`,
      };
    } catch (err) {
      const reason = err?.name === 'TimeoutError' || timeout.aborted ? 'timeout'
        : (signal?.aborted ? 'aborted' : (err?.cause?.code || err?.code || 'network_error'));
      return { ok: false, url, error: String(reason).toLowerCase(), ms: Date.now() - started };
    }
  }, host);
}

export async function fetchJson(url, opts = {}) {
  const r = await fetchText(url, { ...opts, kind: 'json' });
  if (!r.ok) return { ...r, json: null };
  try {
    return { ...r, json: JSON.parse(r.text) };
  } catch {
    return { ...r, ok: false, json: null, error: 'bad_json' };
  }
}

// ---- robots.txt (optional, off by default; see Settings → Data sources) ----

const robotsCache = new Map();

function parseRobots(txt) {
  const groups = [];
  let current = null;
  for (const raw of String(txt || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const [k, ...rest] = line.split(':');
    const key = k.trim().toLowerCase();
    const val = rest.join(':').trim();
    if (key === 'user-agent') {
      if (!current || current.rules.length) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(val.toLowerCase());
    } else if ((key === 'disallow' || key === 'allow') && current) {
      current.rules.push({ allow: key === 'allow', path: val });
    }
  }
  const group = groups.find((g) => g.agents.includes('*'));
  return group ? group.rules.filter((r) => r.path) : [];
}

function ruleMatches(path, rulePath) {
  const pattern = rulePath.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$');
  return new RegExp(`^${pattern}`).test(path);
}

export async function robotsAllows(url, { signal } = {}) {
  let u;
  try { u = new URL(url); } catch { return true; }
  const key = u.origin;
  if (!robotsCache.has(key)) {
    const r = await fetchText(`${u.origin}/robots.txt`, { kind: 'any', timeoutMs: 5000, maxBytes: 200_000, signal });
    robotsCache.set(key, r.ok ? parseRobots(r.text) : []);
    if (robotsCache.size > 5000) robotsCache.delete(robotsCache.keys().next().value);
  }
  const rules = robotsCache.get(key);
  const path = u.pathname + u.search;
  let best = null;
  for (const r of rules) {
    if (ruleMatches(path, r.path) && (!best || r.path.length > best.path.length)) best = r;
  }
  return !best || best.allow;
}
