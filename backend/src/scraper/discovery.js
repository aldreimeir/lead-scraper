// Turns a scrape job into an ordered list of discovery tasks across all available sources.
import {
  VERTICALS, CONCEPT_STORE_PLACES, CONCEPT_STORE_WEB, EDITORIAL_SECTIONS, EDITORIAL_WEB_QUERIES, PARTNER_SEARCH,
} from './taxonomy.js';
import { PARTNER_TYPES } from './partners.js';
import { AREAS, areaKeys, GREATER_SYDNEY_BBOX } from './sydney.js';
import { placesConfigured, searchPlaces } from './sources/places.js';
import {
  serpConfigured, serpMaps, serpWeb, braveConfigured, braveWeb, duckWeb,
} from './sources/search.js';
import { overpass } from './sources/osm.js';
import { mineEditorial } from './sources/editorial.js';
import { starterCandidates } from './sources/starter.js';
import { ensureDirectory, directoryCandidates } from './directory.js';
import { hostOf, normalizeWebsite, isNonBrandHost, isEditorialHost, isMassMarket } from './filters.js';
import { placeAllowed } from './sector-rules.js';
import { config } from '../config.js';

export const SOURCES = {
  overture: { label: 'Sydney business directory (Overture Maps, free)', available: () => !config.sources.directoryDisabled, defaultOn: true },
  google_places: { label: 'Google Places', needsKey: 'GOOGLE_MAPS_API_KEY', available: placesConfigured, defaultOn: true },
  serpapi: { label: 'SerpAPI (Google Maps + Search)', needsKey: 'SERPAPI_KEY', available: serpConfigured, defaultOn: true },
  brave: { label: 'Brave Search', needsKey: 'BRAVE_SEARCH_API_KEY', available: braveConfigured, defaultOn: true },
  osm: { label: 'OpenStreetMap', available: () => true, defaultOn: true },
  editorial: { label: 'Sydney editorial (Broadsheet & listicles)', available: () => true, defaultOn: true },
  starter: { label: 'Curated Sydney list', available: () => true, defaultOn: true },
  duckduckgo: { label: 'DuckDuckGo (free, often blocked)', available: () => true, defaultOn: false },
};

export function sourceStatus() {
  return Object.entries(SOURCES).map(([key, s]) => ({
    key, label: s.label, available: s.available(), needsKey: s.needsKey || null, defaultOn: s.defaultOn,
  }));
}

export function selectedSources(job) {
  const wanted = job.sources?.length ? job.sources : Object.keys(SOURCES).filter((k) => SOURCES[k].defaultOn);
  const chosen = wanted.filter((k) => SOURCES[k]?.available());
  // Without any web-search key, fall back to DuckDuckGo for web results (best effort).
  if (!job.sources?.length && !braveConfigured() && !serpConfigured()) chosen.push('duckduckgo');
  return [...new Set(chosen)];
}

// Interleave lists so every vertical/area gets early coverage.
function interleave(lists) {
  const out = [];
  const max = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < max; i += 1) for (const l of lists) if (l[i]) out.push(l[i]);
  return out;
}

function unionBbox(keys) {
  if (keys.includes('all')) return GREATER_SYDNEY_BBOX;
  const boxes = keys.map((k) => AREAS[k].bbox);
  return {
    south: Math.min(...boxes.map((b) => b.south)), west: Math.min(...boxes.map((b) => b.west)),
    north: Math.max(...boxes.map((b) => b.north)), east: Math.max(...boxes.map((b) => b.east)),
  };
}

/** Classify web-search results: brand sites become candidates, editorial pages get mined. */
export function splitWebResults(results) {
  const brands = [];
  const articles = [];
  for (const r of results || []) {
    const host = hostOf(r.url);
    if (!host) continue;
    if (isEditorialHost(host)) { articles.push(r.url); continue; }
    if (isNonBrandHost(host) || isMassMarket(host)) continue;
    const website = normalizeWebsite(r.url);
    if (website) brands.push({ website, name: null, title: r.title, snippet: r.snippet });
  }
  return { brands, articles };
}

// Resolves when `signal` aborts, so a cancelled search doesn't wait for a slow download.
const whenAborted = (signal, value) => new Promise((resolve) => {
  if (signal?.aborted) resolve(value);
  else signal?.addEventListener('abort', () => resolve(value), { once: true });
});

// Map and OpenStreetMap results pass the same name rules as the directory (no bottle-shop chains,
// mainstream car dealers, budget hotels or licensed clubs), so they aren't crawled for nothing.
const keepNamed = (vertical, res) => (Array.isArray(res?.candidates)
  ? { ...res, candidates: res.candidates.filter((c) => !c.name || placeAllowed(vertical, { name: c.name })) }
  : res);

/** The directory task: builds the directory on first use, then hands over the places not tried yet. */
function directoryTask(job, ctx) {
  return {
    source: 'overture',
    label: 'Sydney business directory',
    priority: 75,
    run: async (signal) => {
      const d = await Promise.race([ensureDirectory({ log: ctx.log }), whenAborted(signal, { ready: false, error: 'cancelled' })]);
      if (signal?.aborted) return { candidates: [] };
      if (!d.ready) return { error: `Sydney business directory unavailable: ${d.error || 'not ready'}` };
      const { candidates, skipped } = await directoryCandidates(job, { exclude: ctx.exclude, limit: ctx.limit });
      ctx.onSkipped?.(skipped);
      const parts = [];
      if (skipped.duplicate) parts.push(`${skipped.duplicate} already in your leads`);
      if (skipped.seen_recently) parts.push(`${skipped.seen_recently} checked recently`);
      ctx.log?.(`Sydney business directory: ${candidates.length} places to check${parts.length ? ` (skipping ${parts.join(', ')})` : ''}`);
      return { candidates };
    },
  };
}

/**
 * Returns tasks: { source, label, priority, run(signal) -> { candidates, named, articles, error } }.
 * `ctx`: exclude(rootDomain) -> skip reason or null, log(msg), onSkipped(counts), limit (directory places).
 */
export function planDiscovery(job, ctx = {}) {
  const sources = new Set(selectedSources(job));
  const verticals = (job.verticals?.length ? job.verticals : Object.keys(VERTICALS)).filter((v) => VERTICALS[v]);
  const types = job.lead_types || [];
  const wantsConcept = !types.length || types.includes('concept_store');
  const wantsHouses = !types.length || types.includes('luxury_house');
  // A search for agencies or distributors only doesn't look for brands (partners.js).
  const partners = PARTNER_TYPES.filter((t) => types.includes(t));
  const wantsBrands = !types.length || types.some((t) => !PARTNER_TYPES.includes(t));
  const areas = areaKeys(job.areas);
  const keywords = String(job.keywords || '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  const perVertical = [];
  const minedSections = new Set();
  const webSource = sources.has('brave') ? 'brave' : (sources.has('serpapi') ? 'serpapi' : (sources.has('duckduckgo') ? 'duckduckgo' : null));
  const webTask = (q, extra) => ({
    source: webSource,
    label: `Web search: “${q}”`,
    priority: 60,
    run: async (signal) => {
      const fn = { brave: braveWeb, serpapi: serpWeb, duckduckgo: duckWeb }[webSource];
      const { results, error, blocked } = await fn(q, { signal });
      const { brands, articles } = splitWebResults(results);
      return { candidates: brands.map((b) => ({ ...b, source: webSource, sourceUrl: b.website, ...extra })), articles, error, blocked };
    },
  });

  // Agencies and distributors: a few map and web searches of their own, the same for every sector.
  for (const type of partners) {
    const tasks = [];
    const extra = { vertical: null, leadTypeHint: type };
    const area = AREAS.all;
    for (const q of PARTNER_SEARCH[type].places) {
      const query = `${q} Sydney`;
      if (sources.has('google_places')) {
        tasks.push({ source: 'google_places', label: `Google Places: “${query}”`, priority: 80, run: (signal) => searchPlaces(query, area.bbox, { signal, extra, maxPages: 2 }) });
      } else if (sources.has('serpapi')) {
        tasks.push({ source: 'serpapi', label: `Google Maps (SerpAPI): “${query}”`, priority: 80, run: (signal) => serpMaps(query, area, { signal, extra }) });
      }
    }
    if (webSource) for (const q of PARTNER_SEARCH[type].web) tasks.push(webTask(q, extra));
    perVertical.push(tasks);
  }

  for (const v of wantsBrands ? verticals : []) {
    const def = VERTICALS[v];
    const tasks = [];
    const extra = { vertical: v };
    const mapQueries = [...def.places];
    if (wantsConcept && ['fashion', 'leather', 'beauty', 'fragrance', 'luxury', 'outdoor'].includes(v)) mapQueries.push(...CONCEPT_STORE_PLACES.slice(0, 2));
    if (wantsHouses && v === 'fashion') mapQueries.push('luxury designer flagship boutique');
    for (const k of keywords) mapQueries.push(`${k} ${def.term || def.label.split(' ')[0].toLowerCase()}`);

    for (const q of mapQueries) {
      for (const a of areas) {
        const area = AREAS[a];
        const query = `${q} ${a === 'all' ? 'Sydney' : `in ${area.query}`}`;
        if (sources.has('google_places')) {
          tasks.push({ source: 'google_places', label: `Google Places: “${query}”`, priority: 80, run: async (signal) => keepNamed(v, await searchPlaces(query, area.bbox, { signal, extra })) });
        } else if (sources.has('serpapi')) {
          tasks.push({ source: 'serpapi', label: `Google Maps (SerpAPI): “${query}”`, priority: 80, run: async (signal) => keepNamed(v, await serpMaps(query, area, { signal, extra })) });
        }
      }
    }

    const webQueries = [...def.web, ...(EDITORIAL_WEB_QUERIES[v] || [])];
    if (wantsConcept && v === 'fashion') webQueries.push(...CONCEPT_STORE_WEB);
    for (const k of keywords) webQueries.push(`Sydney ${k}`);
    if (webSource) for (const q of webQueries) tasks.push(webTask(q, extra));

    if (sources.has('osm') && def.osm?.length) {
      const bbox = unionBbox(areas);
      tasks.push({ source: 'osm', label: `OpenStreetMap: ${def.label}`, priority: 50, run: async (signal) => keepNamed(v, await overpass(def.osm, bbox, { signal, extra, includeChains: wantsHouses })) });
    }

    const sections = (EDITORIAL_SECTIONS[v] || []).filter((u) => !minedSections.has(u));
    if (sources.has('editorial') && sections.length) {
      sections.forEach((u) => minedSections.add(u));
      tasks.push({ source: 'editorial', label: `Editorial: ${sections.map((u) => new URL(u).pathname).join(', ')}`, priority: 70, run: (signal) => mineEditorial({ sections, signal, extra }) });
    }
    perVertical.push(tasks);
  }

  const startTasks = [];
  if (sources.has('overture')) startTasks.push(directoryTask(job, ctx));
  if (sources.has('starter') && wantsBrands) {
    startTasks.push({ source: 'starter', label: 'Curated Sydney list', priority: 100, run: async () => ({ candidates: starterCandidates(verticals) }) });
  }
  if (job.seed_urls?.length) {
    startTasks.push({
      source: 'manual',
      label: `${job.seed_urls.length} website(s) you added`,
      priority: 110,
      run: async () => ({ candidates: job.seed_urls.map((u) => ({ website: normalizeWebsite(u), name: null, source: 'manual', sourceUrl: null })).filter((c) => c.website) }),
    });
  }
  // Editorial sections are shared across verticals: drop duplicate section tasks.
  const seenLabels = new Set();
  const ordered = [...startTasks, ...interleave(perVertical)].filter((t) => {
    if (seenLabels.has(t.label)) return false;
    seenLabels.add(t.label);
    return true;
  });
  return { tasks: ordered, sources: [...sources], verticals, areas };
}
