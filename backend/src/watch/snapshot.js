// What the monthly change check keeps from a brand's own site, and what counts as a change since the last visit.
// Pure functions, no database or network, so they're easy to test.
//
// A snapshot holds a fingerprint of each page read and the facts taken from it: the team, job ads on the careers
// page, the addresses on the stockists page, the collections the homepage names, the website platform, appointments
// on the brand's own news page and the "why now" signs (refresh.js). Only like is compared with like: a kind of page
// that couldn't be read either time is never read as a change, and a page that changed wholesale (a redesign, a
// new team page) records nothing rather than a list of "new" things that were always there.

import { createHash } from 'node:crypto';
import { parseAuAddresses } from '../scraper/sydney.js';
import { findMoves, roleKind } from './moves.js';

export const SNAPSHOT_VERSION = 1;

// The changes a visit can find, with what each says on the lead. Their points are in scraper/timing.js.
export const CHANGE_KINDS = {
  new_marketing_lead: 'New marketing or brand lead',
  new_leader: 'New head of the business',
  hiring_content: 'Hiring for marketing or content',
  new_collection: 'New collection',
  new_stockist: 'New store or stockist',
  new_website: 'New website',
};
// "Why now" signs (refresh.js) that are news about the business: one that's newly on the site is dated as a change.
export const BUSINESS_SIGNS = ['holding_page', 'new_owner', 'new_name', 'anniversary', 'new_location'];

const MAX_PEOPLE = 25;
const MAX_LIST = 20;
// More new names (or addresses) than this at once is a page that was rebuilt, not news.
const wholesale = (added, total) => added > Math.max(3, Math.ceil(total / 2));

const tidy = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
export const keyOf = (s) => tidy(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9&]+/g, ' ').trim();
const hash = (s) => createHash('sha1').update(tidy(s)).digest('hex').slice(0, 12);
const uniqBy = (list, key) => list.filter((x, i, all) => all.findIndex((y) => key(y) === key(x)) === i);

// ---- Job ads on the careers page: only the roles that commission or make content.

const AREA = String.raw`(?:digital\s+marketing|social\s+media|marketing|brand|content|social|influencer|creative|communications|comms|pr|public\s+relations|digital|e-?commerce|partnerships|campaign|community)`;
const LEVEL = String.raw`(?:manager|coordinator|producer|specialist|executive|assistant|lead|director|strategist|officer|associate|creator|editor)`;
const JOB_RE = new RegExp(String.raw`\b((?:senior\s+|junior\s+|lead\s+|associate\s+|assistant\s+)?${AREA}(?:\s*(?:&|and|/|,)\s*${AREA})?\s+${LEVEL}|head\s+of\s+${AREA}|photographer|videographer|copywriter|content\s+creator|art\s+director)\b`, 'gi');
const NOT_HIRING_RE = /\b(no (current )?(open |available )?(positions|vacancies|roles|openings|jobs)|not (currently )?hiring|no vacancies|there are currently no)\b/i;
const titleCase = (s) => tidy(s).toLowerCase().replace(/(^|[\s/&-])([a-z])/g, (m, a, b) => a + b.toUpperCase())
  .replace(/\bPr\b/g, 'PR').replace(/\bAnd\b/g, 'and').replace(/\bOf\b/g, 'of');

/** The content and marketing roles a careers page advertises, or [] when it says it isn't hiring. */
export function careerRoles(text) {
  const s = tidy(text);
  if (!s || NOT_HIRING_RE.test(s)) return [];
  const found = [];
  JOB_RE.lastIndex = 0;
  let m;
  while ((m = JOB_RE.exec(s)) && found.length < 8) {
    const role = titleCase(m[1]);
    if (!found.some((r) => r.toLowerCase() === role.toLowerCase())) found.push(role);
  }
  return found;
}

// ---- Collections the homepage names: only names that read as a launch, not the shop's standing sections.

const COLLECTION_PATH_RE = /\/(?:collections?|shop|range|ranges|category|edits?)\/([^/?#]+)\/?$/i;
const LAUNCH_RE = /\b(spring|summer|autumn|fall|winter|resort|pre[- ]?fall|cruise|holiday|festive|capsule|collection|collab(oration)?|limited[- ]edition|ss ?\d{2}|aw ?\d{2}|fw ?\d{2}|20\d\d)\b|\s[x×]\s/i;
const STANDING_RE = /\b(sale|clearance|outlet|gift ?cards?|vouchers?|last chance|archive|all products|shop all|view all|best ?sellers?|new arrivals?)\b/i;

/** The launch-like collections a page links to: [{ name, url }], from the link's words or its address. */
export function launchCollections(links = [], host = '') {
  const out = [];
  for (const l of links) {
    let u;
    try { u = new URL(l.href); } catch { continue; }
    if (host && u.host.toLowerCase().replace(/^www\./, '') !== host.replace(/^www\./, '')) continue;
    const m = COLLECTION_PATH_RE.exec(u.pathname);
    if (!m) continue;
    const slugName = decodeURIComponent(m[1]).replace(/[-_]+/g, ' ');
    const text = tidy(l.text || l.title);
    const name = text.length >= 3 && text.length <= 60 && LAUNCH_RE.test(text) ? text : slugName;
    if (!LAUNCH_RE.test(name) || STANDING_RE.test(name)) continue;
    out.push({ name: titleCase(name), url: `${u.origin}${u.pathname}` });
  }
  return uniqBy(out, (c) => keyOf(c.name)).slice(0, MAX_LIST);
}

// ---- Addresses on the stockists page.

/** The places a stockists page lists: [{ key, label }] ("Paddington NSW 2021"). */
export function stockistPlaces(text) {
  return uniqBy(parseAuAddresses(text).filter((a) => a.postcode && a.suburb).map((a) => ({
    key: `${keyOf(a.suburb)} ${a.postcode}`,
    label: `${titleCase(a.suburb)} ${a.state || ''} ${a.postcode}`.replace(/\s+/g, ' ').trim(),
  })), (p) => p.key);
}

// ---- The snapshot.

/**
 * A snapshot of what a change-check crawl (crawlChanges) read: the kinds of page read, missing or failed, each
 * page's fingerprint, and the facts compared next time. `company` is the lead's name, so an appointment its news
 * page announces at another business isn't taken for its own.
 */
export function snapshotFrom(crawl, { now = new Date(), company = '' } = {}) {
  const pages = crawl?.pages || [];
  const of = (intent) => pages.filter((p) => p.intent === intent);
  const read = {};
  for (const p of pages) read[p.intent] = 'ok';
  for (const i of crawl?.missing || []) if (!read[i]) read[i] = 'none';
  for (const i of crawl?.failed || []) if (!read[i]) read[i] = 'failed';
  const home = of('home')[0]?.page;
  const careersText = of('careers').map((p) => p.page.text).join(' \n ');
  const stockistsText = of('stockists').map((p) => p.page.text).join(' \n ');
  const newsText = of('news').map((p) => p.page.text).join(' \n ');
  const team = (crawl?.people || []).filter((p) => p && p.name).slice(0, MAX_PEOPLE)
    .map((p) => ({ name: tidy(p.name), title: tidy(p.title) || null }));
  const news = findMoves(newsText, { max: MAX_LIST }).filter((m) => !m.company || keyOf(m.company) === keyOf(company));
  return {
    v: SNAPSHOT_VERSION,
    at: now.toISOString(),
    host: crawl?.domain || null,
    platform: crawl?.platform || null,
    read,
    pages: Object.fromEntries(pages.map((p) => [`${p.intent}:${p.url}`, hash(p.page.text)])),
    people: team,
    jobs: read.careers === 'ok' ? careerRoles(careersText) : [],
    places: read.stockists === 'ok' ? stockistPlaces(stockistsText).slice(0, MAX_LIST) : [],
    collections: home ? launchCollections(home.links, crawl?.domain).slice(0, MAX_LIST) : [],
    moves: news.map((m) => ({ name: m.name, title: m.title, evidence: m.evidence })),
    signs: (crawl?.whyNow || []).map((s) => s.key),
    urls: Object.fromEntries(['team', 'about', 'careers', 'stockists', 'news'].map((i) => [i, of(i)[0]?.url || null]).filter(([, u]) => u)),
  };
}

/** How many of the pages read both times changed since the last snapshot. */
export function pagesChanged(prev, next) {
  if (!prev?.pages || !next?.pages) return 0;
  return Object.keys(next.pages).filter((k) => k in prev.pages && prev.pages[k] !== next.pages[k]).length;
}

const sameRead = (prev, next, intents) => intents.every((i) => (prev.read?.[i] || 'none') === (next.read?.[i] || 'none'))
  && intents.every((i) => next.read?.[i] !== 'failed');

/**
 * What changed between two snapshots of the same site: [{ kind, key, title, detail, evidence, url }]. `key` keeps
 * the same change from being recorded twice. Empty for a first visit (no `prev`) or a snapshot of another version.
 */
export function diffSnapshots(prev, next, { whyNow = [] } = {}) {
  if (!prev || !next || prev.v !== SNAPSHOT_VERSION || next.v !== SNAPSHOT_VERSION) return [];
  const out = [];
  const add = (c) => out.push({ detail: null, evidence: null, url: null, ...c });

  // A new marketing lead or head of the business on the team, about or home page, read the same way both times.
  if (sameRead(prev, next, ['team', 'about'])) {
    const had = new Set((prev.people || []).map((p) => keyOf(p.name)));
    const added = (next.people || []).filter((p) => !had.has(keyOf(p.name)));
    if (added.length && !wholesale(added.length, (next.people || []).length)) {
      for (const p of added) {
        const kind = roleKind(p.title);
        if (!kind) continue;
        add({
          kind: kind === 'marketing' ? 'new_marketing_lead' : 'new_leader',
          key: `person:${keyOf(p.name)}`,
          title: `New ${p.title} on their team: ${p.name}`,
          detail: JSON.stringify({ name: p.name, title: p.title }),
          url: next.urls?.team || next.urls?.about || null,
        });
      }
    }
  }

  // An appointment announced on their own news page since last time.
  if (prev.read?.news === 'ok' && next.read?.news === 'ok') {
    const had = new Set([...(prev.moves || []), ...(prev.people || [])].map((m) => keyOf(m.name)));
    for (const m of next.moves || []) {
      if (had.has(keyOf(m.name))) continue;
      const kind = roleKind(m.title);
      if (!kind || out.some((c) => c.key === `person:${keyOf(m.name)}`)) continue;
      add({
        kind: kind === 'marketing' ? 'new_marketing_lead' : 'new_leader',
        key: `person:${keyOf(m.name)}`,
        title: `New ${m.title}: ${m.name}`,
        detail: JSON.stringify({ name: m.name, title: m.title }),
        evidence: m.evidence,
        url: next.urls?.news || null,
      });
    }
  }

  // Job ads for marketing and content roles on their own careers page. A careers page that's new counts (small
  // brands often add one only when they're hiring); one that couldn't be read last time doesn't.
  if (next.read?.careers === 'ok' && prev.read?.careers !== 'failed') {
    const had = new Set((prev.jobs || []).map(keyOf));
    for (const role of next.jobs || []) {
      if (had.has(keyOf(role))) continue;
      add({ kind: 'hiring_content', key: `job:${keyOf(role)}`, title: `Hiring a ${role}`, url: next.urls?.careers || null });
    }
  }

  // A new address on the stockists page, when it listed addresses before too.
  if (prev.read?.stockists === 'ok' && next.read?.stockists === 'ok' && (prev.places || []).length) {
    const had = new Set(prev.places.map((p) => p.key));
    const added = (next.places || []).filter((p) => !had.has(p.key));
    if (added.length && !wholesale(added.length, next.places.length)) {
      for (const p of added.slice(0, 3)) {
        add({ kind: 'new_stockist', key: `place:${p.key}`, title: `New store or stockist listed: ${p.label}`, url: next.urls?.stockists || null });
      }
    }
  }

  // A new collection on the homepage.
  if ((prev.collections || []).length || (next.collections || []).length <= 2) {
    const had = new Set((prev.collections || []).map((c) => keyOf(c.name)));
    const added = (next.collections || []).filter((c) => !had.has(keyOf(c.name)));
    if (!wholesale(added.length, (next.collections || []).length)) {
      for (const c of added.slice(0, 2)) add({ kind: 'new_collection', key: `collection:${keyOf(c.name)}`, title: `New collection on their site: ${c.name}`, url: c.url });
    }
  }

  // A new website: built on another platform.
  if (prev.platform && next.platform && prev.platform !== next.platform) {
    add({ kind: 'new_website', key: `platform:${next.platform}`, title: 'New website', detail: JSON.stringify({ from: prev.platform, to: next.platform }) });
  }

  // News about the business that's newly on the site (a new location, new owners, a new name, an anniversary).
  const hadSigns = new Set(prev.signs || []);
  for (const s of whyNow) {
    if (!BUSINESS_SIGNS.includes(s.key) || hadSigns.has(s.key)) continue;
    add({ kind: s.key, key: `sign:${s.key}:${keyOf(s.label)}`, title: s.label, evidence: s.evidence || null });
  }
  return out;
}
