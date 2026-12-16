// Web + maps search providers: SerpAPI (Google results), Brave Search API, DuckDuckGo HTML.
// Each returns { results: [{ url, title, snippet }], error } (or candidates for maps).
import * as cheerio from 'cheerio';
import { config } from '../../config.js';
import { fetchText } from '../crawl/fetcher.js';
import { unwrapUrl } from '../filters.js';
import { inBbox } from '../sydney.js';
import { takeRequest } from './quota.js';

export const serpConfigured = () => Boolean(config.sources.serpApiKey);
export const braveConfigured = () => Boolean(config.sources.braveKey);

async function getJson(url, { signal, headers = {}, label }) {
  const r = await fetchText(url, { kind: 'json', signal, timeoutMs: 20000, headers });
  let json = null;
  try { json = JSON.parse(r.text || 'null'); } catch { /* ignore */ }
  if (!r.ok) {
    const msg = json?.error?.message || json?.error || json?.message || r.error || `HTTP ${r.status}`;
    return { json: null, error: `${label}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}` };
  }
  if (json?.error) return { json: null, error: `${label}: ${json.error}` };
  return { json, error: null };
}

// ---------------------------------------------------------------------------
// SerpAPI
// ---------------------------------------------------------------------------

function zoomFor(km) {
  if (km <= 2) return 15;
  if (km <= 4) return 14;
  if (km <= 8) return 13;
  if (km <= 15) return 12;
  return 11;
}

const PRICE_MAP = { $: 'PRICE_LEVEL_INEXPENSIVE', $$: 'PRICE_LEVEL_MODERATE', $$$: 'PRICE_LEVEL_EXPENSIVE', $$$$: 'PRICE_LEVEL_VERY_EXPENSIVE' };

export async function serpMaps(q, area, { signal, pages = 2, extra = {} } = {}) {
  const candidates = [];
  const [lat, lng] = area.center;
  const zoom = zoomFor(area.km || 20);
  for (let page = 0; page < pages; page += 1) {
    const params = new URLSearchParams({
      engine: 'google_maps', type: 'search', q, ll: `@${lat},${lng},${zoom}z`, hl: 'en', gl: 'au',
      api_key: config.sources.serpApiKey, start: String(page * 20),
    });
    // eslint-disable-next-line no-await-in-loop
    const { json, error } = await getJson(`${config.sources.serpApiBase}/search.json?${params}`, { signal, label: 'SerpAPI Maps' });
    if (error) return { candidates, error };
    const list = json?.local_results || [];
    for (const p of list) {
      const plat = p.gps_coordinates?.latitude;
      const plng = p.gps_coordinates?.longitude;
      const pc = /\bNSW\s+(\d{4})\b/.exec(p.address || '')?.[1] || null;
      candidates.push({
        name: p.title || null,
        website: p.website || null,
        source: 'serpapi_maps',
        sourceUrl: p.place_id ? `https://www.google.com/maps/place/?q=place_id:${p.place_id}` : null,
        maps: {
          placeId: p.place_id || null,
          address: p.address || null,
          suburb: null,
          postcode: pc,
          state: /\bNSW\b/.test(p.address || '') ? 'NSW' : null,
          lat: plat,
          lng: plng,
          phone: p.phone || null,
          rating: p.rating ?? null,
          ratingCount: p.reviews ?? null,
          priceLevel: PRICE_MAP[p.price] || null,
          category: p.type || null,
          types: p.types || [],
          inSydney: inBbox(plat, plng),
        },
        ...extra,
      });
    }
    if (list.length < 20) break;
  }
  return { candidates, error: null };
}

export async function serpWeb(q, { signal } = {}) {
  const params = new URLSearchParams({
    engine: 'google', q, gl: 'au', hl: 'en', num: '20', google_domain: 'google.com.au',
    location: 'Sydney, New South Wales, Australia', api_key: config.sources.serpApiKey,
  });
  const { json, error } = await getJson(`${config.sources.serpApiBase}/search.json?${params}`, { signal, label: 'SerpAPI' });
  if (error) return { results: [], error };
  return {
    results: (json?.organic_results || []).map((r) => ({ url: r.link, title: r.title || '', snippet: r.snippet || '' })),
    error: null,
  };
}

// ---------------------------------------------------------------------------
// Brave Search API
// ---------------------------------------------------------------------------

export async function braveWeb(q, { signal, offset = 0 } = {}) {
  const capped = await takeRequest('brave');
  if (capped) return { results: [], error: capped, blocked: true };
  const params = new URLSearchParams({ q, country: 'AU', search_lang: 'en', count: '20', offset: String(offset), safesearch: 'moderate' });
  const { json, error } = await getJson(`${config.sources.braveBase}/res/v1/web/search?${params}`, {
    signal,
    label: 'Brave Search',
    headers: { Accept: 'application/json', 'X-Subscription-Token': config.sources.braveKey },
  });
  if (error) return { results: [], error };
  return {
    results: (json?.web?.results || []).map((r) => ({ url: r.url, title: r.title || '', snippet: r.description || '' })),
    error: null,
  };
}

// ---------------------------------------------------------------------------
// DuckDuckGo HTML (free, best effort: it often answers bots with a challenge page)
// ---------------------------------------------------------------------------

export async function duckWeb(q, { signal } = {}) {
  const r = await fetchText(config.sources.duckDuckGoUrl, {
    method: 'POST',
    signal,
    timeoutMs: 12000,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: 'https://html.duckduckgo.com/' },
    body: new URLSearchParams({ q, kl: 'au-en' }).toString(),
  });
  if (r.status === 202 || /anomaly|challenge-form|bots use DuckDuckGo/i.test(r.text || '')) {
    return { results: [], error: 'DuckDuckGo: blocked this server (bot check) — add a Brave or SerpAPI key for reliable web search', blocked: true };
  }
  if (!r.ok) return { results: [], error: `DuckDuckGo: ${r.error || r.status}` };
  const $ = cheerio.load(r.text);
  const results = [];
  $('a.result__a').each((_, el) => {
    const href = unwrapUrl(new URL($(el).attr('href') || '', 'https://duckduckgo.com').toString());
    if (!/^https?:\/\//i.test(href) || /duckduckgo\.com/i.test(href)) return;
    const snippet = $(el).closest('.result').find('.result__snippet').text().trim();
    results.push({ url: href, title: $(el).text().trim(), snippet });
  });
  return { results, error: null };
}
