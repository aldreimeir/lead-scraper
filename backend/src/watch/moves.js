// Appointments read from a sentence or a headline: "Jane Smith joins Zimmermann as marketing director", "Aesop
// appoints Jane Smith as global brand director", "Please welcome Jane Smith, our new Head of Marketing". Read from a
// brand's own news page (the monthly change check) and from trade press headlines (press.js). Pure functions.
//
// A name found here is used for timing (a new marketing lead is a reason to write now) and to know who to greet,
// never to find or guess an email address.

import { isKnownFirstName } from '../scraper/names.js';
import { titleWeight } from '../scraper/crawl/people.js';

// Every letter of a word in either case, so "Joins" and "joins" both match without the i flag (which would also
// make \p{Lu} match small letters).
const ci = (word) => word.split('').map((c) => (/[a-z]/i.test(c) ? `[${c.toUpperCase()}${c.toLowerCase()}]` : c)).join('');
const anyOf = (...words) => `(?:${words.map((w) => w.split(' ').map(ci).join('\\s+')).join('|')})`;

const CAP = String.raw`[\p{Lu}][\p{L}'’.\-]*`;
const NAME = String.raw`(${CAP}(?:\s+${CAP}){1,2})`;
const CO_WORD = String.raw`[\p{Lu}\d][\p{L}\d'’.&+\-]*`;
const COMPANY = String.raw`(${CO_WORD}(?:\s+(?:(?:&|and|of|de|x|×)\s+)?${CO_WORD}){0,4})`;

const JOINS = anyOf('has joined', 'joins', 'joined', 'moves to', 'moved to', 'returns to', 'heads to', 'lands at', 'signs on with');
const APPOINTED = anyOf('has been appointed', 'has been named', 'has been promoted to', 'is appointed', 'is named',
  'appointed', 'named', 'promoted to', 'confirmed as', 'tapped as', 'announced as');
const APPOINTS = anyOf('appoints', 'appointed', 'names', 'named', 'hires', 'hired', 'welcomes', 'welcomed', 'taps', 'tapped',
  'poaches', 'poached', 'promotes', 'promoted', 'recruits', 'recruited', 'elevates', 'elevated', 'announces', 'unveils');
const WELCOME = anyOf('please welcome', 'we welcome', 'welcome to', 'welcoming', 'welcome', 'introducing', 'meet', 'say hello to');

// The words a job title is made of. Reading stops at the first other word ("at", a name, a company).
const ROLE = new Set(['manager', 'director', 'head', 'chief', 'lead', 'officer', 'cmo', 'ceo', 'cco', 'cbo', 'coo', 'md', 'gm',
  'president', 'producer', 'coordinator', 'executive', 'vp', 'partner', 'editor', 'strategist', 'specialist', 'founder']);
const AREA = new Set(['marketing', 'brand', 'brands', 'content', 'social', 'media', 'digital', 'creative', 'communications',
  'communication', 'comms', 'pr', 'public', 'relations', 'influencer', 'partnerships', 'partnership', 'events', 'event',
  'e-commerce', 'ecommerce', 'online', 'retail', 'sales', 'commercial', 'product', 'design', 'customer', 'experience',
  'growth', 'strategy', 'business', 'operations', 'consumer', 'engagement', 'community', 'campaigns', 'talent']);
const MODIFIER = new Set(['global', 'regional', 'international', 'national', 'australian', 'australia', 'anz', 'apac', 'asia',
  'pacific', 'asia-pacific', 'oceania', 'group', 'senior', 'associate', 'deputy', 'interim', 'acting', 'new', 'its', 'their',
  'our', 'the', 'a', 'an', 'vice', 'country', 'general', 'managing', 'principal', 'joint', 'co', 'inaugural', 'first',
  'of', 'for', 'and', '&', '/', 'au', 'nz']);
const LEADING = new Set(['new', 'its', 'their', 'our', 'the', 'a', 'an', 'as', 'first', 'inaugural']);
const TRAILING = new Set(['of', 'for', 'and', '&', '/', 'the', 'its', 'their', 'our', 'a', 'an']);
const ROLE_RE = new RegExp(`\\b(${[...ROLE].join('|')})\\b`, 'i');

const MARKETING_RE = /\b(marketing|brands?|content|social|media|digital|creative|communications?|comms|pr|public relations|influencer|partnerships?|e-?commerce|online|campaigns?|community|engagement|talent|cmo|cbo|cco)\b/i;
const LEADER_RE = /\b(ceo|chief executive|managing director|md|general manager|gm|country (manager|director)|president|chief operating officer|coo)\b/i;

/** Whether a job title runs marketing, brand, content, social, PR or digital: the people who commission our work. */
export function isMarketingTitle(title) {
  const t = String(title || '');
  return MARKETING_RE.test(t) && (ROLE_RE.test(t) || titleWeight(t) > 0) && !/\b(assistant|intern|junior)\b/i.test(t);
}

/** Whether a job title runs the business (CEO, managing director, general manager, country manager). */
export function isLeaderTitle(title) {
  const t = String(title || '');
  return LEADER_RE.test(t) && !/\b(assistant|deputy|store|venue|restaurant|bar|kitchen|floor)\b/i.test(t);
}

/** 'marketing', 'leader' or null (a role that doesn't commission work, or isn't a role). */
export function roleKind(title) {
  if (isMarketingTitle(title)) return 'marketing';
  if (isLeaderTitle(title)) return 'leader';
  return null;
}

const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const titleCase = (s) => tidy(s).split(' ').map((w) => {
  const lw = w.toLowerCase();
  if (['of', 'for', 'and'].includes(lw)) return lw;
  if (['cmo', 'ceo', 'cco', 'cbo', 'coo', 'md', 'gm', 'vp', 'pr', 'anz', 'apac', 'au', 'nz'].includes(lw)) return lw.toUpperCase();
  return w.charAt(0).toUpperCase() + w.slice(1);
}).join(' ');

/**
 * The job title that starts at `from` in `text`: the longest run of title words that holds a role ("global brand
 * director", "head of marketing"). Returns { title, end } or null.
 */
function titleAt(text, from) {
  const re = /[\p{L}&/\-]+|\s+|,/gu;
  re.lastIndex = from;
  const words = [];
  let m;
  while ((m = re.exec(text)) && m.index === from) {
    from = re.lastIndex;
    if (/^\s+$/.test(m[0])) continue;
    const w = m[0].toLowerCase();
    if (w === ',') break;
    if (!(ROLE.has(w) || AREA.has(w) || MODIFIER.has(w))) break;
    words.push({ w: m[0], end: re.lastIndex });
  }
  while (words.length && LEADING.has(words[0].w.toLowerCase())) words.shift();
  while (words.length && TRAILING.has(words[words.length - 1].w.toLowerCase())) words.pop();
  if (!words.length || words.length > 8) return null;
  const title = words.map((x) => x.w).join(' ');
  if (!ROLE_RE.test(title)) return null;
  return { title: titleCase(title), end: words[words.length - 1].end };
}

const NOT_A_COMPANY = new Set(['us', 'the team', 'our team', 'we', 'she', 'he', 'they', 'the company', 'the brand', 'the business']);
const cleanCompany = (c) => {
  const s = tidy(c).replace(/[.,:;]+$/, '').replace(/^the\s+/i, '').replace(/[’']s$/, '');
  return s && !NOT_A_COMPANY.has(s.toLowerCase()) ? s : null;
};
// Headlines in Title Case ("Zimmermann Appoints Jane Smith As Global Marketing Director") put a capital on the
// little words after a name too: those aren't part of it.
const AFTER_NAME = new Set(['as', 'at', 'to', 'for', 'of', 'and', 'the', 'in', 'on', 'with', 'from', 'is', 'has', 'was',
  'will', 'joins', 'joined', 'named', 'appointed', 'new', 'its', 'our', 'their']);
const personName = (n) => {
  const words = tidy(n).split(' ');
  while (words.length > 2 && AFTER_NAME.has(words[words.length - 1].toLowerCase())) words.pop();
  return isKnownFirstName(words[0].toLowerCase()) ? words.join(' ') : null;
};
// The sentence around a match, for showing where a move was read.
const sentenceAround = (text, at, end) => {
  const start = Math.max(text.lastIndexOf('. ', at) + 1, at - 120, 0);
  let stop = text.indexOf('. ', end);
  if (stop < 0 || stop > end + 120) stop = Math.min(text.length, end + 120);
  return tidy(text.slice(start, stop + 1)).slice(0, 240);
};

const PATTERNS = [
  // "Jane Smith joins Zimmermann as marketing director"
  { re: new RegExp(String.raw`${NAME}\s+${JOINS}\s+${COMPANY}\s+${ci('as')}\s+`, 'gu'), name: 1, company: 2, tail: 'title' },
  // "Jane Smith has joined the team as our new head of brand"
  { re: new RegExp(String.raw`${NAME}\s+${JOINS}\s+(?:${anyOf('us', 'the team', 'our team')})\s+${ci('as')}\s+`, 'gu'), name: 1, tail: 'title' },
  // "Jane Smith has been appointed head of marketing at Aesop"
  { re: new RegExp(String.raw`${NAME},?\s+${APPOINTED}\s+(?:${ci('as')}\s+)?`, 'gu'), name: 1, tail: 'title_at_company' },
  // "Aesop appoints Jane Smith as global brand director"
  { re: new RegExp(String.raw`${COMPANY}\s+${APPOINTS}\s+(?:${ci('former')}\s+[\p{L}'’ ]{2,40}?\s+)?${NAME},?\s+(?:${ci('as')}\s+)?`, 'gu'), company: 1, name: 2, tail: 'title' },
  // "Aesop appoints new CMO Jane Smith"
  { re: new RegExp(String.raw`${COMPANY}\s+${APPOINTS}\s+`, 'gu'), company: 1, tail: 'title_then_name' },
  // "Please welcome Jane Smith, our new Head of Marketing" / "Welcome Jane Smith to the team as Head of Brand"
  { re: new RegExp(String.raw`${WELCOME}\s+${NAME}(?:,\s*|\s+${anyOf('to the team as', 'as')}\s+)(?:${anyOf('our new', 'our', 'the new', 'the')}\s+)?`, 'gu'), name: 1, tail: 'title' },
];

/**
 * The appointments in a text (a headline, or a page): [{ name, title, company (null when it's the page's own
 * brand), kind ('marketing' | 'leader' | null), evidence }], at most one per person.
 */
export function findMoves(text, { max = 10 } = {}) {
  const s = tidy(text).slice(0, 60_000);
  const out = [];
  for (const p of PATTERNS) {
    p.re.lastIndex = 0;
    let m;
    while ((m = p.re.exec(s)) && out.length < max) {
      const after = m.index + m[0].length;
      let name = p.name ? m[p.name] : null;
      let company = p.company ? m[p.company] : null;
      let found = titleAt(s, after);
      if (!found) continue;
      let end = found.end;
      if (p.tail === 'title_at_company') {
        const rest = new RegExp(String.raw`^\s*(?:,\s*)?(?:${anyOf('at', 'of', 'for', 'with')})\s+${COMPANY}`, 'u').exec(s.slice(end));
        if (!rest) continue;
        company = rest[1];
        end += rest[0].length;
      } else if (p.tail === 'title_then_name') {
        const rest = new RegExp(String.raw`^,?\s+${NAME}`, 'u').exec(s.slice(end));
        if (!rest) continue;
        name = rest[1];
        end += rest[0].length;
      }
      name = personName(name);
      if (!name) continue;
      if (p.company) {
        company = cleanCompany(company);
        if (!company) continue;
      } else if (company) {
        company = cleanCompany(company);
      }
      // A company that's really the start of the person's own name ("Jane Smith Joins ...") isn't one.
      if (company && name.toLowerCase().includes(company.toLowerCase())) continue;
      if (out.some((x) => x.name.toLowerCase() === name.toLowerCase())) continue;
      found = { ...found };
      out.push({ name, title: found.title, company: company || null, kind: roleKind(found.title), evidence: sentenceAround(s, m.index, end) });
    }
  }
  return out;
}
