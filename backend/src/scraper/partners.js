// Agencies and distributors: businesses that hire a production studio for someone else. A PR, talent, influencer
// or creative agency commissions shoots for its clients and creators; an Australian distributor runs the local
// marketing of the global brands it carries. Both are kept only when their own website names at least two luxury
// brands (PARTNER_BRANDS in taxonomy.js) as clients or as brands they carry. Pure functions, no database.
import { PARTNER_BRANDS } from './taxonomy.js';

export const PARTNER_TYPES = ['agency', 'distributor'];
export const isPartnerType = (t) => PARTNER_TYPES.includes(t);
/** The partner types a search asks for (its lead types); a search that leaves the types empty asks for none. */
export const partnerTypesOf = (job) => PARTNER_TYPES.filter((t) => (job?.lead_types || []).includes(t));
/** The fewest luxury brands a partner's own site must name to be kept. */
export const MIN_PARTNER_BRANDS = 2;

const strip = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');

// What an agency says about itself, and about who it works for.
const AGENCY_PHRASES = [
  /\b(?:pr|public relations|communications|comms|talent|influencer|creator|creative|brand|branding|marketing|advertising|social media|digital|events?|experiential|content|publicity) (?:agency|agencies|consultancy|consultants)\b/gi,
  /\btalent (?:management|agency|agents?|managers?|roster)\b/gi,
  /\b(?:influencer|creator) (?:marketing|management|campaigns?|partnerships?)\b/gi,
  /\bour (?:talent|roster|creators)\b/gi,
  /\bwe (?:represent|manage) (?:[a-z]+ ){0,2}(?:talent|creators|influencers|brands|clients)\b/gi,
  /\b(?:our clients|selected clients|client list|clients include|clients have included|brands we(?:'|’)?ve worked with|brands we work with)\b/gi,
  /\b(?:press|media) relations\b/gi,
];
// What a distributor says about itself.
const DISTRIBUTOR_PHRASES = [
  /\b(?:exclusive|official|sole|authori[sz]ed|leading|specialist|national) (?:australian |australasian |anz )?distributors?\b/gi,
  /\b(?:australian|australasian|anz) distributors? (?:of|for)\b/gi,
  /\bbrands we (?:distribute|represent|import)\b/gi,
  /\bimport(?:s|ing)? (?:and|&) distribut(?:e|es|ing|ion)\b/gi,
  /\bimporters? (?:and|&) distributors?\b/gi,
  /\bdistribution (?:agency|partner|company|business)\b/gi,
  /\b(?:brand portfolio|portfolio of (?:[a-z]+ ){0,2}brands)\b/gi,
  /\b(?:represent|distribute)s? (?:[a-z]+ ){0,3}brands? (?:in|across|throughout) (?:australia|new zealand)\b/gi,
];
const SELF_AGENCY_RE = /\b(agency|agencies|pr|public relations|communications|comms|publicity|talent|influencers?|creators?|consultancy)\b/i;
const SELF_DISTRIBUTOR_RE = /\b(distribut(?:or|ors|ion|ing|es)|importers?|imports|importing)\b/i;
// Other production studios and photographers aren't clients, unless they're also a PR or talent agency.
const STUDIO_RE = /\b(production (?:house|company|studio)|photographers?|photography studio|videographers?|film production|post[- ]production)\b/i;
const PR_OR_TALENT_RE = /\b(pr|public relations|talent|influencers?)\b/i;

function distinctHits(patterns, text) {
  const hits = new Set();
  for (const re of patterns) for (const m of text.matchAll(re)) hits.add(m[0].toLowerCase().replace(/\s+/g, ' '));
  return hits.size;
}

/**
 * 'agency', 'distributor' or null for a website. `self` is what the business calls itself (its name, page title and
 * description), `text` the words on its pages. A site counts as a partner when it says so in its own description and
 * on its pages; `hint` (the lead type a directory category or a search for partners expected) lowers the bar to
 * either one of the two.
 */
export function partnerKind({ hint = null, self = '', text = '' } = {}) {
  const me = strip(self);
  if (STUDIO_RE.test(me) && !PR_OR_TALENT_RE.test(me)) return null;
  const t = strip(text);
  const agency = distinctHits(AGENCY_PHRASES, t);
  const distributor = distinctHits(DISTRIBUTOR_PHRASES, t);
  const selfAgency = SELF_AGENCY_RE.test(me);
  const selfDistributor = SELF_DISTRIBUTOR_RE.test(me);
  const isAgency = selfAgency && agency >= 2;
  const isDistributor = selfDistributor && distributor >= 1;
  if (isAgency && isDistributor) return distributor >= agency ? 'distributor' : 'agency';
  if (isAgency) return 'agency';
  if (isDistributor) return 'distributor';
  if (hint === 'agency' && (agency >= 1 || selfAgency)) return 'agency';
  if (hint === 'distributor' && (distributor >= 1 || selfDistributor)) return 'distributor';
  return null;
}

// ---- Luxury brands named on a site.
const JOINER = "[\\s\\-'’.]*(?:(?:&|\\+|and)[\\s\\-'’.]*)?";
const WORD_RE = /[\p{L}\p{N}]+/gu;
const BRANDS = Object.entries(PARTNER_BRANDS).flatMap(([sector, names]) => names.map((name) => {
  // Words only: "&", "+" and "and" between them are interchangeable ("Camilla & Marc", "Tiffany and Co.").
  const words = strip(name).toLowerCase().match(WORD_RE).filter((w) => w !== 'and');
  return {
    name,
    sector,
    first: words[0],
    re: new RegExp(`(?<![\\p{L}\\p{N}])${words.join(JOINER)}(?![\\p{L}\\p{N}])`, 'giu'),
  };
}));
const capitalised = (w) => /^[\p{Lu}\p{N}]/u.test(w);

/**
 * The luxury brands a site names: { name, sector } each, once. In running text a name counts only written with
 * capitals ("Creed", "The Row", not "our creed" or "the row below"); image descriptions (a wall of client logos)
 * count in any case. `own` is the business's own name: a brand never counts for itself.
 */
export function namedBrands({ text = '', alts = [], own = '' } = {}) {
  const body = strip(text);
  const labels = strip(alts.join(' | '));
  const words = new Set([...`${body} ${labels}`.toLowerCase().matchAll(WORD_RE)].map((m) => m[0]));
  const ownKey = strip(own).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const found = [];
  const seen = new Set();
  for (const b of BRANDS) {
    if (!words.has(b.first) || seen.has(b.name)) continue;
    const key = strip(b.name).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    if (ownKey && ownKey.includes(key)) continue;
    let hit = false;
    for (const m of body.matchAll(b.re)) {
      const parts = m[0].match(WORD_RE);
      if (capitalised(parts[0]) && capitalised(parts[parts.length - 1])) { hit = true; break; }
    }
    if (!hit) { b.re.lastIndex = 0; hit = b.re.test(labels); b.re.lastIndex = 0; }
    if (hit) {
      seen.add(b.name);
      found.push({ name: b.name, sector: b.sector });
    }
  }
  return found;
}

// ---- "Distributed in Australia by X" on a brand's own pages: X is a distributor worth a look.
const DIST_LINE_RE = /\b(?:(?:exclusively |officially |proudly )?distributed (?:exclusively |solely |officially )?(?:in|throughout|across|within) (?:australia|anz|australasia)(?: (?:and|&) new zealand)?(?: exclusively)? by|(?:sole |exclusive |official )?(?:australian|australasian|anz) distribut(?:or|ors|ion)(?: partner)?(?: is| are)?\s*[:\-–—])\s*/gi;
const JOINER_WORDS = new Set(['&', 'and', 'of', 'the', 'de', 'du', 'des', 'la', 'le']);
const NAME_WORD_RE = /^[\p{Lu}\p{N}][\p{L}\p{N}'’&+-]*$/u;

// The capitalised words that follow a distributor line: "Luxe Brands Pty Ltd", "Scent Co." (a word ending in a
// full stop ends the name, and so does a comma or a number).
function nameAfter(text) {
  const words = [];
  for (const raw of String(text).trim().split(/\s+/).slice(0, 8)) {
    const stop = /[.,;:!?)]$/.test(raw);
    const w = raw.replace(/[,;:!?)]+$/, '');
    const bare = w.replace(/\.$/, '');
    if (JOINER_WORDS.has(bare.toLowerCase()) && words.length) { words.push(bare); continue; }
    if (!NAME_WORD_RE.test(bare) || /^\d+$/.test(bare)) break;
    words.push(w.endsWith('.') && bare.length <= 3 ? w : bare);
    if (stop || words.length >= 6) break;
  }
  while (words.length && JOINER_WORDS.has(words[words.length - 1].toLowerCase())) words.pop();
  // "Pty Ltd" and the like help nobody find the website.
  return words.join(' ').replace(/(?:\s+(?:pty|ltd|limited|inc|p\/l)\.?)+$/i, '').replace(/\.$/, '');
}
const NOT_A_NAME = new Set(['us', 'our', 'the', 'please', 'contact', 'email', 'phone', 'visit', 'click', 'here', 'australia', 'new zealand']);
const slug = (s) => strip(s).toLowerCase().replace(/&/g, 'and').replace(/\b(pty|ltd|limited|australia|group|the)\b/g, '').replace(/[^a-z0-9]+/g, '');

/**
 * Distributors a brand's pages name: [{ name, website (from a link beside it, or null), source_url }], at most 3.
 * `pages` are extracted pages ({ url, text, links }); `host` is the brand's own host (its links don't count).
 */
export function distributorLines(pages = [], host = '') {
  const own = String(host || '').replace(/^www\./, '').toLowerCase();
  const out = [];
  const seen = new Set();
  for (const p of pages) {
    const text = String(p?.text || '');
    for (const m of text.matchAll(DIST_LINE_RE)) {
      if (out.length >= 3) return out;
      const after = text.slice(m.index + m[0].length, m.index + m[0].length + 90);
      const name = nameAfter(after);
      const key = slug(name);
      if (name.length < 3 || name.length > 60 || key.length < 3 || NOT_A_NAME.has(name.toLowerCase()) || seen.has(key)) continue;
      seen.add(key);
      let website = null;
      for (const l of p.links || []) {
        let u;
        try { u = new URL(l.href); } catch { continue; }
        const h = u.host.replace(/^www\./, '').toLowerCase();
        if (!h || !/^https?:$/.test(u.protocol) || h === own || h.endsWith(`.${own}`)) continue;
        const label = h.split('.')[0].replace(/[^a-z0-9]/g, '');
        if (slug(l.text || l.title || '') === key || (label.length >= 4 && (label === key || label.startsWith(key) || key.startsWith(label)))) {
          website = `${u.protocol}//${u.host}/`;
          break;
        }
      }
      out.push({ name, website, source_url: p.url || null });
    }
  }
  return out;
}
