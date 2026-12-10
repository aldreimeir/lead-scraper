// Turns a business name (from an article or a map entry without a website) into its website.
import { fetchText } from '../crawl/fetcher.js';
import { extractPage } from '../crawl/extract.js';
import { hostOf, mainLabel, normalizeWebsite, isNonBrandHost, isEditorialHost } from '../filters.js';
import { placesConfigured, findPlaceWebsite } from './places.js';
import { braveConfigured, braveWeb, serpConfigured, serpWeb } from './search.js';

export const slugOf = (name) => String(name || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase()
  .replace(/&/g, 'and')
  .replace(/^the\s+/, '')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

function nameMatchesDomain(name, domain) {
  const slug = slugOf(name).replace(/\s+/g, '');
  const label = mainLabel(domain).replace(/[^a-z0-9]/g, '');
  if (slug.length < 3 || label.length < 3) return false;
  return label.includes(slug) || slug.includes(label);
}

function pageMatchesName(page, name) {
  const want = slugOf(name).split(' ').filter((w) => w.length >= 2);
  if (!want.length) return false;
  const hay = slugOf(`${page.title} ${page.siteName} ${page.jsonLd?.names?.join(' ') || ''}`);
  return want.every((w) => hay.includes(w));
}

async function verifyGuess(url, name, signal) {
  const r = await fetchText(url, { signal, timeoutMs: 6000, maxBytes: 600_000 });
  if (!r.ok || !r.text) return null;
  const host = hostOf(r.url || url);
  if (isNonBrandHost(host)) return null;
  const page = extractPage(r.text, r.url || url);
  return pageMatchesName(page, name) ? normalizeWebsite(r.url || url) : null;
}

/** Cheap guesses: brand.com.au, brand.com, brand-name.com.au, brandthelabel.com. */
export async function guessWebsite(name, { signal, fashion = false } = {}) {
  const words = slugOf(name).split(' ').filter(Boolean);
  if (!words.length || words.join('').length < 3) return null;
  const joined = words.join('');
  const guesses = [`https://${joined}.com.au/`, `https://${joined}.com/`];
  if (words.length > 1) guesses.push(`https://${words.join('-')}.com.au/`);
  if (fashion) guesses.push(`https://${joined}thelabel.com/`);
  const results = await Promise.all(guesses.map((g) => verifyGuess(g, name, signal).catch(() => null)));
  return results.find(Boolean) || null;
}

/**
 * Best website for a named business, or null. Uses Google Places, then web search,
 * then domain guesses — whichever are available.
 */
export async function resolveWebsite(name, { address, signal, fashion = false } = {}) {
  if (!name) return null;
  if (placesConfigured()) {
    const hit = await findPlaceWebsite(name, { address, signal }).catch(() => null);
    if (hit?.website) return { website: normalizeWebsite(hit.website), via: 'google_places', maps: hit.maps };
  }
  const web = braveConfigured() ? braveWeb : (serpConfigured() ? serpWeb : null);
  if (web) {
    const { results } = await web(`${name} ${address ? 'Sydney' : 'Sydney brand'} official site`, { signal });
    const hit = (results || []).find((r) => {
      const h = hostOf(r.url);
      return h && !isNonBrandHost(h) && !isEditorialHost(h) && nameMatchesDomain(name, h);
    });
    if (hit) return { website: normalizeWebsite(hit.url), via: braveConfigured() ? 'brave' : 'serpapi' };
  }
  const guessed = await guessWebsite(name, { signal, fashion });
  return guessed ? { website: guessed, via: 'guess' } : null;
}
