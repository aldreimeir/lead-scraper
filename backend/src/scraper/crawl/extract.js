import * as cheerio from 'cheerio';
import { findPeople } from './people.js';
import { decodeEntities } from '../../utils/text.js';

// ---------------------------------------------------------------------------
// Email validation
// ---------------------------------------------------------------------------

const KNOWN_TLDS = new Set(`com net org edu gov mil int info biz name pro co io ai app dev me tv cc xyz online site store shop
studio design agency digital media art gallery fashion beauty luxury boutique clothing jewelry london sydney melbourne
nyc paris berlin tokyo health care life live world global group company team today works work tech email inc ltd club
style fit fitness yoga skin makeup hair salon spa wine cafe coffee bar restaurant kitchen golf surf bike cool fun love
social network space page link one press news blog photo photography pics film music audio video games gold diamonds
watch watches shoes bags cosmetics perfume earth eco green bio farm garden house home homes properties estate realty
consulting solutions services systems technology software cloud host email mobi asia eu africa museum aero coop jobs
travel tours holiday events show theatre gives foundation charity community church school academy institute university
care clinic dental doctor health hospital law legal accountant finance money capital ventures partners holdings land
city town place zone center centre plus top vip rocks ninja guru expert systems direct center place market trade
sale deals sale shopping supply supplies tools parts parts equipment industries engineering construction builders
international management marketing services training tips guide how ink black blue red pink limo cab taxi`.split(/\s+/).filter(Boolean));

const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|avif|ico|css|js|mjs|json|woff2?|ttf|mp4|mov|pdf)$/i;
const JUNK_DOMAINS = [
  'example.com', 'example.org', 'example.net', 'domain.com', 'yourdomain.com', 'yoursite.com', 'email.com',
  'company.com', 'sentry.io', 'wixpress.com', 'sentry-next.wixpress.com', 'godaddy.com', 'squarespace.com',
  'shopify.com', 'mailchimp.com', 'klaviyo.com', 'w3.org', 'schema.org', 'test.com', 'site.com', 'website.com',
  'gorgias.com', 'zendesk.com', 'sentry.wixpress.com', 'mysite.com', 'address.com', 'brand.com',
];
// Form placeholders ("you@brand.com") are never real inboxes.
const PLACEHOLDER_LOCAL = /^(you|your|yourname|your\.name|firstname|first\.last|firstname\.lastname|john\.?doe|jane\.?doe|example|username|someone|youremail|your\.email)$/i;
// These are only placeholders when paired with an example-style domain.
const WEAK_PLACEHOLDER_LOCAL = /^(name|email|test|user|sample|me|abc|xyz|info)$/i;

function fixTld(domain) {
  const labels = domain.split('.');
  const tld = labels[labels.length - 1];
  if (/^[a-z]{2}$/.test(tld) || KNOWN_TLDS.has(tld)) return domain;
  // Text glued onto the address: "bassike.comhours" -> "bassike.com".
  const candidates = [...KNOWN_TLDS].filter((t) => tld.startsWith(t)).sort((a, b) => b.length - a.length);
  if (candidates[0] && candidates[0].length >= 3) {
    labels[labels.length - 1] = candidates[0];
    return labels.join('.');
  }
  // Two-letter ccTLD followed by glued text: "brand.com.auphone" -> "brand.com.au".
  if (labels.length >= 3 && /^[a-z]{2}/.test(tld) && KNOWN_TLDS.has(labels[labels.length - 2])) {
    labels[labels.length - 1] = tld.slice(0, 2);
    return labels.join('.');
  }
  return null;
}

export function cleanEmail(raw) {
  if (!raw) return null;
  let e = decodeEntities(String(raw)).trim().toLowerCase();
  try { e = decodeURIComponent(e); } catch { /* keep */ }
  e = e.replace(/^mailto:/, '').replace(/\?.*$/, '').replace(/^[^a-z0-9]+/, '').replace(/[^a-z0-9]+$/, '');
  const at = e.lastIndexOf('@');
  if (at < 1) return null;
  const local = e.slice(0, at);
  let domain = e.slice(at + 1);
  if (!/^[a-z0-9._%+-]{1,64}$/.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return null;
  domain = fixTld(domain);
  if (!domain) return null;
  const email = `${local}@${domain}`;
  if (email.length > 80 || IMAGE_EXT.test(email)) return null;
  if (/@\d+x\./.test(email)) return null; // logo@2x.png
  if (JUNK_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) return null;
  if (PLACEHOLDER_LOCAL.test(local)) return null;
  if (/^[a-f0-9]{16,}$/.test(local)) return null; // tracking/DSN hashes
  if (WEAK_PLACEHOLDER_LOCAL.test(local) && /^(example|domain|yourdomain|yoursite|email|company|website|mail)\./.test(domain)) return null;
  return email;
}

const EMAIL_RE = /[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9-]{1,63})+/gi;
// "hello [at] label [dot] com.au". A plain "." only joins labels with no space around it, so the
// full stop in "… [dot] com. We reply within a day" doesn't glue the next word onto the domain.
const OBF_BRACKET_RE = /([a-z0-9._%+-]{1,64})\s*[[({<]\s*(?:at|@)\s*[\])}>]\s*([a-z0-9-]+(?:(?:\s*[[({<]\s*(?:dot|\.)\s*[\])}>]\s*|\.)[a-z0-9-]+)+)/gi;
const OBF_WORDS_RE = /\b([a-z0-9._%+-]{2,64})\s+(?:at|AT)\s+([a-z0-9-]{2,}(?:\s+(?:dot|DOT)\s+[a-z0-9-]{2,})+)\b/g;

export function emailsFromText(text) {
  const out = new Set();
  const s = String(text || '');
  for (const m of s.matchAll(EMAIL_RE)) {
    const e = cleanEmail(m[0]);
    if (e) out.add(e);
  }
  for (const m of s.matchAll(OBF_BRACKET_RE)) {
    const domain = m[2].replace(/\s*[[({<]\s*(?:dot|\.)\s*[\])}>]\s*/gi, '.').replace(/\s*\.\s*/g, '.');
    const e = cleanEmail(`${m[1]}@${domain}`);
    if (e) out.add(e);
  }
  for (const m of s.matchAll(OBF_WORDS_RE)) {
    const e = cleanEmail(`${m[1]}@${m[2].replace(/\s+(?:dot|DOT)\s+/g, '.')}`);
    if (e) out.add(e);
  }
  return [...out];
}

// Cloudflare "email protection": hex string, first byte is the XOR key.
export function decodeCfEmail(hex) {
  if (!hex || !/^[0-9a-f]+$/i.test(hex) || hex.length < 4) return null;
  const key = parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return cleanEmail(out);
}

// ---------------------------------------------------------------------------
// Phones & socials
// ---------------------------------------------------------------------------

export function normalizeAuPhone(raw) {
  if (!raw) return null;
  let d = String(raw).replace(/^tel:/i, '').replace(/[^\d+]/g, '');
  if (d.startsWith('+61')) d = `0${d.slice(3)}`;
  else if (d.startsWith('61') && d.length === 11) d = `0${d.slice(2)}`;
  if (/^0[2378]\d{8}$/.test(d)) return `(${d.slice(0, 2)}) ${d.slice(2, 6)} ${d.slice(6)}`;
  if (/^04\d{8}$/.test(d)) return `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}`;
  if (/^1[38]00\d{6}$/.test(d)) return `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}`;
  if (/^13\d{4}$/.test(d)) return `${d.slice(0, 2)} ${d.slice(2, 4)} ${d.slice(4)}`;
  return null;
}

const PHONE_TEXT_RE = /(?:\+61\s?\(?0?\)?\s?[2378]|\(0[2378]\)|\b0[2378])(?:[\s-]?\d){8}\b|\b1[38]00(?:[\s-]?\d){6}\b/g;

export function phonesFromText(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(PHONE_TEXT_RE)) {
    const p = normalizeAuPhone(m[0]);
    if (p) out.add(p);
    if (out.size >= 4) break;
  }
  return [...out];
}

const SOCIAL_PATTERNS = {
  instagram: /^https?:\/\/(?:www\.)?instagram\.com\/([A-Za-z0-9._]{2,30})\/?(?:[?#].*)?$/i,
  tiktok: /^https?:\/\/(?:www\.)?tiktok\.com\/@([A-Za-z0-9._]{2,30})\/?(?:[?#].*)?$/i,
  linkedin: /^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(company|school|showcase)\/([A-Za-z0-9._%-]{2,100})\/?(?:[?#].*)?$/i,
  facebook: /^https?:\/\/(?:www\.|m\.)?facebook\.com\/([A-Za-z0-9.\-]{3,80})\/?(?:[?#].*)?$/i,
};
const IG_RESERVED = new Set(['p', 'reel', 'reels', 'explore', 'accounts', 'stories', 'tv', 'about', 'developer', 'legal', 'direct', 'instagram']);
const FB_RESERVED = new Set(['sharer', 'sharer.php', 'plugins', 'tr', 'dialog', 'login', 'policies', 'help', 'groups', 'events', 'watch', 'pages', 'profile.php', 'share', 'facebook']);

export function socialFromUrl(href) {
  const s = String(href || '').trim();
  let m = s.match(SOCIAL_PATTERNS.instagram);
  if (m && !IG_RESERVED.has(m[1].toLowerCase())) return { instagram: `@${m[1]}` };
  m = s.match(SOCIAL_PATTERNS.tiktok);
  if (m) return { tiktok: `@${m[1]}` };
  m = s.match(SOCIAL_PATTERNS.linkedin);
  if (m) return { linkedin: `https://www.linkedin.com/${m[1]}/${m[2]}` };
  m = s.match(SOCIAL_PATTERNS.facebook);
  if (m && !FB_RESERVED.has(m[1].toLowerCase())) return { facebook: `https://www.facebook.com/${m[1]}` };
  return null;
}

// A person's LinkedIn page (/in/...). Only ever read as a link on a brand's own page (or taken from a CSV or Hunter),
// never fetched: LinkedIn needs a login and forbids scraping.
const LINKEDIN_PERSON_RE = /^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([A-Za-z0-9_%-]{3,100})\/?(?:[?#].*)?$/i;

/** "https://www.linkedin.com/in/jane-smith" for a link to someone's LinkedIn page, or null. */
export function linkedinPersonUrl(href) {
  const m = String(href || '').trim().match(LINKEDIN_PERSON_RE);
  return m ? `https://www.linkedin.com/in/${m[1].toLowerCase()}` : null;
}

// ---------------------------------------------------------------------------
// Platform & JSON-LD
// ---------------------------------------------------------------------------

export function detectPlatform(html) {
  const h = String(html || '').slice(0, 400000);
  if (/cdn\.shopify\.com|Shopify\.theme|shopify-section/i.test(h)) return 'shopify';
  if (/demandware\.static|\/on\/demandware\.store|dwanalytics/i.test(h)) return 'salesforce_commerce';
  if (/static1\.squarespace\.com|squarespace-cdn|Squarespace/i.test(h)) return 'squarespace';
  if (/static\.wixstatic\.com|wix-code|X-Wix/i.test(h)) return 'wix';
  if (/data-wf-page|webflow\.(com|io)|assets\.website-files\.com/i.test(h)) return 'webflow';
  if (/cdn\d*\.bigcommerce\.com/i.test(h)) return 'bigcommerce';
  if (/Magento|mage\/cookies|\/static\/version\d+\/frontend\//i.test(h)) return 'magento';
  if (/woocommerce/i.test(h)) return 'woocommerce';
  if (/wp-content|wp-includes/i.test(h)) return 'wordpress';
  if (/__NEXT_DATA__|\/_next\/static/i.test(h)) return 'nextjs';
  if (/drupal-settings-json|\/sites\/default\/files/i.test(h)) return 'drupal';
  if (/sitecore/i.test(h)) return 'sitecore';
  return null;
}

function walkJsonLd(node, out, persons, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return;
  if (Array.isArray(node)) { node.forEach((n) => walkJsonLd(n, out, persons, depth + 1)); return; }
  if (node['@graph']) walkJsonLd(node['@graph'], out, persons, depth + 1);
  const type = [].concat(node['@type'] || []).join(',');
  if (/Organization|Corporation|LocalBusiness|Store|Shop|Boutique|Museum|GovernmentOrganization|NGO|Place|Brand|ArtGallery|PerformingArts/i.test(type)) {
    out.push(node);
  }
  // People with a job title (team members, founders); article authors have none and are skipped.
  if (/\bPerson\b/.test(type) && typeof node.name === 'string' && typeof node.jobTitle === 'string') {
    const linkedin = [].concat(node.sameAs || [], node.url || []).map((u) => (typeof u === 'string' ? linkedinPersonUrl(u) : null)).find(Boolean);
    persons.push({ name: node.name, title: node.jobTitle, ...(linkedin ? { linkedin } : {}) });
  }
  for (const v of Object.values(node)) {
    if (v && typeof v === 'object' && v !== node['@graph']) walkJsonLd(v, out, persons, depth + 1);
  }
}

export function parseJsonLd($) {
  const orgs = [];
  const persons = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text();
    if (!raw || raw.length > 400000) return;
    try {
      walkJsonLd(JSON.parse(raw.trim().replace(/^﻿/, '')), orgs, persons);
    } catch { /* malformed JSON-LD is common */ }
  });
  const result = { names: [], emails: [], phones: [], addresses: [], sameAs: [], descriptions: [], priceRanges: [], people: persons.slice(0, 20) };
  for (const o of orgs.slice(0, 20)) {
    if (typeof o.name === 'string') result.names.push(o.name);
    for (const f of [].concat(o.founder || [], o.founders || [])) {
      const name = typeof f === 'string' ? f : f?.name;
      if (typeof name === 'string') result.people.push({ name, title: (typeof f === 'object' && typeof f.jobTitle === 'string' && f.jobTitle) || 'Founder' });
    }
    for (const e of [].concat(o.email || [])) { const c = cleanEmail(String(e)); if (c) result.emails.push(c); }
    for (const cp of [].concat(o.contactPoint || [])) {
      if (cp?.email) { const c = cleanEmail(String(cp.email)); if (c) result.emails.push(c); }
      if (cp?.telephone) result.phones.push(String(cp.telephone));
    }
    for (const t of [].concat(o.telephone || [])) result.phones.push(String(t));
    for (const a of [].concat(o.address || [])) {
      if (a && typeof a === 'object') {
        result.addresses.push({
          street: a.streetAddress || null,
          suburb: a.addressLocality || null,
          state: a.addressRegion || null,
          postcode: a.postalCode ? String(a.postalCode).replace(/\D/g, '').slice(0, 4) : null,
          country: typeof a.addressCountry === 'object' ? a.addressCountry?.name : a.addressCountry || null,
        });
      } else if (typeof a === 'string') {
        result.addresses.push({ raw: a });
      }
    }
    for (const s of [].concat(o.sameAs || [])) if (typeof s === 'string') result.sameAs.push(s);
    if (typeof o.description === 'string') result.descriptions.push(o.description);
    if (typeof o.priceRange === 'string') result.priceRanges.push(o.priceRange);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Page extraction
// ---------------------------------------------------------------------------

function absolutize(href, base) {
  try { return new URL(href, base).toString(); } catch { return null; }
}

/** The words around a link: the smallest block it sits in that holds a few words (a team member's card), or ''. */
function linkContext($, el) {
  let node = $(el).parent();
  for (let i = 0; i < 5 && node.length && node[0].type === 'tag' && !/^(body|html|main)$/i.test(node[0].name); i += 1) {
    const t = node.text().replace(/\s+/g, ' ').trim();
    if (t.length > 300) break;
    if (/\p{L}{2,}\s+\p{L}{2,}/u.test(t)) return t;
    node = node.parent();
  }
  return '';
}

export function extractPage(html, pageUrl) {
  const $ = cheerio.load(html || '', { scriptingEnabled: false });
  const meta = (sel) => ($(sel).attr('content') || '').trim();

  const title = $('title').first().text().replace(/\s+/g, ' ').trim();
  const siteName = meta('meta[property="og:site_name"]') || meta('meta[name="application-name"]');
  const description = meta('meta[name="description"]') || meta('meta[property="og:description"]');
  const jsonLd = parseJsonLd($);
  const platform = detectPlatform(html);
  // How old the site is ("why now" signs, see refresh.js): built for phones, and what made it.
  const viewport = $('meta[name="viewport" i]').length > 0;
  const generator = meta('meta[name="generator" i]').slice(0, 120) || null;
  const flash = $('embed[src*=".swf" i], object[data*=".swf" i], param[value*=".swf" i]').length > 0;

  const emails = new Map(); // email -> via
  const addEmail = (e, via) => { if (e && !emails.has(e)) emails.set(e, via); };

  $('a[href^="mailto:" i]').each((_, el) => addEmail(cleanEmail($(el).attr('href')), 'mailto'));
  $('[data-cfemail]').each((_, el) => addEmail(decodeCfEmail($(el).attr('data-cfemail')), 'cfemail'));
  $('a[href*="/cdn-cgi/l/email-protection#"]').each((_, el) => {
    addEmail(decodeCfEmail(String($(el).attr('href')).split('#')[1]), 'cfemail');
  });
  jsonLd.emails.forEach((e) => addEmail(e, 'jsonld'));

  const phones = new Set();
  $('a[href^="tel:" i]').each((_, el) => { const p = normalizeAuPhone($(el).attr('href')); if (p) phones.add(p); });
  jsonLd.phones.forEach((p) => { const n = normalizeAuPhone(p); if (n) phones.add(n); });

  const socials = {};
  const links = [];
  $('a[href]').each((_, el) => {
    const raw = $(el).attr('href');
    if (!raw || raw.startsWith('#') || /^(javascript|mailto|tel):/i.test(raw)) return;
    const abs = absolutize(raw, pageUrl);
    if (!abs) return;
    const s = socialFromUrl(abs);
    if (s) { for (const [k, v] of Object.entries(s)) if (!socials[k]) socials[k] = v; return; }
    if (links.length < 600) {
      links.push({ href: abs, text: $(el).text().replace(/\s+/g, ' ').trim().slice(0, 80), title: ($(el).attr('title') || $(el).attr('aria-label') || '').slice(0, 80) });
    }
  });
  for (const s of jsonLd.sameAs) {
    const so = socialFromUrl(s);
    if (so) for (const [k, v] of Object.entries(so)) if (!socials[k]) socials[k] = v;
  }

  // Prices shown on the page (WooCommerce, Squarespace, SFCC...) as a luxury signal.
  const prices = [];
  $('[itemprop="price"], [class*="price" i], .money').each((_, el) => {
    if (prices.length >= 80) return;
    const content = $(el).attr('content');
    const t = content || $(el).text();
    const m = String(t).replace(/,/g, '').match(/(\d{2,6}(?:\.\d{2})?)/);
    if (m && !/over|from|save|off/i.test(t)) {
      const v = Number(m[1]);
      if (v >= 5 && v <= 100000) prices.push(v);
    }
  });

  // A contact form (not search / newsletter) means the brand takes enquiries even without a public email.
  const hasContactForm = $('form').toArray().some((f) => {
    const action = String($(f).attr('action') || '');
    const cls = `${$(f).attr('class') || ''} ${$(f).attr('id') || ''}`;
    if (/search|newsletter|subscribe|signup|sign-up|login|account|cart/i.test(`${action} ${cls}`)) return false;
    return $(f).find('textarea').length > 0
      || (/contact/i.test(`${action} ${cls}`) && $(f).find('input[type="email" i], input[name*="email" i]').length > 0);
  }) || /hsforms|typeform\.com\/to|jotform|formstack|gorgias.*contact|klaviyo.*form.*contact/i.test(String(html || "").slice(0, 400000)) && /contact/i.test(pageUrl);

  // What the pictures show, in their own words: a wall of client logos is often only images (partners.js).
  const alts = [];
  $('img[alt]').each((_, el) => {
    const a = String($(el).attr('alt') || '').replace(/\s+/g, ' ').trim();
    if (a.length >= 2 && a.length <= 80 && alts.length < 300 && !alts.includes(a)) alts.push(a);
  });

  // Visible text only (scripts/styles removed) for emails, addresses and keywords.
  $('script, style, noscript, svg, template, iframe').remove();
  // Keep words in neighbouring blocks apart ("details below.</p><p>media@..." must not become "below.media@...").
  $('br, p, div, li, td, th, tr, h1, h2, h3, h4, h5, h6, section, article, header, footer, address, dd, dt, a, button, label, option, figcaption, blockquote').append(' ');
  const footerText = $('footer').text().replace(/\s+/g, ' ').trim().slice(0, 4000);
  const text = $('body').text().replace(/\s+/g, ' ').trim().slice(0, 60000);
  for (const e of emailsFromText(text)) addEmail(e, 'text');
  for (const p of phonesFromText(text)) phones.add(p);

  // People's LinkedIn links on the page (a team page's cards), with their words, to tell whose each one is.
  const personLinks = [];
  const addPersonLink = (url, label, context) => {
    if (url && personLinks.length < 60 && !personLinks.some((l) => l.url === url)) personLinks.push({ url, label, context });
  };
  $('a[href*="linkedin.com/in/" i]').each((_, el) => {
    const label = [$(el).text(), $(el).attr('aria-label'), $(el).attr('title')].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    addPersonLink(linkedinPersonUrl(absolutize($(el).attr('href'), pageUrl)), label, linkContext($, el));
  });
  for (const p of jsonLd.people) if (p.linkedin) addPersonLink(p.linkedin, p.name, p.name);

  return {
    url: pageUrl,
    title,
    siteName,
    description,
    platform,
    jsonLd,
    emails: [...emails.entries()].map(([email, via]) => ({ email, via })),
    phones: [...phones].slice(0, 5),
    socials,
    links,
    prices,
    hasContactForm,
    text,
    footerText,
    viewport,
    generator,
    flash,
    abn: (text.match(/\bA\.?B\.?N\.?[:\s]*((?:\d\s?){11})\b/i)?.[1] || '').replace(/\s/g, '') || null,
    people: findPeople(text, jsonLd.people),
    personLinks,
    alts,
  };
}
