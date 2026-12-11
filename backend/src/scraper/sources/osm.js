// OpenStreetMap via the Overpass API (free, no key). Finds shops/venues with a website tag
// inside a Sydney bounding box.
import { config } from '../../config.js';
import { fetchText } from '../crawl/fetcher.js';
import { inBbox, postcodeIsSydney } from '../sydney.js';
import { LUXURY_HOUSE_NAMES } from '../taxonomy.js';

// Only places with a website: a name alone needs a slow lookup and rarely becomes a lead.
export function buildOverpassQuery(tagPairs, bbox, { limit = 3000 } = {}) {
  const b = `${bbox.south},${bbox.west},${bbox.north},${bbox.east}`;
  const parts = tagPairs.map(([k, v]) => `nwr["${k}"="${v}"]["name"][~"^(website|contact:website|url)$"~"."](${b});`).join('\n  ');
  return `[out:json][timeout:60];\n(\n  ${parts}\n);\nout center tags ${limit};`;
}

const isChainBrand = (tags) => {
  if (!tags['brand:wikidata'] && !tags.brand) return false;
  const brand = String(tags.brand || tags.name || '').toLowerCase();
  // Global luxury houses are tagged as brands too: keep those.
  return !LUXURY_HOUSE_NAMES.some((n) => brand.includes(n));
};

export function osmElementToCandidate(el, extra = {}) {
  const t = el.tags || {};
  const lat = el.lat ?? el.center?.lat;
  const lng = el.lon ?? el.center?.lon;
  const website = t.website || t['contact:website'] || t.url || t['brand:website'] || null;
  const postcode = t['addr:postcode'] || null;
  const suburb = t['addr:suburb'] || t['addr:city'] || null;
  const street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
  const address = [street, suburb, t['addr:state'] || (postcode ? 'NSW' : null), postcode].filter(Boolean).join(', ') || null;
  const category = t.shop || t.craft || t.tourism || t.amenity || t.office || null;
  return {
    name: t.name || null,
    website,
    source: 'osm',
    sourceUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    chain: isChainBrand(t),
    maps: {
      placeId: `${el.type}/${el.id}`,
      address,
      suburb,
      postcode,
      state: t['addr:state'] || null,
      lat,
      lng,
      phone: t.phone || t['contact:phone'] || null,
      rating: null,
      ratingCount: null,
      priceLevel: null,
      category: category ? String(category).replace(/_/g, ' ') : null,
      types: [category].filter(Boolean),
      inSydney: inBbox(lat, lng) && (postcode ? postcodeIsSydney(postcode) : true),
    },
    ...extra,
  };
}

/** Runs one Overpass query, failing over between public endpoints. */
export async function overpass(tagPairs, bbox, { signal, extra = {}, includeChains = false } = {}) {
  const query = buildOverpassQuery(tagPairs, bbox);
  let lastError = null;
  for (const endpoint of config.sources.overpassUrls) {
    if (signal?.aborted) break;
    // eslint-disable-next-line no-await-in-loop
    const r = await fetchText(endpoint, {
      method: 'POST',
      kind: 'json',
      signal,
      timeoutMs: 70000,
      maxBytes: 20_000_000,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ data: query }).toString(),
    });
    if (!r.ok) { lastError = `${new URL(endpoint).host}: ${r.error || r.status}`; continue; }
    let json;
    try { json = JSON.parse(r.text); } catch { lastError = 'bad response'; continue; }
    const candidates = [];
    for (const el of json.elements || []) {
      const c = osmElementToCandidate(el, extra);
      if (!c.website && !c.name) continue;
      if (c.chain && !includeChains) continue;
      candidates.push(c);
    }
    return { candidates, error: null, total: (json.elements || []).length };
  }
  return { candidates: [], error: `OpenStreetMap: ${lastError || 'unavailable'}` };
}
