// Trade press job moves. Free news feeds (RSS or Atom) from marketing, media and retail titles are read every few
// hours. An appointment in a headline or its summary ("Jane Smith joins Zimmermann as marketing director") that names
// a saved lead becomes a dated "why now" sign on that lead, like a change on its own website (lead_changes, source
// 'press'), so its score and suggested first line follow.
//
// Only each item's headline and short summary are read, never the article. A name from the press is used for timing
// and, if the owner chooses, the greeting: never to find, guess or store an email address, and it isn't saved as one
// of the lead's people (those come only from the brand's own site, imports and Hunter). Feeds are fetched with the
// crawler's fetchText, which only reaches public addresses.

import { createHash } from 'node:crypto';
import * as cheerio from 'cheerio';
import { one, pool, query } from '../db.js';
import { fetchText } from '../scraper/crawl/fetcher.js';
import { getSettings, getState, setState } from '../settings.js';
import { findMoves } from './moves.js';
import { keyOf } from './snapshot.js';
import { DONE_STATUSES, recordChanges, refreshLeadSigns } from './runner.js';

export const LOCK_KEY = 72_405; // pg advisory lock: one server reads the feeds
const EVERY_MS = 6 * 3600_000; // how often the feeds are read
const TICK_MS = 10 * 60_000;
const MAX_ITEMS = 100; // items read from each feed
const MAX_AGE_DAYS = 30; // older news isn't a reason to write now
const MAX_MATCHES = 3; // a name that fits more saved leads than this can't say which one it means
const RECENT_KEEP = 40;
const FEED_BYTES = 3_000_000;
const FEED_TIMEOUT_MS = 20_000;

const tidy = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const hash = (s) => createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
const httpUrl = (u) => {
  try {
    const url = new URL(tidy(u));
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch { return null; }
};
const isoDate = (s) => {
  const t = Date.parse(tidy(s));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
// A summary is often HTML inside the feed: keep its words only.
const plainText = (s) => {
  const raw = String(s || '');
  return tidy(/[<&]/.test(raw) ? cheerio.load(`<div>${raw}</div>`).text() : raw);
};

/** The items of an RSS or Atom feed: [{ id, title, summary, link, published_at }], newest as the feed lists them. */
export function parseFeed(xml) {
  const $ = cheerio.load(String(xml || ''), { xml: true });
  const items = [];
  $('item, entry').each((_, el) => {
    if (items.length >= MAX_ITEMS) return false;
    const $el = $(el);
    const pick = (...names) => {
      for (const n of names) {
        const t = $el.children(n.replace(':', '\\:')).first().text();
        if (tidy(t)) return t;
      }
      return '';
    };
    const title = plainText(pick('title')).slice(0, 300);
    if (!title) return undefined;
    let link = '';
    $el.children('link').each((__, l) => {
      const $l = $(l);
      const rel = $l.attr('rel');
      const candidate = tidy($l.text()) || ((!rel || rel === 'alternate') ? $l.attr('href') : '');
      if (!link && candidate) link = candidate;
    });
    link = httpUrl(link);
    const summary = plainText(pick('description', 'summary')).slice(0, 600);
    items.push({
      id: tidy(pick('guid', 'id')) || link || title,
      title,
      summary,
      link,
      published_at: isoDate(pick('pubDate', 'published', 'updated', 'dc:date')),
    });
    return undefined;
  });
  return items;
}

/** Reads one feed: { ok, items } or { ok: false, error }. */
export async function readFeed(url, { signal } = {}) {
  const r = await fetchText(url, {
    signal, maxBytes: FEED_BYTES, timeoutMs: FEED_TIMEOUT_MS,
    headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5' },
  });
  if (!r.ok) return { ok: false, error: r.error || `http_${r.status}` };
  if (!/<(rss|feed|rdf:RDF)[\s>]/i.test(String(r.text || '').slice(0, 4000))) return { ok: false, error: 'not_a_feed' };
  return { ok: true, items: parseFeed(r.text) };
}

// Words that say nothing about which business it is: "Aesop Australia Pty Ltd" and "Aesop" are one business.
const NOISE = new Set(['the', 'australia', 'australian', 'aus', 'au', 'anz', 'group', 'pty', 'ltd', 'limited', 'inc', 'co', 'company', 'and']);

/** A business name as a matching key ("Camilla & Marc" → "camillamarc"), or null when it's too short to tell. */
export function companyKey(name) {
  const key = String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/['’]/g, '')
    .split(/[^a-z0-9]+/).filter((w) => w && !NOISE.has(w)).join('');
  return key.length >= 4 ? key : null;
}

/** A website's name as a matching key ("www.zimmermann.com" → "zimmermann"). */
export function domainKey(domain) {
  const stem = String(domain || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[./]/)[0];
  const key = stem.replace(/[^a-z0-9]/g, '');
  return key.length >= 4 ? key : null;
}

/** Saved leads that may still be emailed, by name and website: Map(key → [lead ids]). */
async function leadIndex() {
  const { rows } = await query(
    `SELECT l.id, l.company, l.domain FROM leads l
     WHERE NOT l.no_solicit AND l.status <> ALL($1::text[])
       AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.email IS NOT NULL AND s.email = LOWER(l.email))`,
    [DONE_STATUSES],
  );
  const index = new Map();
  const add = (key, id) => {
    if (!key) return;
    const list = index.get(key) || [];
    if (!list.includes(id)) list.push(id);
    index.set(key, list);
  };
  for (const r of rows) {
    add(companyKey(r.company), r.id);
    add(domainKey(r.domain), r.id);
  }
  return index;
}

/** The job moves in a feed's items that say which business: [{ item, move }], recent items only. */
export function movesIn(items, { now = Date.now() } = {}) {
  const out = [];
  for (const item of items) {
    if (item.published_at && Date.parse(item.published_at) < now - MAX_AGE_DAYS * 864e5) continue;
    for (const move of findMoves(`${item.title}. ${item.summary || ''}`, { max: 5 })) {
      if (move.company && move.kind) out.push({ item, move });
    }
  }
  return out;
}

/**
 * Reads every feed in the settings once: records the moves that name a saved lead and refreshes those leads' signs.
 * Each feed's result and the newest moves (matched or not) are kept for Settings.
 */
export async function readPress({ signal, settings } = {}) {
  settings ??= await getSettings({ fresh: true });
  const feeds = Array.isArray(settings.press?.feeds) ? settings.press.feeds : [];
  const recent = (await getState('press_recent', [])) || [];
  const status = {};
  const touched = new Set();
  let index = null;
  for (const url of feeds) {
    if (signal?.aborted) break;
    const checkedAt = new Date().toISOString();
    // eslint-disable-next-line no-await-in-loop
    const r = await readFeed(url, { signal });
    if (!r.ok) {
      status[url] = { checked_at: checkedAt, ok: false, error: r.error, items: 0, moves: 0, matched: 0 };
      continue;
    }
    const found = movesIn(r.items);
    let matched = 0;
    if (found.length) {
      // eslint-disable-next-line no-await-in-loop
      index ??= await leadIndex();
    }
    for (const { item, move } of found) {
      const key = companyKey(move.company);
      const ids = (key && index.get(key)) || [];
      const leads = ids.length <= MAX_MATCHES ? ids : [];
      if (leads.length) matched += 1;
      for (const leadId of leads) {
        // eslint-disable-next-line no-await-in-loop
        const added = await recordChanges(leadId, [{
          kind: move.kind === 'marketing' ? 'new_marketing_lead' : 'new_leader',
          key: `person:${keyOf(move.name)}`,
          title: `New ${move.title}: ${move.name}`,
          detail: JSON.stringify({ name: move.name, title: move.title, company: move.company, headline: item.title, feed: new URL(url).host }),
          evidence: move.evidence || item.title,
          url: item.link,
          seen_at: item.published_at,
        }], { source: 'press' });
        if (added) touched.add(leadId);
      }
      const id = hash(`${item.id}|${keyOf(move.name)}`);
      const entry = {
        id, name: move.name, title: move.title, company: move.company, headline: item.title, url: item.link,
        published_at: item.published_at, feed: new URL(url).host, lead_ids: leads,
      };
      const at = recent.findIndex((x) => x.id === id);
      if (at >= 0) recent[at] = entry; else recent.push(entry);
    }
    status[url] = { checked_at: checkedAt, ok: true, error: null, items: r.items.length, moves: found.length, matched };
  }
  for (const leadId of touched) {
    // eslint-disable-next-line no-await-in-loop
    await refreshLeadSigns(leadId);
  }
  const keep = recent
    .sort((a, b) => (Date.parse(b.published_at || 0) || 0) - (Date.parse(a.published_at || 0) || 0))
    .slice(0, RECENT_KEEP);
  await setState('press_feeds', status);
  await setState('press_recent', keep);
  return { feeds: Object.keys(status).length, read: Object.values(status).filter((s) => s.ok).length, leads: touched.size };
}

// ---------------------------------------------------------------------------------------------------------------
// The loop: a light one, every 10 minutes it checks whether the feeds are due (every 6 hours).
// ---------------------------------------------------------------------------------------------------------------

let timer = null;
let inflight = null;
let stopping = false;
let controller = new AbortController();

/** One turn: reads the feeds when they're due (or now, with `force`), on one server at a time. */
export async function pressTick({ force = false } = {}) {
  const settings = await getSettings({ fresh: true });
  if (!settings.press?.enabled || !(settings.press.feeds || []).length) return 'off';
  const last = await getState('press_last_run', null);
  if (!force && last && Date.now() - Date.parse(last) < EVERY_MS) return 'not_due';
  const client = await pool.connect().catch(() => null);
  if (!client) return 'no_db';
  let locked = false;
  try {
    locked = (await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY])).rows[0].ok;
    if (!locked) return 'locked';
    // Noted first, so a restart part-way doesn't read the feeds again straight away.
    await setState('press_last_run', new Date().toISOString());
    const r = await readPress({ signal: controller.signal, settings });
    return `read ${r.read} of ${r.feeds}`;
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    client.release();
  }
}

function tick(opts) {
  if (inflight || stopping) return inflight;
  inflight = pressTick(opts).catch((err) => console.error('[press] read failed:', err?.message || err)).finally(() => { inflight = null; });
  return inflight;
}

/** "Read now" in Settings: starts a read on this server unless one is running. Returns false when it's off. */
export async function readPressNow() {
  const settings = await getSettings({ fresh: true });
  if (!settings.press?.enabled || !(settings.press.feeds || []).length) return false;
  if (!inflight) tick({ force: true });
  return true;
}

export const pressReading = () => Boolean(inflight);

/** What Settings shows: each feed's last read and the newest moves, with the saved leads they name. */
export async function pressStatus(settings) {
  const [feeds, recent, last] = await Promise.all([getState('press_feeds', {}), getState('press_recent', []), getState('press_last_run', null)]);
  const ids = [...new Set((recent || []).flatMap((r) => r.lead_ids || []))];
  const names = ids.length ? (await query('SELECT id, company FROM leads WHERE id = ANY($1::int[])', [ids])).rows : [];
  const byId = new Map(names.map((r) => [r.id, r.company]));
  const configured = Array.isArray(settings?.press?.feeds) ? settings.press.feeds : [];
  return {
    last_run: last,
    running: pressReading(),
    next_run: settings?.press?.enabled && configured.length ? new Date((last ? Date.parse(last) : Date.now()) + EVERY_MS).toISOString() : null,
    feeds: configured.map((url) => ({ url, host: new URL(url).host, ...(feeds?.[url] || {}) })),
    recent: (recent || []).map((r) => ({ ...r, leads: (r.lead_ids || []).filter((id) => byId.has(id)).map((id) => ({ id, company: byId.get(id) })) })),
    matched_30d: (await one(`SELECT COUNT(*)::int AS n FROM lead_changes WHERE source = 'press' AND seen_at > NOW() - INTERVAL '30 days'`)).n,
  };
}

export function startPressReader({ firstTickMs = 120_000 } = {}) {
  stopping = false;
  controller = new AbortController();
  timer = setInterval(() => tick(), TICK_MS);
  setTimeout(() => tick(), firstTickMs).unref();
}

export async function stopPressReader({ waitMs = 5000 } = {}) {
  stopping = true;
  clearInterval(timer);
  controller.abort();
  if (!inflight) return;
  let t;
  await Promise.race([inflight, new Promise((resolve) => { t = setTimeout(resolve, waitMs); })]);
  clearTimeout(t);
}
