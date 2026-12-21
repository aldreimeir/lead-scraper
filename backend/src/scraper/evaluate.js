// Decides whether one crawled website is a lead worth keeping, and builds the lead record.
import { describePerson } from './crawl/people.js';
import { VERTICALS } from './taxonomy.js';
import { assessSydney, canonicalSuburb } from './sydney.js';
import { classifyVertical, luxurySignals, scoreLead } from './score.js';
import { isLuxuryHouse, isMassMarket, rootDomain } from './filters.js';
import { sectorMismatch, VENUE_SECTORS, isWineBar } from './sector-rules.js';
import { isPartnerType, partnerTypesOf, MIN_PARTNER_BRANDS } from './partners.js';
import { verifyEmail } from '../email/verify.js';
import { cleanCompanyName } from '../utils/text.js';

const CONCEPT_TEXT_RE = /\b(concept store|multi-?brand|curated (selection|edit|mix) of|brands we (stock|carry)|our brands|designers we stock|stockist of|independent designers from|shop by designer|shop by brand)\b/i;

export class Rejection extends Error {
  // `data` is remembered with the rejection so later searches can tell whether it still applies.
  constructor(reason, detail, data = null) {
    super(detail || reason);
    this.reason = reason;
    this.detail = detail || null;
    this.data = data;
  }
}

function leadTypeFor({ vertical, domain, name, crawl, candidate, text }) {
  if (vertical === 'gov_civic') return 'civic';
  if (isLuxuryHouse({ domain, name })) return 'luxury_house';
  // Hotels, clubs, galleries, marinas, car showrooms and wine bars are places to visit, not product brands.
  if (VENUE_SECTORS.has(vertical)) return 'venue';
  if (vertical === 'wine' && isWineBar(`${name} ${candidate.category || ''} ${candidate.maps?.category || ''}`)) return 'venue';
  if (crawl.multiBrand) return 'concept_store';
  if (candidate.leadTypeHint === 'concept_store' && CONCEPT_TEXT_RE.test(text)) return 'concept_store';
  if (CONCEPT_TEXT_RE.test(text) && (crawl.topVendors?.length || 0) >= 3) return 'concept_store';
  return 'indie_brand';
}

/**
 * Throws Rejection when the site doesn't qualify. `opts`:
 *  job (verticals, lead_types, min_score, require_email, strict_hq, refresh_only), suppressed(email) -> bool,
 *  skipNoSolicit, checkMx
 */
export async function evaluateCrawl(candidate, crawl, opts) {
  const { job } = opts;
  const domain = rootDomain(crawl.domain);
  if (isMassMarket(crawl.domain)) throw new Rejection('mass_market');

  const text = `${crawl.classifyText} ${candidate.maps?.category || ''} ${candidate.category || ''}`;
  const name = cleanCompanyName(
    (['google_places', 'serpapi_maps', 'osm', 'overture', 'starter'].includes(candidate.source) && candidate.name) || crawl.name || candidate.name || domain,
  );

  // ---- Agencies and distributors (partners.js): they work for brands rather than being one. A search that asks for
  // them judges a site that reads as one as a partner: its sectors are the ones its site talks about and the ones of
  // the luxury brands it names. Any other search judges it as a business in its own right, as before.
  const luxuryHouse = isLuxuryHouse({ domain: crawl.domain, name });
  const reading = !luxuryHouse && isPartnerType(crawl.partner) ? crawl.partner : null;
  const partner = reading && partnerTypesOf(job).includes(reading) ? reading : null;
  // What a rejection depends on: a search that judges the site the other way checks it again (cache-rules.js).
  const reject = (reason, detail, data) => new Rejection(reason, detail, reading ? { ...(data || {}), partner: reading, as: partner } : data);
  // An agency is never a brand: a search that doesn't ask for agencies leaves it out. (A distributor can be a business
  // in its own right, like a wine merchant that imports.)
  if (reading === 'agency' && !partner) throw reject('off_type', 'classified as agency', { leadType: 'agency' });
  const clients = partner ? (crawl.namedBrands || []) : [];
  const clientSectors = {};
  for (const c of clients) clientSectors[c.sector] = (clientSectors[c.sector] || 0) + 1;

  // ---- Vertical: what the site is actually about (the search that found it is only a hint).
  // The site's best match comes first when the search wants it, then the other wanted sectors its
  // words fit; each must also pass that sector's rules (no bottle shops, pubs or mainstream dealers).
  // A partner isn't the business those rules are about (a wine distributor isn't a bottle shop).
  const { vertical: guessed, scores } = classifyVertical(text, candidate.vertical);
  const raw = (v) => (scores[v] || 0) - (v === candidate.vertical ? 2 : 0) + (clientSectors[v] || 0);
  const allowed = job.verticals?.length ? job.verticals : Object.keys(VERTICALS);
  const lenient = candidate.seededSydney || candidate.source === 'manual';
  let options = allowed.filter((v) => raw(v) >= 1).sort((a, b) => raw(b) - raw(a));
  if (allowed.includes(guessed) && !partner) options = [guessed, ...options.filter((v) => v !== guessed)];
  let vertical = null;
  let mismatch = null;
  for (const v of options) {
    if (raw(v) < 1 && !lenient) continue;
    const why = partner ? null : sectorMismatch(v, { name, domain: crawl.domain, text });
    if (why) { mismatch = mismatch || why; continue; }
    vertical = v;
    break;
  }
  if (!vertical) {
    let detail = mismatch;
    if (!detail) detail = allowed.includes(guessed) ? 'no sign of the selected sectors on the site' : `looks like ${VERTICALS[guessed]?.label || 'something else'}`;
    throw reject('off_vertical', detail, { verticals: allowed });
  }

  // ---- Luxury / mass-market positioning
  const lux = luxurySignals(text);
  if (lux.mass.length >= 2 && !lux.luxury.length && !luxuryHouse) throw reject('mass_market', `discount language: ${lux.mass.slice(0, 2).join(', ')}`);

  // ---- Sydney: must be somewhere we can meet them.
  const maps = candidate.maps || null;
  const syd = assessSydney({
    shopifyMeta: crawl.shopify?.meta,
    structuredAddresses: crawl.structuredAddresses,
    textAddresses: crawl.textAddresses,
    storeAddresses: crawl.storeAddresses,
    statement: crawl.statement,
    otherCity: crawl.otherCity,
    ignoreOtherCity: luxuryHouse,
    sydneyPhone: crawl.sydneyPhone || /^\(02\) [789]/.test(maps?.phone || ''),
    sydneyMentions: crawl.sydneyMentions,
    mapsInSydney: Boolean(maps?.inSydney),
    mapsAddress: maps?.address,
    mapsSuburb: maps?.suburb ? canonicalSuburb(maps.suburb) || maps.suburb : null,
    mapsPostcode: maps?.postcode,
    seededSydney: candidate.seededSydney,
  });
  if (syd.confidence === 'low') throw reject('not_sydney', syd.evidence.find((e) => /outside|Says/.test(e)) || 'no Sydney address, studio or store found');
  if (job.strict_hq && syd.confidence !== 'high') throw reject('not_sydney_hq', 'Sydney presence but no head office/studio evidence');

  // ---- Lead type
  const leadType = partner || leadTypeFor({ vertical, domain: crawl.domain, name, crawl, candidate, text });
  if (job.lead_types?.length && !job.lead_types.includes(leadType)) {
    // Civic organisations come from the Government & civic sector, and venues from the venue sectors
    // the search picked: don't drop them for a type filter meant for brands.
    const exempt = (leadType === 'civic' && allowed.includes('gov_civic')) || leadType === 'venue';
    if (!exempt) throw reject('off_type', `classified as ${leadType.replace('_', ' ')}`, { leadType });
  }

  // ---- An agency or distributor is kept only when its own site names luxury clients, or brands it carries.
  if (partner && clients.length < MIN_PARTNER_BRANDS) {
    throw reject('no_luxury_clients', clients.length ? `names only ${clients[0].name}` : 'names no luxury brands', { leadType: partner });
  }

  // ---- Spam Act: published "no unsolicited email" notices withdraw inferred consent.
  if (crawl.noSolicit && opts.skipNoSolicit) throw reject('no_solicit', crawl.noSolicit.slice(0, 120));

  // ---- Contact email: best-ranked address at the brand that isn't suppressed and accepts mail.
  let primary = null;
  let suppressedHit = false;
  for (const e of crawl.emails) {
    if (e.role === 'third_party') continue;
    if (opts.suppressed?.(e.email)) { suppressedHit = true; continue; }
    let status = 'unchecked';
    if (opts.checkMx !== false) {
      // eslint-disable-next-line no-await-in-loop
      const v = await verifyEmail(e.email);
      if (v.status === 'invalid' || v.status === 'no_mx') continue;
      status = v.status === 'ok' ? 'mx_ok' : 'unchecked';
    }
    primary = { ...e, status };
    break;
  }
  if (!primary && job.require_email !== false) {
    throw reject(suppressedHit ? 'suppressed' : 'no_email', crawl.contactFormUrl ? 'contact form only' : 'no public email');
  }

  const scored = scoreLead({
    primaryEmail: primary,
    sydney: syd.confidence,
    vertical,
    domain: crawl.domain,
    name,
    category: maps?.category || candidate.category,
    priceMedian: crawl.priceMedian,
    priceLevel: maps?.priceLevel,
    lux,
    luxuryHouse,
    instagram: crawl.socials?.instagram,
    rating: maps?.rating,
    ratingCount: maps?.ratingCount,
    productsCount: crawl.productsCount,
    description: crawl.description,
    platform: crawl.platform,
    noSolicit: Boolean(crawl.noSolicit),
    keyPerson: crawl.people?.[0] || null,
    whyNow: crawl.whyNow,
    luxuryClients: clients.map((c) => c.name),
  });
  if (scored.score < (job.min_score ?? 0)) throw reject('low_score', `score ${scored.score} < ${job.min_score}`, { score: scored.score });

  // ---- "Only brands due for a refresh": keep only sites showing it's time for new branding.
  const whyNow = Array.isArray(crawl.whyNow) ? crawl.whyNow : [];
  if (job.refresh_only && !whyNow.length) throw reject('no_refresh_sign', 'no sign it is due for a brand refresh');

  const phone = maps?.phone || crawl.phones.find((p) => /^\(02\)/.test(p)) || crawl.phones[0] || null;
  const hqAddress = crawl.structuredAddresses?.[0] || crawl.textAddresses?.[0] || null;
  const address = maps?.address
    || (hqAddress ? (hqAddress.raw || [hqAddress.street, hqAddress.suburb, hqAddress.state, hqAddress.postcode].filter(Boolean).join(', ')) : null);

  return {
    company: name,
    domain,
    website_url: crawl.url,
    contact_url: crawl.contactUrl,
    contact_form_url: crawl.contactFormUrl,
    vertical,
    lead_type: leadType,
    category: maps?.category || candidate.category || VERTICALS[vertical]?.label || null,
    description: crawl.description || null,
    email: primary?.email || null,
    email_role: primary?.role || null,
    email_source_url: primary?.source_url || null,
    email_status: primary?.status || null,
    emails: crawl.emails.slice(0, 8).map((e) => ({ email: e.email, role: e.role, source_url: e.source_url })),
    // The inbox owner when the address is personal (with their title if the site names them),
    // otherwise the most senior person the site names. first_name stays the inbox owner's only.
    contact_name: describePerson(primary?.person) || primary?.contactName || describePerson(crawl.people?.[0]) || null,
    first_name: primary?.firstName || null,
    phone,
    address,
    suburb: syd.suburb || maps?.suburb || null,
    postcode: syd.postcode || maps?.postcode || null,
    state: 'NSW',
    city: 'Sydney',
    lat: Number.isFinite(maps?.lat) ? maps.lat : null,
    lng: Number.isFinite(maps?.lng) ? maps.lng : null,
    sydney_confidence: syd.confidence,
    sydney_evidence: syd.evidence.join('; '),
    instagram: crawl.socials?.instagram || null,
    linkedin: crawl.socials?.linkedin || null,
    tiktok: crawl.socials?.tiktok || null,
    facebook: crawl.socials?.facebook || null,
    platform: crawl.platform || null,
    abn: crawl.abn || null,
    // A concept store's labels, an agency's luxury clients or a distributor's luxury brands.
    vendors: partner ? clients.map((c) => c.name).slice(0, 8) : (crawl.topVendors || []),
    price_median: crawl.priceMedian ? Math.round(crawl.priceMedian) : null,
    price_level: maps?.priceLevel || null,
    rating: maps?.rating ?? null,
    rating_count: maps?.ratingCount ?? null,
    products_count: crawl.productsCount || null,
    quality_score: scored.score,
    tier: scored.tier,
    signals: scored.signals,
    why_now: whyNow,
    no_solicit: Boolean(crawl.noSolicit),
    no_solicit_evidence: crawl.noSolicit || null,
    source: candidate.source,
    source_url: candidate.sourceUrl || null,
  };
}

export const LEAD_COLUMNS = [
  'company', 'domain', 'website_url', 'contact_url', 'contact_form_url', 'vertical', 'lead_type', 'category',
  'description', 'email', 'email_role', 'email_source_url', 'email_status', 'emails', 'contact_name', 'first_name',
  'phone', 'address', 'suburb', 'postcode', 'state', 'city', 'lat', 'lng', 'sydney_confidence', 'sydney_evidence',
  'instagram', 'linkedin', 'tiktok', 'facebook', 'platform', 'abn', 'vendors', 'price_median', 'price_level',
  'rating', 'rating_count', 'products_count', 'quality_score', 'tier', 'signals', 'why_now', 'no_solicit',
  'no_solicit_evidence', 'source', 'source_url', 'scrape_job_id',
];

/** Inserts a lead; returns its id, or null if another lead already has this domain. */
export async function insertLead(db, lead) {
  const cols = LEAD_COLUMNS.filter((c) => lead[c] !== undefined);
  const vals = cols.map((c) => (['emails', 'signals', 'why_now'].includes(c) ? JSON.stringify(lead[c] ?? []) : lead[c]));
  const { rows } = await db.query(
    `INSERT INTO leads (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})
     ON CONFLICT (domain) WHERE domain IS NOT NULL DO NOTHING RETURNING id`,
    vals,
  );
  return rows[0]?.id || null;
}
