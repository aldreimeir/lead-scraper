import { MASS_MARKET_DOMAINS, EDITORIAL_DOMAINS, LUXURY_HOUSE_DOMAINS, LUXURY_HOUSE_NAMES } from './taxonomy.js';

const TWO_LEVEL_SUFFIXES = new Set([
  'com.au', 'net.au', 'org.au', 'gov.au', 'edu.au', 'asn.au', 'id.au', 'nsw.gov.au', 'co.uk', 'org.uk', 'co.nz',
  'org.nz', 'net.nz', 'com.sg', 'com.hk', 'co.jp', 'com.cn', 'co.za', 'com.br', 'com.mx', 'co.in',
]);

export function hostOf(url) {
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    return u.host.toLowerCase().replace(/^www\d?\./, '');
  } catch {
    return null;
  }
}

// "shop.brand.com.au" -> "brand.com.au". Used to group a brand's hosts together.
export function rootDomain(hostOrUrl) {
  const host = (hostOrUrl && hostOrUrl.includes('/')) ? hostOf(hostOrUrl) : String(hostOrUrl || '').toLowerCase();
  if (!host) return null;
  const [name, port] = host.split(':');
  const parts = name.split('.');
  if (parts.length <= 2) return host;
  const last3 = parts.slice(-3).join('.');
  const last2 = parts.slice(-2).join('.');
  let root;
  if (TWO_LEVEL_SUFFIXES.has(last3) && parts.length >= 4) root = parts.slice(-4).join('.');
  else if (TWO_LEVEL_SUFFIXES.has(last2)) root = last3;
  else root = last2;
  return port ? `${root}:${port}` : root;
}

// Main brand label: "au.louisvuitton.com" -> "louisvuitton".
export function mainLabel(domain) {
  const root = rootDomain(domain) || '';
  return root.split(':')[0].split('.')[0];
}

export function normalizeWebsite(url) {
  if (!url) return null;
  let s = String(url).trim();
  if (!s || /^(mailto|tel|javascript):/i.test(s)) return null;
  if (!/^https?:\/\//i.test(s)) s = `https://${s.replace(/^\/+/, '')}`;
  try {
    const u = new URL(s);
    if (!u.hostname.includes('.') && u.hostname !== 'localhost' && !/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)) return null;
    return `${u.protocol}//${u.host}/`;
  } catch {
    return null;
  }
}

// Hosts that are never a brand's own website.
const NON_BRAND_HOSTS = [
  'facebook.com', 'fb.com', 'fb.me', 'instagram.com', 'instagr.am', 'tiktok.com', 'linkedin.com', 'twitter.com', 'x.com',
  'youtube.com', 'youtu.be', 'pinterest.com', 'pinterest.com.au', 'threads.net', 'snapchat.com', 'linktr.ee',
  'linkin.bio', 'beacons.ai', 'bio.link', 'wa.me', 'whatsapp.com', 't.me', 'google.com', 'google.com.au',
  'goo.gl', 'maps.app.goo.gl', 'g.page', 'apple.com', 'apps.apple.com', 'play.google.com', 'wikipedia.org',
  'wikimedia.org', 'reddit.com', 'medium.com', 'substack.com', 'wordpress.com', 'blogspot.com', 'tumblr.com',
  'yelp.com', 'yelp.com.au', 'tripadvisor.com', 'tripadvisor.com.au', 'yellowpages.com.au', 'truelocal.com.au',
  'hotfrog.com.au', 'gumtree.com.au', 'etsy.com', 'depop.com', 'vinted.com', 'eventbrite.com', 'eventbrite.com.au',
  'humanitix.com', 'ticketek.com.au', 'ticketmaster.com.au', 'seek.com.au', 'indeed.com', 'glassdoor.com',
  'crunchbase.com', 'zoominfo.com', 'abr.business.gov.au', 'shopify.com', 'myshopify.com', 'squarespace.com',
  'wix.com', 'wixsite.com', 'webflow.io', 'bigcartel.com', 'farfetch.com', 'net-a-porter.com', 'mytheresa.com',
  'matchesfashion.com', 'ssense.com', 'theiconic.com.au', 'davidjones.com', 'afterpay.com', 'zip.co', 'paypal.com',
  'gorgias.help', 'zendesk.com', 'typeform.com', 'calendly.com', 'mailchimp.com', 'list-manage.com', 'klaviyo.com',
  'cloudflare.com', 'amazonaws.com', 'cloudfront.net', 'googleusercontent.com', 'gstatic.com', 'doubleclick.net',
  'abc.net.au', 'news.com.au', 'dailytelegraph.com.au', 'theguardian.com', 'afr.com', 'forbes.com', 'businessinsider.com',
  'theaustralian.com.au', 'nytimes.com', 'msn.com', 'yahoo.com', 'bing.com', 'duckduckgo.com', 'archive.org',
];

const AFFILIATE_HOSTS = [
  'shopstyle.com', 'shopstyle.com.au', 'rstyle.me', 'go.skimresources.com', 'click.linksynergy.com',
  'linksynergy.com', 'awin1.com', 'anrdoezrs.net', 'jdoqocy.com', 'kqzyfj.com', 'dpbolvw.net', 'tkqlhce.com',
  'prf.hn', 'sjv.io', 'ojrq.net', 'pntra.com', 'go.redirectingat.com', 'redirectingat.com', 'shareasale.com',
  'tradedoubler.com', 'clk.tradedoubler.com', 'bit.ly', 'tinyurl.com', 'ow.ly', 'buff.ly', 'rebrand.ly', 'l.facebook.com',
  'lm.facebook.com', 'l.instagram.com', 'out.reddit.com', 'href.li', 'duckduckgo.com',
];

function hostMatches(host, list) {
  if (!host) return false;
  const h = host.split(':')[0];
  return list.some((d) => h === d || h.endsWith(`.${d}`));
}

export function isNonBrandHost(host) {
  return hostMatches(host, NON_BRAND_HOSTS) || hostMatches(host, AFFILIATE_HOSTS);
}

export function isEditorialHost(host) {
  return hostMatches(host, EDITORIAL_DOMAINS);
}

export function isMassMarket(host) {
  return hostMatches(host, MASS_MARKET_DOMAINS);
}

export function isBlockedHost(host, userBlocked = []) {
  return isNonBrandHost(host) || isMassMarket(host) || hostMatches(host, userBlocked.map((d) => String(d).toLowerCase().trim()).filter(Boolean));
}

export function isLuxuryHouse({ domain, name }) {
  const label = domain ? mainLabel(domain) : '';
  if (label && LUXURY_HOUSE_DOMAINS.includes(label)) return true;
  const n = String(name || '').toLowerCase();
  return LUXURY_HOUSE_NAMES.some((p) => new RegExp(`(^|[^a-z])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`, 'i').test(n));
}

// Unwrap affiliate / redirect links to the real destination.
export function unwrapUrl(href) {
  let url = href;
  for (let i = 0; i < 3; i += 1) {
    let u;
    try { u = new URL(url); } catch { return url; }
    if (!hostMatches(u.host.toLowerCase(), AFFILIATE_HOSTS) && !u.searchParams.has('uddg')) return url;
    const inner = ['uddg', 'murl', 'url', 'u', 'dest', 'destination', 'redirect', 'target', 'r', 'to', 'q']
      .map((k) => u.searchParams.get(k))
      .find((v) => v && /^https?:\/\//i.test(decodeURIComponent(v)));
    if (!inner) return url;
    url = decodeURIComponent(inner);
  }
  return url;
}

// Spam Act 2003 (Cth): consent can't be inferred from a published address when the
// publication says the owner doesn't want unsolicited commercial messages.
const NO_SOLICIT_RE = [
  /\b(no|we do not accept|we don['’]t accept|not accepting|please do not send)\s+(unsolicited|cold)\s+(commercial\s+)?(emails?|messages?|pitches|offers|solicitations?|sales|marketing|proposals|enquiries|inquiries)/i,
  /\bunsolicited\s+(commercial\s+)?(emails?|messages?|pitches|sales|marketing|proposals|offers)\s+(will\s+not|won['’]t|are\s+not)\s+be\s+(answered|responded|read|accepted)/i,
  /\b(no|we do not respond to|we don['’]t respond to)\s+(sales|marketing|agency|seo|advertising)\s+(enquiries|inquiries|solicitations|pitches|emails|calls)/i,
  /\bnot\s+for\s+(marketing|sales|solicitation|commercial)\s+(purposes|enquiries|inquiries|emails)/i,
  /\b(agencies|recruiters|marketers|solicitors|vendors)\s+(need not|please do not|do not)\s+(apply|contact|email)/i,
  /\bdo\s+not\s+(add|subscribe)\s+(this|our)\s+(email|address)\s+to\s+(any\s+)?(mailing|marketing)/i,
];

export function detectNoSolicit(text) {
  const s = String(text || '').replace(/\s+/g, ' ');
  for (const re of NO_SOLICIT_RE) {
    const m = s.match(re);
    if (m) {
      const i = Math.max(0, m.index - 40);
      return s.slice(i, m.index + m[0].length + 40).trim();
    }
  }
  return null;
}

const PARKED_RE = /(this domain (name )?(is|may be) for sale|buy this domain|domain (is )?parked|parked free|hugedomains|sedo domain parking|dan\.com|afternic|related searches|domain has expired|website coming soon to this domain|godaddy\.com\/domainsearch)/i;
export function looksParked(text) {
  return PARKED_RE.test(String(text || '').slice(0, 20000));
}
