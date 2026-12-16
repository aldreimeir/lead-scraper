// Google Places API (New) — Text Search restricted to a Sydney rectangle.
// Best source for physical businesses: returns the website, phone, rating and price level.
import { config } from '../../config.js';
import { fetchText } from '../crawl/fetcher.js';
import { inBbox, postcodeIsSydney } from '../sydney.js';
import { takeRequest } from './quota.js';

const FIELD_MASK = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.addressComponents', 'places.location',
  'places.websiteUri', 'places.nationalPhoneNumber', 'places.priceLevel', 'places.rating', 'places.userRatingCount',
  'places.types', 'places.primaryTypeDisplayName', 'places.businessStatus', 'places.googleMapsUri', 'nextPageToken',
].join(',');

export const placesConfigured = () => Boolean(config.google.placesApiKey);

function component(place, type, short = false) {
  const c = (place.addressComponents || []).find((x) => (x.types || []).includes(type));
  return c ? (short ? c.shortText : c.longText) : null;
}

export function placeToCandidate(place, extra = {}) {
  const lat = place.location?.latitude;
  const lng = place.location?.longitude;
  const postcode = component(place, 'postal_code');
  const state = component(place, 'administrative_area_level_1', true);
  const suburb = component(place, 'locality') || component(place, 'sublocality') || component(place, 'neighborhood');
  return {
    name: place.displayName?.text || null,
    website: place.websiteUri || null,
    source: 'google_places',
    sourceUrl: place.googleMapsUri || null,
    maps: {
      placeId: place.id,
      address: place.formattedAddress || null,
      suburb,
      postcode,
      state,
      lat,
      lng,
      phone: place.nationalPhoneNumber || null,
      rating: place.rating ?? null,
      ratingCount: place.userRatingCount ?? null,
      priceLevel: place.priceLevel || null,
      category: place.primaryTypeDisplayName?.text || null,
      types: place.types || [],
      inSydney: inBbox(lat, lng) && (state ? state === 'NSW' : true) && (postcode ? postcodeIsSydney(postcode) : true),
    },
    ...extra,
  };
}

/** One Text Search query, up to `maxPages` pages of 20. Returns { candidates, error }. */
export async function searchPlaces(textQuery, bbox, { signal, maxPages = 3, extra = {} } = {}) {
  const candidates = [];
  let pageToken;
  for (let page = 0; page < maxPages; page += 1) {
    if (signal?.aborted) break;
    // eslint-disable-next-line no-await-in-loop
    const capped = await takeRequest('google_places');
    if (capped) return { candidates, error: capped, blocked: true };
    const body = {
      textQuery,
      pageSize: 20,
      regionCode: 'AU',
      languageCode: 'en',
      locationRestriction: {
        rectangle: {
          low: { latitude: bbox.south, longitude: bbox.west },
          high: { latitude: bbox.north, longitude: bbox.east },
        },
      },
      ...(pageToken ? { pageToken } : {}),
    };
    // eslint-disable-next-line no-await-in-loop
    const r = await fetchText(`${config.google.placesBase}/v1/places:searchText`, {
      method: 'POST',
      kind: 'json',
      signal,
      timeoutMs: 15000,
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': config.google.placesApiKey,
        'X-Goog-FieldMask': FIELD_MASK,
      },
      body: JSON.stringify(body),
    });
    let json = null;
    try { json = JSON.parse(r.text || 'null'); } catch { /* handled below */ }
    if (!r.ok) {
      const msg = json?.error?.message || r.error || 'request failed';
      return { candidates, error: `Google Places: ${msg}` };
    }
    for (const place of json?.places || []) {
      if (place.businessStatus && place.businessStatus !== 'OPERATIONAL') continue;
      candidates.push(placeToCandidate(place, extra));
    }
    pageToken = json?.nextPageToken;
    if (!pageToken) break;
  }
  return { candidates, error: null };
}

/** Look up one business by name (+ optional address) to find its website. */
export async function findPlaceWebsite(name, { address, signal } = {}) {
  const bbox = { south: -34.12, west: 150.6, north: -33.55, east: 151.35 };
  const { candidates } = await searchPlaces(`${name} ${address || 'Sydney'}`, bbox, { signal, maxPages: 1 });
  const want = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const hit = candidates.find((c) => {
    const got = String(c.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    return c.website && want.length >= 3 && got.length >= 3 && (got.includes(want) || want.includes(got));
  });
  return hit || null;
}
