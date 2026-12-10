import { config } from '../../config.js';
import { Limiter } from '../../utils/pool.js';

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

/**
 * Fetch a URL with hard limits. Never throws: returns { ok:false, error } instead.
 * kind: 'html' accepts HTML/XHTML/text, 'json' accepts JSON, 'any' accepts anything textual.
 */
export async function fetchText(url, {
  timeoutMs = config.scraper.requestTimeoutMs,
  maxBytes = 1_500_000,
  kind = 'html',
  signal,
  headers = {},
  method = 'GET',
  body,
} = {}) {
  let host;
  try { host = new URL(url).host; } catch { return { ok: false, error: 'bad_url', url }; }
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
