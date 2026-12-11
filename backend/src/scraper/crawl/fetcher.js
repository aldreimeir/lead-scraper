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
      const resp = await fetch(url, {
        method,
        body,
        redirect: 'follow',
        signal: combined,
        headers: { ...BROWSER_HEADERS, ...(kind === 'json' ? { Accept: 'application/json' } : {}), ...headers },
      });
      noteHostResponse(host, resp.status, resp.headers.get('retry-after'));
      const contentType = resp.headers.get('content-type') || '';
      const finalUrl = resp.url || url;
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
