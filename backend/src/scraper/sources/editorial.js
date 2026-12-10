// Mines Sydney editorial coverage (Broadsheet etc.) for the brands it writes about:
// outbound links to brand sites, plus "store name + Sydney address" pairs that are
// resolved to a website later.
import * as cheerio from 'cheerio';
import { fetchText } from '../crawl/fetcher.js';
import {
  hostOf, normalizeWebsite, isNonBrandHost, isEditorialHost, isMassMarket, unwrapUrl,
} from '../filters.js';
import { mapPool } from '../../utils/pool.js';

const MAPS_RE = /(maps\.app\.goo\.gl|goo\.gl\/maps|google\.[a-z.]+\/maps|maps\.google\.|maps\.apple\.com)/i;
const ARTICLE_HINT = /(label|brand|designer|store|stores|boutique|shop|shopping|opening|new|best|skincare|beauty|perfume|fragrance|scent|jewell?ery|concept|fashion|makers?|studio|guide|edit|gift)/i;
const LOOKS_LIKE_URL = /^(https?:\/\/|www\.)|\.(com|au|co|net|org|store|shop)(\/|$)/i;

function cleanName(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t || t.length < 2 || t.length > 60 || LOOKS_LIKE_URL.test(t)) return null;
  if (/^(here|this|website|online|shop now|click|link|read more|visit|instagram|buy)$/i.test(t)) return null;
  return t;
}

/** Outbound brand links and named addresses from one article/listicle page. */
export function extractFromArticle(html, pageUrl) {
  const $ = cheerio.load(html || '');
  $('nav, header, footer, aside, script, style, noscript, form, [class*="related" i], [class*="newsletter" i], [class*="footer" i], [class*="nav" i], [class*="menu" i]').remove();
  const pageHost = hostOf(pageUrl);
  const brands = new Map(); // domain -> candidate
  const named = [];
  let heading = null;

  $('h1, h2, h3, h4, a[href]').each((_, el) => {
    const tag = el.tagName.toLowerCase();
    if (tag !== 'a') { heading = $(el).text().replace(/\s+/g, ' ').trim().slice(0, 80) || heading; return; }
    const rawHref = $(el).attr('href') || '';
    let href;
    try { href = unwrapUrl(new URL(rawHref, pageUrl).toString()); } catch { return; }
    if (!/^https?:/i.test(href)) return;
    const host = hostOf(href);
    if (!host || host === pageHost) return;
    const anchor = $(el).text().replace(/\s+/g, ' ').trim();
    if (MAPS_RE.test(href)) {
      // "Store name" heading followed by a maps link with the street address.
      // Headings read "Yu Mei, CBD" or "Swop – Surry Hills": keep the name part.
      if (heading && /\d/.test(anchor)) named.push({ name: cleanName(heading.split(/,| [–—-] |:/)[0]), address: anchor.slice(0, 120) });
      return;
    }
    if (isEditorialHost(host) || isNonBrandHost(host) || isMassMarket(host)) return;
    const website = normalizeWebsite(href);
    if (!website) return;
    const domain = hostOf(website);
    if (!brands.has(domain)) {
      brands.set(domain, { name: cleanName(anchor) || null, website, context: heading });
    }
  });
  return { brands: [...brands.values()], named: named.filter((n) => n.name) };
}

/** Article links from an editorial section / listing page (same host, deeper paths). */
export function articleLinksFrom(html, pageUrl, limit = 12) {
  const $ = cheerio.load(html || '');
  const base = new URL(pageUrl);
  const out = new Map();
  $('a[href]').each((_, el) => {
    let u;
    try { u = new URL($(el).attr('href'), base); } catch { return; }
    if (u.host !== base.host) return;
    const path = u.pathname.replace(/\/+$/, '');
    if (path === base.pathname.replace(/\/+$/, '') || path.split('/').filter(Boolean).length < 2) return;
    if (!/\/(article|news|guide|lists?|features?|style|shopping|fashion|beauty)\//i.test(path) && path.split('/').filter(Boolean).length < 3) return;
    const key = `${u.origin}${path}`;
    const score = (ARTICLE_HINT.test(path) ? 2 : 0) + (/\/article\//.test(path) ? 1 : 0);
    if (!out.has(key) || out.get(key) < score) out.set(key, score);
  });
  return [...out.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([u]) => u);
}

/**
 * Mine section pages (crawl their articles) and/or direct listicle URLs.
 * Returns { candidates: [{name, website, ...}], named: [{name, address, sourceUrl}], errors }.
 */
export async function mineEditorial({ sections = [], articles = [], signal, extra = {}, maxArticles = 16 }) {
  const errors = [];
  const articleUrls = new Set(articles);
  for (const section of sections) {
    if (signal?.aborted) break;
    // eslint-disable-next-line no-await-in-loop
    const r = await fetchText(section, { signal, timeoutMs: 12000 });
    if (!r.ok) { errors.push(`${hostOf(section)}: ${r.error || r.status}`); continue; }
    for (const a of articleLinksFrom(r.text, r.url || section)) articleUrls.add(a);
  }
  const candidates = [];
  const named = [];
  await mapPool([...articleUrls].slice(0, maxArticles), 4, async (url) => {
    if (signal?.aborted) return;
    const r = await fetchText(url, { signal, timeoutMs: 12000 });
    if (!r.ok) { errors.push(`${hostOf(url)}: ${r.error || r.status}`); return; }
    const { brands, named: n } = extractFromArticle(r.text, r.url || url);
    for (const b of brands) candidates.push({ ...b, source: 'editorial', sourceUrl: r.url || url, ...extra });
    for (const x of n) named.push({ ...x, sourceUrl: r.url || url, ...extra });
  });
  return { candidates, named, errors };
}
