import { VERTICALS, LUXURY_TERMS, PREMIUM_TERMS, MASS_TERMS } from './taxonomy.js';
import { rootDomain, mainLabel } from './filters.js';

// ---------------------------------------------------------------------------
// Email roles, ranked for a creative/content + branding/marketing pitch
// ---------------------------------------------------------------------------

const ROLE_WORDS = {
  marketing: ['marketing', 'brand', 'brands', 'branding', 'creative', 'creatives', 'content', 'social', 'digital', 'communications', 'comms', 'media', 'pr', 'press', 'publicity', 'partnerships', 'partnership', 'partners', 'collab', 'collabs', 'collaborations', 'collaborate', 'sponsorship', 'events', 'campaigns', 'design', 'ecommerce', 'ecom', 'growth', 'influencer', 'talent'],
  general: ['hello', 'hi', 'hey', 'info', 'enquiries', 'enquiry', 'inquiries', 'inquiry', 'contact', 'contactus', 'admin', 'office', 'team', 'mail', 'general', 'studio', 'reception', 'connect', 'welcome', 'atelier', 'concierge', 'council', 'infodesk', 'information', 'askus', 'ask'],
  sales: ['sales', 'wholesale', 'trade', 'stockists', 'stockist', 'b2b', 'business', 'corporate', 'accounts.wholesale'],
  support: ['customercare', 'customerservice', 'customerservices', 'clientservices', 'clientcare', 'care', 'support', 'help', 'service', 'services', 'orders', 'order', 'online', 'shop', 'store', 'boutique', 'returns', 'shipping', 'webstore', 'eshop'],
  blocked: ['noreply', 'no-reply', 'donotreply', 'do-not-reply', 'privacy', 'dpo', 'legal', 'compliance', 'abuse', 'postmaster', 'mailer-daemon', 'unsubscribe', 'bounce', 'bounces', 'webmaster', 'hostmaster', 'careers', 'career', 'jobs', 'recruitment', 'recruiting', 'hr', 'people', 'accounts', 'accountspayable', 'ap', 'billing', 'invoices', 'invoice', 'finance', 'payroll', 'security', 'gdpr', 'notifications', 'alerts', 'newsletter', 'subscriptions', 'feedback', 'complaints', 'warranty', 'foi', 'gipa', 'tenders', 'procurement', 'rates', 'payments'],
};

const ROLE_SCORE = { marketing: 100, personal: 90, general: 70, sales: 45, support: 25, other: 35, third_party: 15 };

// Common first names (AU) used to spot personal inboxes like "sarah@brand.com".
const FIRST_NAMES = new Set(`aaron abby abigail adam adrian aidan alana alex alexa alexander alexandra alice alicia alison
amanda amber amelia amy andrea andrew angela angus anna annabel anne annie anthony antonia april archie aria ariana ashley
audrey ava bailey bec bella ben benjamin beth bianca blake bonnie brad brendan brett brianna brodie brooke caitlin callum
cameron camilla candice carla carly caroline carolyn casey cassie catherine charlie charlotte chelsea chloe chris christian
christina christine christopher claire clara claudia connor courtney craig daisy dan daniel daniela danielle david dean
declan dylan eden edward eleanor elena eliza elizabeth ella ellie elliot emily emma eric erin ethan eva evie felicity
fiona finn francesca frankie freya gabriel gabriella gemma georgia george georgie grace hamish hannah harley harper harriet
harrison harry hayden heather helen holly hugo imogen isaac isabel isabella isla ivy jack jackson jacob jade jake james
jamie jane jasmine jason jayden jemima jenna jennifer jenny jess jessica jessie joanna jodie joe joel john jonathan jordan
josh joshua josie julia julian juliet justin kate katherine kathryn katie kayla kelly kelsey kim kirsty kristen lachlan
laura lauren layla leah lena leo levi liam lily lisa liv livia lola louis louise lucas lucinda lucy luke lydia mackenzie
madeleine madison maddie maisie mara maria marie mark martha mary matilda matt matthew max maya megan melanie melissa mia
michael michelle mikaela miles millie milly mitchell molly monica morgan natalie natasha nathan nick nicholas nicola
nicole nina noah oliver olivia oscar paige paris patrick paul penelope peter phoebe pia poppy rachel rebecca riley robert
romy rose rosie ruby ryan sam samantha samuel sara sarah sasha scarlett sean sebastian sienna simon skye sophia sophie
stella stephanie steph steve summer susan tahlia tara taylor tess tessa thomas tim tom tyler valentina vanessa victoria
violet will william willow xavier yasmin zac zachary zara zoe zoë anya ines ingrid jules margot marlo maeve nadia ottilie
remy saskia sofia talia thea tilly`.split(/\s+/).filter(Boolean));

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

function tokens(local) {
  return local.toLowerCase().split(/[._+-]+/).filter(Boolean);
}

export function classifyEmail(email, siteDomain, aliasDomains = []) {
  const [local = '', domain = ''] = String(email).toLowerCase().split('@');
  const toks = tokens(local);
  const compact = local.replace(/[._+-]/g, '');
  const siteRoot = siteDomain ? rootDomain(siteDomain)?.split(':')[0] : null;
  const emailRoot = rootDomain(domain);
  const freemail = /^(gmail|googlemail|outlook|hotmail|live|icloud|me|yahoo|bigpond|optusnet|iinet|proton|protonmail)\./.test(domain);
  // brand.com.au and brand.com belong to the same business.
  const sameDomain = Boolean(siteRoot && emailRoot
    && (emailRoot === siteRoot || mainLabel(emailRoot) === mainLabel(siteRoot) || aliasDomains.includes(emailRoot)));

  const has = (list) => toks.some((t) => list.includes(t)) || list.includes(compact);

  let role = 'other';
  if (has(ROLE_WORDS.blocked)) role = 'blocked';
  else if (has(ROLE_WORDS.marketing)) role = 'marketing';
  else if (has(ROLE_WORDS.sales)) role = 'sales';
  else if (has(ROLE_WORDS.support)) role = 'support';
  else if (has(ROLE_WORDS.general)) role = 'general';

  let firstName = null;
  let contactName = null;
  if (role === 'other') {
    const t0 = toks[0];
    if (t0 && FIRST_NAMES.has(t0)) {
      role = 'personal';
      firstName = cap(t0);
      if (toks[1] && /^[a-z]{2,20}$/.test(toks[1])) contactName = `${cap(t0)} ${cap(toks[1])}`;
    } else if (toks.length === 2 && toks.every((t) => /^[a-z]{2,20}$/.test(t))) {
      role = 'personal'; // firstname.lastname with an uncommon first name
      firstName = cap(toks[0]);
      contactName = `${cap(toks[0])} ${cap(toks[1])}`;
    }
  }

  // An address at some other organisation's domain (e.g. a partner listed on a contact page).
  if (siteRoot && !sameDomain && !freemail && role !== 'blocked') role = 'third_party';
  let score = role === 'blocked' ? 0 : ROLE_SCORE[role] ?? 35;
  if (siteRoot && !sameDomain && freemail) score = Math.round(score * 0.8);

  return { email, role, score, sameDomain, freemail, firstName, contactName: contactName || firstName };
}

// Ranks every email found on a site. Off-domain addresses from other businesses
// (e.g. a partner listed on a contact page) are kept but sink to the bottom.
// "toll-freeartmail@x" next to "artmail@x" is page text glued onto a real address: keep the real one.
function gluedVariant(email, all) {
  const [local, domain] = email.split('@');
  return all.some((o) => {
    if (o === email) return false;
    const [ol, od] = o.split('@');
    return od === domain && ol.length >= 4 && local.length > ol.length && local.endsWith(ol);
  });
}

export function rankEmails(found, siteDomain, aliasDomains = []) {
  const seen = new Map();
  const all = [...new Set(found.map((f) => f?.email).filter(Boolean))];
  for (const f of found) {
    if (!f?.email || seen.has(f.email)) continue;
    if (gluedVariant(f.email, all)) continue;
    const c = classifyEmail(f.email, siteDomain, aliasDomains);
    if (c.role === 'blocked') continue;
    let score = c.score;
    if (f.via === 'mailto') score += 3;
    if (/contact/i.test(f.source_url || '')) score += 2;
    if (/privacy|terms|policies/i.test(f.source_url || '')) score -= 3;
    seen.set(f.email, { ...c, score, via: f.via, source_url: f.source_url });
  }
  return [...seen.values()].sort((a, b) => b.score - a.score).slice(0, 10);
}

// A contact worth stopping the crawl for: a marketing, personal or general inbox at the brand itself.
export function isGoodPrimary(e) {
  return Boolean(e && ['marketing', 'personal', 'general'].includes(e.role) && (e.sameDomain || e.freemail));
}

// Organisations sometimes publish addresses on a different domain from their website
// (artgallery.nsw.gov.au -> @ag.nsw.gov.au). Several distinct addresses at one domain
// on the organisation's own pages means it's theirs, not a partner's.
export function aliasDomainsOf(found, siteDomain) {
  const siteRoot = rootDomain(siteDomain);
  const byRoot = new Map();
  for (const f of found) {
    const d = String(f?.email || '').split('@')[1];
    const r = d && rootDomain(d);
    if (!r || r === siteRoot || /^(gmail|googlemail|outlook|hotmail|live|icloud|me|yahoo|bigpond|optusnet|iinet|proton|protonmail)\./.test(r)) continue;
    if (!byRoot.has(r)) byRoot.set(r, new Set());
    byRoot.get(r).add(f.email);
  }
  const out = [];
  for (const [r, set] of byRoot) {
    const institutional = /\.(gov|edu|org|asn)\.au$/.test(r);
    if (set.size >= 3 || (institutional && set.size >= 2)) out.push(r);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Vertical & lead type
// ---------------------------------------------------------------------------

function countTerms(text, terms) {
  const s = ` ${String(text || '').toLowerCase()} `;
  const hits = [];
  for (const t of terms) {
    const re = new RegExp(`(^|[^a-z])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`, 'i');
    if (re.test(s)) hits.push(t);
  }
  return hits;
}

export function classifyVertical(text, hint = null) {
  const scores = {};
  for (const [key, v] of Object.entries(VERTICALS)) {
    scores[key] = countTerms(text, v.keywords).length;
  }
  if (hint && scores[hint] !== undefined) scores[hint] += 2;
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [best, bestScore] = ranked[0];
  return { vertical: bestScore > 0 ? best : (hint || null), scores };
}

export function luxurySignals(text) {
  return {
    luxury: countTerms(text, LUXURY_TERMS),
    premium: countTerms(text, PREMIUM_TERMS),
    mass: countTerms(text, MASS_TERMS),
  };
}

export function median(nums) {
  const a = (nums || []).filter((n) => Number.isFinite(n) && n > 0).sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

// ---------------------------------------------------------------------------
// Quality score (0-100) with human-readable reasons
// ---------------------------------------------------------------------------

export function scoreLead(l) {
  const signals = [];
  let score = 0;
  const add = (pts, why) => { score += pts; if (why) signals.push(`${pts >= 0 ? '+' : ''}${pts} ${why}`); };

  // Contactability (35)
  const role = l.primaryEmail?.role;
  if (l.primaryEmail) {
    add(20, 'has a published email');
    const roleBonus = { marketing: 15, personal: 12, general: 8, sales: 4, support: 2, other: 4, third_party: 0 }[role] ?? 0;
    if (roleBonus) add(roleBonus, `${role} contact`);
  }

  // Sydney (20)
  if (l.sydney === 'high') add(20, 'HQ/studio verified in Sydney');
  else if (l.sydney === 'medium') add(10, 'Sydney location');

  const isCivic = l.vertical === 'gov_civic';
  if (isCivic) {
    // Civic relevance replaces the luxury block (30)
    if (/\.gov\.au$|\.nsw\.gov\.au$/.test(l.domain || '')) add(12, 'government domain');
    else if (/\.org\.au$|\.org$|\.art$|\.museum$/.test(l.domain || '')) add(8, 'institution domain');
    if (l.lux?.luxury?.length || /museum|gallery|festival|theatre|opera|library|council/i.test(`${l.name} ${l.category || ''}`)) add(10, 'cultural institution');
    if (role === 'marketing') add(8, 'comms/marketing inbox');
  } else {
    // Luxury & premium positioning (30)
    const thresholds = VERTICALS[l.vertical]?.price;
    if (thresholds && l.priceMedian) {
      if (l.priceMedian >= thresholds.luxury) add(15, `median price $${Math.round(l.priceMedian)}`);
      else if (l.priceMedian >= thresholds.premium) add(9, `median price $${Math.round(l.priceMedian)}`);
      else if (l.priceMedian < thresholds.premium * 0.5) add(-8, `low price point $${Math.round(l.priceMedian)}`);
    }
    if (l.priceLevel === 'PRICE_LEVEL_VERY_EXPENSIVE') add(8, 'very expensive (Google)');
    else if (l.priceLevel === 'PRICE_LEVEL_EXPENSIVE') add(6, 'expensive (Google)');
    const luxHits = l.lux?.luxury?.length || 0;
    const premHits = l.lux?.premium?.length || 0;
    if (luxHits) add(Math.min(9, luxHits * 3), `luxury language (${l.lux.luxury.slice(0, 3).join(', ')})`);
    else if (premHits) add(Math.min(5, premHits * 2), `premium language (${l.lux.premium.slice(0, 3).join(', ')})`);
    if (l.luxuryHouse) add(10, 'established luxury house');
    if (l.lux?.mass?.length) add(-10, `discount language (${l.lux.mass.slice(0, 2).join(', ')})`);
  }

  // Brand presence (15)
  if (l.instagram) add(5, 'Instagram');
  if (l.ratingCount >= 50 && l.rating >= 4.3) add(4, `${l.rating}★ from ${l.ratingCount} reviews`);
  if (l.productsCount >= 20) add(2, `${l.productsCount} products`);
  if (l.description) add(2, null);
  if (l.platform === 'salesforce_commerce') add(3, 'enterprise e-commerce');

  if (l.noSolicit) add(-30, 'site asks for no unsolicited email');

  score = Math.max(0, Math.min(100, Math.round(score)));

  let tier = 'mid';
  const thresholds = VERTICALS[l.vertical]?.price;
  if (l.luxuryHouse || l.priceLevel === 'PRICE_LEVEL_VERY_EXPENSIVE'
    || (thresholds && l.priceMedian >= thresholds.luxury) || (l.lux?.luxury?.length || 0) >= 3) tier = 'luxury';
  else if ((thresholds && l.priceMedian >= thresholds.premium) || l.priceLevel === 'PRICE_LEVEL_EXPENSIVE'
    || (l.lux?.luxury?.length || 0) >= 1 || (l.lux?.premium?.length || 0) >= 2) tier = 'premium';
  if (isCivic) tier = 'civic';

  return { score, tier, signals };
}
