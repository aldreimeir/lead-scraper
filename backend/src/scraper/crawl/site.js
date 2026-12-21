import { config } from '../../config.js';
import { fetchText, fetchJson, robotsAllows } from './fetcher.js';
import { extractPage } from './extract.js';
import { hostOf, normalizeWebsite, isNonBrandHost, looksParked, detectNoSolicit } from '../filters.js';
import { rankEmails, isGoodPrimary, aliasDomainsOf, median, classifyEmail } from '../score.js';
import { mergePeople, linkPeople, personForEmail } from './people.js';
import { parseAuAddresses, sydneyStatement, otherCityStatement, isSydneyLandline } from '../sydney.js';
import { cleanCompanyName } from '../../utils/text.js';
import { copyrightYear, oldBuilder, refreshSigns } from '../refresh.js';
import { partnerKind, namedBrands, distributorLines } from '../partners.js';

// Which internal pages are worth fetching, matched against a whole path segment or the
// whole link text (so "/pages/ovaries-talk-about-them" is not mistaken for an About page).
const INTENTS = [
  {
    intent: 'contact', weight: 100,
    seg: /^(contact|contact-?us|contactus|contact-?information|get-?in-?touch|enquir(e|y|ies)|inquir(e|y|ies)|say-?hello|reach-?us|talk-?to-?us|customer-?(care|service)s?|client-?services?)$/,
    text: /^(contact|contact us|get in touch|enquiries|enquire|inquiries|say hello|reach us|talk to us|customer care|client services)$/,
  },
  {
    intent: 'press', weight: 60,
    seg: /^(press|media|newsroom|press-?room|media-?(centre|center|room|office|enquiries|kit)|press-?(enquiries|kit)|pr)$/,
    text: /^(press|media|newsroom|press room|media centre|media center|media room|media office|press enquiries|media enquiries|press kit)$/,
  },
  {
    intent: 'about', weight: 55,
    seg: /^(about|about-?us|about-[a-z0-9]{2,24}|our-?story|the-?story|story|who-?we-?are|our-?studio|the-?studio|studio|philosophy|the-?brand|ethos|our-?world|the-?house|maison|heritage)$/,
    text: /^(about|about us|our story|the story|who we are|studio|the studio|our studio|philosophy|the brand|ethos|our world|the house|heritage)$/,
  },
  {
    // Who runs the brand: founders, the team, leadership. Read for names (and personal inboxes).
    intent: 'team', weight: 50,
    seg: /^(team|our-?team|the-?team|meet-?the-?team|meet-?us|people|our-?people|founders?|our-?founders?|the-?founders?|meet-?the-?founders?|leadership|our-?leadership|staff|our-?staff|studio-?team)$/,
    text: /^(team|our team|the team|meet the team|meet us|people|our people|founders?|our founders?|the founders?|meet the founders?|leadership|our leadership|staff|our staff)$/,
  },
  {
    intent: 'stockists', weight: 50,
    seg: /^(stockists?|store-?locator|stores|our-?stores|boutiques?|find-?(us|a-?store|a-?boutique)|visit-?us|visit|showrooms?|locations?|flagship|where-?to-?(find|buy)(-?us)?|locate-?boutique)$/,
    text: /^(stockists?|store locator|stores|our stores|boutiques?|find us|find a store|find a boutique|visit us|showroom|locations?|where to buy|where to find us)$/,
  },
  {
    intent: 'partners', weight: 45,
    seg: /^(wholesale|trade|(corporate-?)?partners?(hips?)?|collab(oration)?s?|b2b|corporate(-?gifting)?|sponsorships?|work-?with-?us|venue-?hire|hire)$/,
    text: /^(wholesale|trade|partners?|partnerships?|collaborations?|corporate|corporate gifting|sponsorship|work with us|venue hire)$/,
  },
  {
    intent: 'faq', weight: 25,
    seg: /^(faqs?|help|support|help-?centre|help-?center)$/,
    text: /^(faqs?|help|support|help centre|help center|frequently asked questions)$/,
  },
  {
    // An agency's clients or roster, a distributor's brands: read in a search only for agencies and distributors.
    intent: 'clients', weight: 35,
    seg: /^(clients?|our-?clients|client-?list|selected-?clients|brands|our-?brands|the-?brands|brand-?portfolio|portfolio|our-?portfolio|work|our-?work|selected-?work|case-?studies|talent|our-?talent|roster|our-?roster|creators|our-?creators)$/,
    text: /^(clients?|our clients|client list|selected clients|brands|our brands|the brands|brand portfolio|portfolio|our portfolio|work|our work|selected work|case studies|talent|our talent|roster|our roster|creators|our creators)$/,
  },
  {
    intent: 'policy', weight: 12,
    seg: /^(privacy|privacy-?policy|terms|terms-?(and|&)-?conditions|terms-?conditions|terms-?of-?(service|use)|legal|imprint)$/,
    text: /^(privacy|privacy policy|terms|terms and conditions|terms & conditions|terms of service|legal)$/,
  },
];
// Pages only the monthly change check reads (crawlChanges): job ads and the brand's own news. Searches never read
// them. "Work with us" stays a partners page: it's as often about collaborations as jobs.
const WATCH_INTENTS = [
  ...INTENTS,
  {
    intent: 'careers', weight: 40,
    seg: /^(careers?|jobs|join-?us|join-?the-?team|join-?our-?team|vacanc(y|ies)|employment|work-?for-?us|we-?re-?hiring|hiring|open-?positions|positions|current-?(vacancies|openings|opportunities))$/,
    text: /^(careers?|jobs|join us|join the team|join our team|vacancies|employment|work for us|we['’]re hiring|hiring|open positions|current vacancies)$/,
  },
  {
    intent: 'news', weight: 30,
    seg: /^(news|journal|the-?journal|blogs?|stories|editorial|updates|announcements|whats-?new|latest|diary)$/,
    text: /^(news|journal|the journal|blog|stories|editorial|updates|latest|what['’]s new|diary)$/,
  },
];

// Test and local sites: never probed for https (nothing to learn, and nothing to slow tests down).
const LOCAL_HOST_RE = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)$|\.(test|invalid|localhost)$/i;
const STORE_PAGE_RE = /stockist|stores|boutique|locator|location|visit|find-?us|find-?a|where-?to|showroom|flagship/i;
const SKIP_PATH = /\/(products?|collections?|cart|checkout|account|login|register|search|wishlist|tags?|category|categories|blogs?|journal|news|recipes?|events?)\/.+|\.(pdf|jpe?g|png|gif|webp|zip|mp4|mov|docx?)$/i;
// The change check reads a news or journal page itself ("/blogs/news", "/journal"), never one post.
const WATCH_SKIP = /\/(products?|collections?|cart|checkout|account|login|register|search|wishlist|tags?|category|categories|recipes?|events?)\/.+|\/blogs?\/[^/]+\/.+|\/(journal|news|stories|editorial)\/.+|\.(pdf|jpe?g|png|gif|webp|zip|mp4|mov|docx?)$/i;

// Locale prefixes that geo-redirects add ("/us", "/en-us", "/en-gb"...). We prefer the Australian site.
const LOCALE_RE = /^\/((?:en|fr|de|it|es|ja|zh|ko)[-_](?:us|gb|uk|eu|ca|nz|au|sg|hk|ae|int|row)|us|uk|gb|eu|ca|nz|au|int|intl|row|global|ww|en)(?=\/|$)/i;
const AU_LOCALE = { us: 'au', uk: 'au', gb: 'au', eu: 'au', ca: 'au', nz: 'au', int: 'au', intl: 'au', row: 'au', global: 'au', ww: 'au', en: 'en-au' };

function auLocaleFor(prefix) {
  const p = prefix.toLowerCase();
  if (/^[a-z]{2}[-_][a-z]{2,4}$/.test(p)) return `en${p[2]}au`;
  return AU_LOCALE[p] || null;
}

function normPath(u) {
  return u.pathname.replace(/\/+$/, '').toLowerCase() || '/';
}

function scoreLink(link, siteHost, localePrefix, { intents = INTENTS, skip = SKIP_PATH } = {}) {
  let u;
  try { u = new URL(link.href); } catch { return null; }
  if (u.host.toLowerCase().replace(/^www\./, '') !== siteHost) return null;
  let path = normPath(u);
  if (path === '/' || skip.test(path)) return null;
  if (localePrefix && path.startsWith(`/${localePrefix.toLowerCase()}`)) path = path.slice(localePrefix.length + 1) || '/';
  const segs = path.split('/').filter(Boolean).map((s) => s.replace(/\.(html?|php|aspx?)$/, ''));
  const text = String(link.text || link.title || '').toLowerCase().replace(/\s+/g, ' ').trim();
  for (const it of intents) {
    const segIdx = segs.findIndex((s) => it.seg.test(s));
    const segHit = segIdx >= 0 && segIdx >= segs.length - 2; // matched segment must be at (or next to) the end
    if (segHit || it.text.test(text)) {
      const depthPenalty = Math.max(0, segs.length - 2) * 8;
      return { url: `${u.origin}${u.pathname}`, intent: it.intent, weight: it.weight - depthPenalty + (segHit && it.text.test(text) ? 5 : 0) };
    }
  }
  return null;
}

function pickPages(links, siteHost, localePrefix, opts) {
  const best = new Map();
  for (const l of links) {
    const s = scoreLink(l, siteHost, localePrefix, opts);
    if (!s) continue;
    const key = s.url.replace(/\/+$/, '');
    const prev = best.get(key);
    if (!prev || prev.weight < s.weight) best.set(key, s);
  }
  const sorted = [...best.values()].sort((a, b) => b.weight - a.weight);
  const perIntent = {};
  return sorted.filter((p) => {
    perIntent[p.intent] = (perIntent[p.intent] || 0) + 1;
    return perIntent[p.intent] <= 2;
  });
}

const NON_PRODUCT_RE = /gift ?card|e-?gift|voucher|sample|discovery|tester|\bmini\b|travel size|refill|deposit|shipping|insurance|swatch|donation|packaging|gift ?wrap|bag charge|repair|alteration|appointment|booking/i;

function shopifyInsights(meta, productsJson, brandName) {
  const out = {};
  if (meta && typeof meta === 'object') {
    out.meta = {
      name: meta.name, city: meta.city, province: meta.province, country: meta.country,
      currency: meta.currency, description: meta.description,
    };
    if (Number.isFinite(meta.published_products_count)) out.productsCount = meta.published_products_count;
  }
  const products = Array.isArray(productsJson?.products) ? productsJson.products : [];
  if (products.length) {
    const prices = [];
    const vendors = new Map();
    for (const p of products) {
      const v = String(p.vendor || '').trim().toLowerCase();
      if (v) vendors.set(v, (vendors.get(v) || 0) + 1);
      if (NON_PRODUCT_RE.test(`${p.title} ${p.product_type}`)) continue;
      // The full-size price: the most expensive variant (perfume 100ml vs 10ml; apparel sizes cost the same).
      const vp = (p.variants || []).map((x) => Number.parseFloat(x.price)).filter((n) => n > 0);
      if (vp.length) prices.push(Math.max(...vp));
    }
    out.priceMedian = prices.length >= 3 ? median(prices) : null;
    out.productsCount = out.productsCount || products.length;
    const ownKey = String(brandName || meta?.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const others = [...vendors.entries()].filter(([v]) => {
      const k = v.replace(/[^a-z0-9]/g, '');
      return k && ownKey && !k.includes(ownKey) && !ownKey.includes(k);
    });
    const otherShare = others.reduce((s, [, n]) => s + n, 0) / products.length;
    out.vendorCount = vendors.size;
    out.externalVendors = others.length;
    out.multiBrand = others.length >= 5 && otherShare >= 0.4;
    out.topVendors = others.sort((a, b) => b[1] - a[1]).slice(0, 8).map(([v]) => v);
  }
  return out;
}

/**
 * "Why now": signs the site, or the business behind it, is due for new branding (refresh.js). A site that stays on
 * http is checked once over https before it counts as not secure.
 */
async function siteWhyNow(homePage, textAll, finalUrl, sig) {
  let secure = finalUrl.startsWith('https:') ? true : null;
  if (secure === null && !LOCAL_HOST_RE.test(new URL(finalUrl).hostname) && !sig.aborted) {
    const probe = await fetchText(`https://${new URL(finalUrl).host}/`, { signal: sig, timeoutMs: 6000, maxBytes: 200_000 });
    secure = Boolean(probe.ok && String(probe.url || '').startsWith('https:'));
  }
  return refreshSigns({
    secure,
    viewport: homePage.viewport,
    builder: oldBuilder(homePage),
    copyrightYear: copyrightYear(`${homePage.footerText} ${homePage.text.slice(-3000)}`),
    homeText: homePage.text,
    allText: textAll,
  });
}

/** Each page's people, with the page they're named on and the LinkedIn link the page gives for them. */
function pagePeople(pages) {
  return pages.map((p) => linkPeople(p.people || [], p.personLinks || []).map((x) => ({
    ...x,
    source_url: p.url,
    ...(x.linkedin ? { linkedin_source_url: p.url } : {}),
  })));
}

/**
 * The people at a brand, read from its own website only (src/enrich/): the homepage, then its team, about,
 * contact and press pages. Returns { ok, domain, people, emails, noSolicit, pageUrls } or { ok: false, reason }.
 * People carry the page that named them and any LinkedIn link it gave; addresses carry the page they're on.
 */
export async function crawlPeople(websiteUrl, { signal, budgetMs = 25000, maxPages = 6, respectRobots = false } = {}) {
  const start = normalizeWebsite(websiteUrl);
  if (!start) return { ok: false, reason: 'no_website' };
  if (isNonBrandHost(hostOf(start))) return { ok: false, reason: 'not_a_brand_site' };
  const budget = AbortSignal.timeout(budgetMs);
  const sig = signal ? AbortSignal.any([budget, signal]) : budget;
  const allow = async (u) => (!respectRobots || robotsAllows(u, { signal: sig }));
  if (!(await allow(start))) return { ok: false, reason: 'robots_disallowed' };
  const home = await fetchText(start, { signal: sig });
  if (!home.ok || !home.text) return { ok: false, reason: home.error || 'unreachable', status: home.status };
  const finalUrl = home.url || start;
  const domain = hostOf(finalUrl);
  if (isNonBrandHost(domain)) return { ok: false, reason: 'redirects_to_platform', domain };
  const homePage = extractPage(home.text, finalUrl);
  const pages = [homePage];
  const localePrefix = LOCALE_RE.exec(new URL(finalUrl).pathname)?.[1] || null;
  const ranked = pickPages(homePage.links, domain, localePrefix);
  const wanted = [
    ...ranked.filter((p) => p.intent === 'team').slice(0, 2),
    ...['about', 'contact', 'press'].map((i) => ranked.find((p) => p.intent === i)).filter(Boolean),
  ].map((p) => p.url).filter((u, i, all) => all.indexOf(u) === i).slice(0, Math.max(0, maxPages - 1));
  await Promise.all(wanted.map(async (url) => {
    if (sig.aborted || !(await allow(url))) return;
    const r = await fetchText(url, { signal: sig });
    if (!r.ok || !r.text) return;
    const landed = new URL(r.url || url);
    if (landed.host.replace(/^www\./, '') !== new URL(url).host.replace(/^www\./, '')) return; // left the brand's site
    pages.push(extractPage(r.text, landed.toString()));
  }));
  const emails = pages.flatMap((p) => p.emails.map((e) => ({ email: e.email, source_url: p.url })))
    .filter((e, i, all) => all.findIndex((x) => x.email === e.email) === i);
  const own = (e) => { const k = classifyEmail(e, domain); return k.role !== 'blocked' && (k.sameDomain || k.freemail); };
  const people = mergePeople(pagePeople(pages), emails, { max: 12 }).map((p) => {
    const mine = emails.find((e) => own(e.email) && personForEmail(e.email, [p]));
    return mine ? { ...p, email: mine.email, email_source_url: mine.source_url } : p;
  });
  let noSolicit = null;
  for (const p of pages) {
    const evidence = detectNoSolicit(p.text);
    if (evidence) { noSolicit = { evidence, url: p.url }; break; }
  }
  return { ok: true, domain, people, emails, noSolicit, pageUrls: pages.map((p) => p.url) };
}

// What the change check reads, and how many of each: the team (two pages), about, stockists, careers and news.
const WATCH_PAGES = [['team', 2], ['about', 1], ['stockists', 1], ['careers', 1], ['news', 1]];

/**
 * The pages the monthly change check compares (src/watch/): the homepage, then the team, about, stockists, careers
 * and news pages it links to, on the brand's own site only. Returns { ok, domain, url, platform, pages, missing,
 * failed, people, whyNow, noSolicit, emails } or { ok: false, reason }. `pages` are [{ intent, url, page }]
 * (page as extractPage gives it); `missing` are the kinds of page the site doesn't link to, `failed` the ones it
 * links to that couldn't be read this time, so they're never mistaken for a change.
 */
export async function crawlChanges(websiteUrl, { signal, budgetMs = 30000, respectRobots = false } = {}) {
  const start = normalizeWebsite(websiteUrl);
  if (!start) return { ok: false, reason: 'no_website' };
  if (isNonBrandHost(hostOf(start))) return { ok: false, reason: 'not_a_brand_site' };
  const budget = AbortSignal.timeout(budgetMs);
  const sig = signal ? AbortSignal.any([budget, signal]) : budget;
  const allow = async (u) => (!respectRobots || robotsAllows(u, { signal: sig }));
  if (!(await allow(start))) return { ok: false, reason: 'robots_disallowed' };
  const home = await fetchText(start, { signal: sig });
  if (!home.ok || !home.text) return { ok: false, reason: home.error || 'unreachable', status: home.status };
  const finalUrl = home.url || start;
  const domain = hostOf(finalUrl);
  if (isNonBrandHost(domain)) return { ok: false, reason: 'redirects_to_platform', domain };
  if (/\/password\/?$/i.test(new URL(finalUrl).pathname)) return { ok: false, reason: 'store_password_protected', domain };
  const homePage = extractPage(home.text, finalUrl);
  if (looksParked(homePage.text)) return { ok: false, reason: 'parked_domain', domain };
  const localePrefix = LOCALE_RE.exec(new URL(finalUrl).pathname)?.[1] || null;
  const ranked = pickPages(homePage.links, domain, localePrefix, { intents: WATCH_INTENTS, skip: WATCH_SKIP });
  const wanted = [];
  const missing = [];
  for (const [intent, n] of WATCH_PAGES) {
    const found = ranked.filter((p) => p.intent === intent).slice(0, n);
    if (!found.length) missing.push(intent);
    for (const p of found) if (!wanted.some((w) => w.url === p.url)) wanted.push({ intent, url: p.url });
  }
  const pages = [{ intent: 'home', url: finalUrl, page: homePage }];
  const failed = [];
  await Promise.all(wanted.map(async (w) => {
    if (sig.aborted || !(await allow(w.url))) { failed.push(w.intent); return; }
    const r = await fetchText(w.url, { signal: sig });
    const landed = r.ok && r.text ? new URL(r.url || w.url) : null;
    // Gone, or sent somewhere else (another site, or back to the homepage): it couldn't be read this time.
    if (!landed || landed.host.replace(/^www\./, '') !== new URL(w.url).host.replace(/^www\./, '') || normPath(landed) === normPath(new URL(finalUrl))) {
      failed.push(w.intent);
      return;
    }
    pages.push({ intent: w.intent, url: landed.toString(), page: extractPage(r.text, landed.toString()) });
  }));
  // The same order every time, so the snapshot of an unchanged site is the same.
  const order = ['home', ...WATCH_PAGES.map(([i]) => i)];
  pages.sort((a, b) => order.indexOf(a.intent) - order.indexOf(b.intent) || a.url.localeCompare(b.url));
  const textAll = pages.map((p) => p.page.text).join(' \n ');
  const emails = pages.flatMap((p) => p.page.emails.map((e) => ({ email: e.email, source_url: p.url })))
    .filter((e, i, all) => all.findIndex((x) => x.email === e.email) === i);
  // The team as the site names it: the homepage, team and about pages (not news, where people are often guests).
  const teamPages = pages.filter((p) => ['home', 'team', 'about'].includes(p.intent)).map((p) => p.page);
  const people = mergePeople(pagePeople(teamPages), emails, { max: 25 });
  let noSolicit = null;
  for (const p of pages) {
    const evidence = detectNoSolicit(p.page.text);
    if (evidence) { noSolicit = { evidence, url: p.url }; break; }
  }
  return {
    ok: true,
    domain,
    url: finalUrl,
    platform: homePage.platform || null,
    pages,
    missing,
    failed: [...new Set(failed)],
    people,
    emails,
    whyNow: await siteWhyNow(homePage, textAll, finalUrl, sig),
    noSolicit,
  };
}

/**
 * Crawl a brand website and return everything needed to qualify the lead.
 * Fast path: homepage, then the best 3 pages (plus Shopify endpoints) in parallel,
 * then a second wave only if no good contact email was found.
 */
export async function crawlSite(websiteUrl, {
  signal,
  budgetMs = 25000,
  maxPages = config.scraper.maxPagesPerSite,
  respectRobots = false,
  // 'agency' or 'distributor' when the search expects one (partners.js), and the partner types the search asks for:
  // a site that reads as one of those has its clients or brands page read too.
  partnerHint = null,
  partnerTypes = [],
} = {}) {
  const started = Date.now();
  const start = normalizeWebsite(websiteUrl);
  if (!start) return { ok: false, reason: 'no_website' };
  if (isNonBrandHost(hostOf(start))) return { ok: false, reason: 'not_a_brand_site' };

  const budget = AbortSignal.timeout(budgetMs);
  const sig = signal ? AbortSignal.any([budget, signal]) : budget;
  const allow = async (u) => (!respectRobots || robotsAllows(u, { signal: sig }));
  if (!(await allow(start))) return { ok: false, reason: 'robots_disallowed' };

  let home = await fetchText(start, { signal: sig });
  if (!home.ok && !/^https?:\/\/www\./i.test(start) && !sig.aborted) {
    const retry = await fetchText(start.replace(/^(https?:\/\/)/i, '$1www.'), { signal: sig });
    if (retry.ok) home = retry;
  }
  if (!home.ok || !home.text) return { ok: false, reason: home.error || 'unreachable', status: home.status };

  let finalUrl = home.url || start;
  const domain = hostOf(finalUrl);
  if (isNonBrandHost(domain)) return { ok: false, reason: 'redirects_to_platform', domain };
  if (/\/password\/?$/i.test(new URL(finalUrl).pathname)) return { ok: false, reason: 'store_password_protected', domain };

  // Geo-redirected to an overseas store ("/us", "/en-us")? Switch to the Australian one if it exists.
  let localePrefix = LOCALE_RE.exec(new URL(finalUrl).pathname)?.[1] || null;
  if (localePrefix && !/au$/i.test(localePrefix)) {
    const au = auLocaleFor(localePrefix);
    if (au) {
      const auUrl = `${new URL(finalUrl).origin}/${au}`;
      const r = await fetchText(auUrl, { signal: sig, headers: { Cookie: 'localization=AU; cart_currency=AUD' } });
      if (r.ok && r.text && new RegExp(`/${au}(/|$)`, 'i').test(new URL(r.url || auUrl).pathname)) {
        home = r;
        finalUrl = r.url || auUrl;
        localePrefix = au;
      }
    }
  }

  const homePage = extractPage(home.text, finalUrl);
  const pages = [homePage];
  if (looksParked(homePage.text)) return { ok: false, reason: 'parked_domain', domain };
  if (homePage.text.length < 80 && !homePage.links.length) return { ok: false, reason: 'empty_site', domain };

  const origin = new URL(finalUrl).origin;
  const base = localePrefix ? `${origin}/${localePrefix}` : origin;
  const isShopify = homePage.platform === 'shopify';

  const seen = new Set([normPath(new URL(finalUrl)), '/']);
  const fetchPage = async (url) => {
    let u;
    try { u = new URL(url); } catch { return null; }
    if (seen.has(normPath(u)) || pages.length >= maxPages || sig.aborted) return null;
    seen.add(normPath(u));
    if (!(await allow(url))) return null;
    const r = await fetchText(url, { signal: sig });
    if (!r.ok || !r.text) return null;
    const landed = new URL(r.url || url);
    // Redirected back to the homepage (common for a guessed /contact) or to a page we already have.
    if (landed.host.replace(/^www\./, '') !== u.host.replace(/^www\./, '')) return null;
    if (normPath(landed) !== normPath(u)) {
      if (seen.has(normPath(landed)) || normPath(landed) === `/${(localePrefix || '').toLowerCase()}`) return null;
      seen.add(normPath(landed));
    }
    if (pages.length >= maxPages) return null;
    const p = extractPage(r.text, landed.toString());
    pages.push(p);
    return p;
  };

  // ---- Wave 1: best contact / press / about pages + Shopify endpoints, all in parallel.
  const ranked = pickPages(homePage.links, domain, localePrefix);
  const firstOf = (intent) => ranked.find((p) => p.intent === intent);
  const wave1 = ['contact', 'press', 'about'].map(firstOf).filter(Boolean).map((p) => p.url);
  if (!firstOf('contact')) wave1.push(isShopify ? `${origin}/pages/contact` : `${base}/contact`);
  if (wave1.length < 4 && firstOf('team') && !firstOf('about')) wave1.push(firstOf('team').url);
  if (wave1.length < 3 && firstOf('stockists')) wave1.push(firstOf('stockists').url);
  // An agency's client list or a distributor's brands decide whether it's kept (partners.js).
  const homeSelf = [homePage.siteName, homePage.title, homePage.description].filter(Boolean).join(' · ');
  if (firstOf('clients') && partnerTypes.length && partnerTypes.includes(partnerKind({ hint: partnerHint, self: homeSelf, text: homePage.text }))) {
    wave1.push(firstOf('clients').url);
  }

  let shopMeta = null;
  let shopProducts = null;
  const shopifyTasks = isShopify ? [
    fetchJson(`${origin}/meta.json`, { signal: sig, timeoutMs: 6000 }).then((r) => { shopMeta = r.json; }),
    fetchJson(`${origin}/products.json?limit=120`, { signal: sig, timeoutMs: 8000, maxBytes: 4_000_000 }).then((r) => { shopProducts = r.json; }),
    fetchPage(`${origin}/policies/contact-information`),
  ] : [];
  await Promise.all([...wave1.map((u) => fetchPage(u)), ...shopifyTasks]);

  const allFound = () => pages.flatMap((p) => p.emails.map((e) => ({ ...e, source_url: p.url })));
  const peopleNow = () => mergePeople(pagePeople(pages), allFound());
  const rank = () => rankEmails(allFound(), domain, aliasDomainsOf(allFound(), domain), peopleNow());
  let emails = rank();

  // ---- Wave 2: when we still lack a good contact at the brand itself, or anyone to name.
  const needEmail = !isGoodPrimary(emails[0]);
  const team = firstOf('team');
  const needName = Boolean(team) && !wave1.includes(team.url) && !peopleNow().length && emails[0]?.role !== 'personal';
  if ((needEmail || needName) && !sig.aborted && pages.length < maxPages) {
    const wave2 = needName ? [team.url] : [];
    if (needEmail) {
      wave2.push(...ranked
        .filter((p) => !wave1.includes(p.url) && ['contact', 'press', 'partners', 'stockists', 'about', 'team', 'faq'].includes(p.intent))
        .map((p) => p.url));
      if (isShopify) wave2.push(`${origin}/pages/contact-us`);
      else if (!firstOf('contact')) wave2.push(`${base}/contact-us`);
      const policy = ranked.find((p) => p.intent === 'policy' && /privacy/i.test(p.url))?.url
        || (isShopify ? `${origin}/policies/privacy-policy` : null);
      if (policy) wave2.push(policy);
    }
    await Promise.all([...new Set(wave2)].slice(0, maxPages - pages.length).map((u) => fetchPage(u)));
    emails = rank();
  }

  // ---- Aggregate signals across pages.
  const textAll = pages.map((p) => p.text).join(' \n ');
  const keyPages = pages.filter((p) => p === homePage || /contact|about|story|studio|stockist|store|boutique|visit|press|media|policies\/contact/i.test(p.url));

  // Head-office-like addresses (footer, contact, about, policies) vs store lists (locator pages,
  // or any page listing 3+ different postcodes).
  const hqAddresses = [];
  const hqStructured = [];
  const storeAddresses = [];
  for (const p of pages) {
    const isStorePage = p !== homePage && STORE_PAGE_RE.test(p.url);
    const found = parseAuAddresses(p === homePage ? p.footerText : p.text);
    const structured = p.jsonLd.addresses || [];
    const distinct = new Set([...found, ...structured].map((a) => a.postcode).filter(Boolean)).size;
    if (isStorePage || distinct >= 3) {
      storeAddresses.push(...structured, ...found);
    } else {
      hqStructured.push(...structured);
      hqAddresses.push(...found);
    }
  }

  const shopify = isShopify ? shopifyInsights(shopMeta, shopProducts, homePage.siteName) : {};
  const ld = {
    names: pages.flatMap((p) => p.jsonLd.names),
    descriptions: pages.flatMap((p) => p.jsonLd.descriptions),
  };
  const socials = Object.assign({}, ...pages.map((p) => p.socials).reverse());
  const phones = [...new Set(pages.flatMap((p) => p.phones))];

  let noSolicit = null;
  for (const p of pages) {
    noSolicit = detectNoSolicit(p.text);
    if (noSolicit) break;
  }

  const isContactUrl = (u) => /contact|enquir|inquir|get-?in-?touch/i.test(u);
  const contactPage = pages.find((p) => p !== homePage && isContactUrl(p.url) && !/\/policies\//.test(p.url))
    || pages.find((p) => p !== homePage && isContactUrl(p.url));
  const formPage = pages.find((p) => p.hasContactForm && isContactUrl(p.url) && !/\/policies\//.test(p.url));

  const nameCandidates = [
    shopify.meta?.name, homePage.siteName, ld.names[0], homePage.title?.split(/\s[|–—:-]\s/)[0],
  ].filter((n) => n && n.length >= 2 && n.length <= 60);

  const whyNow = await siteWhyNow(homePage, textAll, finalUrl, sig);
  const siteName = cleanCompanyName(nameCandidates[0] || domain);

  const pagePrices = pages.flatMap((p) => p.prices || []);
  const priceMedian = shopify.priceMedian ?? (pagePrices.length >= 6 ? median(pagePrices) : null);
  const description = shopify.meta?.description || homePage.description || ld.descriptions[0] || '';

  return {
    ok: true,
    domain,
    url: `${base}/`,
    name: siteName,
    description: description.replace(/\s+/g, ' ').trim().slice(0, 400),
    title: homePage.title,
    platform: homePage.platform,
    emails,
    phones,
    socials,
    abn: pages.map((p) => p.abn).find(Boolean) || null,
    people: peopleNow(),
    contactUrl: contactPage?.url || null,
    contactFormUrl: formPage?.url || null,
    shopify,
    priceMedian,
    productsCount: shopify.productsCount || null,
    multiBrand: Boolean(shopify.multiBrand),
    topVendors: shopify.topVendors || [],
    structuredAddresses: hqStructured,
    textAddresses: hqAddresses,
    storeAddresses,
    statement: sydneyStatement(textAll),
    otherCity: otherCityStatement(textAll),
    sydneyPhone: phones.some(isSydneyLandline),
    sydneyMentions: (textAll.match(/\bsydney\b/gi) || []).length,
    noSolicit,
    whyNow,
    classifyText: [homePage.title, description, homePage.text.slice(0, 6000), ...keyPages.map((p) => p.text.slice(0, 3000))].join(' '),
    // Agencies and distributors (partners.js): whether the business is one, the luxury brands it names, and the
    // distributors a brand's own pages name.
    partner: partnerKind({ hint: partnerHint, self: [homePage.siteName, homePage.title, description].filter(Boolean).join(' · '), text: textAll }),
    namedBrands: namedBrands({ text: textAll, alts: pages.flatMap((p) => p.alts || []), own: siteName }),
    distributors: distributorLines(pages, domain),
    pagesFetched: pages.length,
    pageUrls: pages.map((p) => p.url),
    ms: Date.now() - started,
  };
}
