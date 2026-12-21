// The people behind a brand: founders, owners, creative and marketing directors. Read from
// JSON-LD and from phrases such as "founded by Jane Smith", "Jane Smith, Founder" or
// "Founder & Creative Director Jane Smith".
//
// A name found here becomes the lead's contact ("Jane Smith, Founder"). Greetings are separate:
// {{first_name}} is only filled when the email address belongs to that person (jane@brand.com),
// so a generic inbox still gets "Hi there" unless you choose otherwise.
import { isKnownFirstName } from '../names.js';

// Job titles worth naming, longest phrases first. Weight orders who to name when a site
// lists several people: the founder or owner, then creative and marketing leads, then the people who
// commission content day to day (content, social, influencer, digital, PR and events). A producer title is
// only read away from a shoot's credits (`credit`), where the producer worked on the shoot, not at the brand.
const ROLES = [
  ['chief executive officer', 'CEO', 88],
  ['chief marketing officer', 'Chief Marketing Officer', 92],
  ['chief brand officer', 'Chief Brand Officer', 92],
  ['chief creative officer', 'Chief Creative Officer', 92],
  ['cmo', 'CMO', 92],
  ['head of content', 'Head of Content', 88],
  ['content director', 'Content Director', 88],
  ['content manager', 'Content Manager', 82],
  ['content lead', 'Content Lead', 82],
  ['content producer', 'Content Producer', 74, { credit: true }],
  ['creative producer', 'Creative Producer', 76, { credit: true }],
  ['head of social media', 'Head of Social Media', 84],
  ['head of social', 'Head of Social', 84],
  ['social media manager', 'Social Media Manager', 80],
  ['social media lead', 'Social Media Lead', 78],
  ['social media coordinator', 'Social Media Coordinator', 64],
  ['head of influencer marketing', 'Head of Influencer Marketing', 86],
  ['head of influencer', 'Head of Influencer', 86],
  ['influencer marketing manager', 'Influencer Marketing Manager', 84],
  ['influencer manager', 'Influencer Manager', 82],
  ['head of digital marketing', 'Head of Digital Marketing', 86],
  ['head of digital', 'Head of Digital', 84],
  ['digital director', 'Digital Director', 84],
  ['digital marketing manager', 'Digital Marketing Manager', 82],
  ['digital manager', 'Digital Manager', 76],
  ['head of ecommerce', 'Head of E-commerce', 80],
  ['head of e-commerce', 'Head of E-commerce', 80],
  ['ecommerce manager', 'E-commerce Manager', 74],
  ['e-commerce manager', 'E-commerce Manager', 74],
  ['online store manager', 'Online Store Manager', 72],
  ['online manager', 'Online Manager', 72],
  ['head of pr', 'Head of PR', 86],
  ['pr director', 'PR Director', 86],
  ['pr lead', 'PR Lead', 80],
  ['head of comms', 'Head of Communications', 86],
  ['comms manager', 'Communications Manager', 82],
  ['communications lead', 'Communications Lead', 80],
  // At agencies: the people who look after clients and creators, and commission the shoots.
  ['head of talent', 'Head of Talent', 86],
  ['talent director', 'Talent Director', 86],
  ['talent manager', 'Talent Manager', 82],
  ['talent agent', 'Talent Agent', 80],
  ['group account director', 'Group Account Director', 86],
  ['account director', 'Account Director', 84],
  ['client director', 'Client Director', 84],
  ['client services director', 'Client Services Director', 84],
  ['account manager', 'Account Manager', 76],
  ['senior publicist', 'Senior Publicist', 78],
  ['publicist', 'Publicist', 74],
  ['agency director', 'Agency Director', 86],
  ['executive producer', 'Executive Producer', 80, { credit: true }],
  ['head of production', 'Head of Production', 80],
  ['head of events', 'Head of Events', 78],
  ['events manager', 'Events Manager', 72],
  ['event manager', 'Events Manager', 72],
  ['marketing lead', 'Marketing Lead', 84],
  ['brand lead', 'Brand Lead', 84],
  ['creative lead', 'Creative Lead', 82],
  ['partnerships director', 'Partnerships Director', 84],
  ['partnerships lead', 'Partnerships Lead', 78],
  ['marketing executive', 'Marketing Executive', 70],
  ['marketing coordinator', 'Marketing Coordinator', 68],
  ['director of marketing', 'Marketing Director', 90],
  ['head of marketing', 'Head of Marketing', 90],
  ['head of brand', 'Head of Brand', 90],
  ['head of communications', 'Head of Communications', 86],
  ['head of partnerships', 'Head of Partnerships', 84],
  ['head of creative', 'Head of Creative', 88],
  ['co founder', 'Co-founder', 100],
  ['founding director', 'Founding Director', 100],
  ['founding partner', 'Founding Partner', 98],
  ['creative director', 'Creative Director', 92],
  ['artistic director', 'Artistic Director', 90],
  ['managing director', 'Managing Director', 88],
  ['chief executive', 'CEO', 88],
  ['marketing director', 'Marketing Director', 90],
  ['brand director', 'Brand Director', 90],
  ['marketing manager', 'Marketing Manager', 86],
  ['brand manager', 'Brand Manager', 84],
  ['communications director', 'Communications Director', 86],
  ['communications manager', 'Communications Manager', 82],
  ['partnerships manager', 'Partnerships Manager', 80],
  ['pr manager', 'PR Manager', 80],
  ['executive director', 'Executive Director', 84],
  ['general manager', 'General Manager', 80],
  ['design director', 'Design Director', 82],
  ['head designer', 'Head Designer', 75],
  ['lead designer', 'Lead Designer', 70],
  ['co-founder', 'Co-founder', 100],
  ['co-founders', 'Co-founder', 100],
  ['cofounder', 'Co-founder', 100],
  ['founder', 'Founder', 100],
  ['founders', 'Founder', 100],
  ['owner', 'Owner', 95],
  ['co-owner', 'Co-owner', 95],
  ['proprietor', 'Owner', 95],
  ['ceo', 'CEO', 88],
  ['director', 'Director', 70],
  ['designer', 'Designer', 55],
  ['perfumer', 'Perfumer', 55],
  ['curator', 'Curator', 50],
].map(([phrase, title, weight, opts = {}]) => ({ words: phrase.split(' '), title, weight, credit: Boolean(opts.credit) }))
  .sort((a, b) => b.words.length - a.words.length);

const ROLE_WORDS = new Set(ROLES.flatMap((r) => r.words).filter((w) => !['of', 'head', 'lead', 'general', 'brand', 'design'].includes(w)));

// A title preceded by one of these isn't the brand's own decision-maker ("web designer",
// "former director", "the late founder", "art director" on a photo shoot).
const NOT_THEIR_ROLE = new Set(['web', 'website', 'site', 'graphic', 'interior', 'lighting', 'sound', 'costume', 'set', 'production',
  'photo', 'hair', 'makeup', 'make-up', 'art', 'film', 'casting', 'music', 'technical', 'finance', 'financial', 'legal', 'it',
  'operations', 'hr', 'assistant', 'associate', 'junior', 'former', 'ex', 'late', 'past', 'previous', 'acting', 'interim', 'deputy',
  'board', 'non-executive', 'store', 'program', 'programs', 'education', 'learning']);

// Departments that share one job title ("Marketing & Communications Manager", "Sales and Marketing Manager",
// "Marketing, PR & Events Manager"): the title starts at the first of them, and the name comes before that.
const DEPARTMENTS = new Map([['marketing', 'Marketing'], ['brand', 'Brand'], ['content', 'Content'], ['digital', 'Digital'],
  ['social', 'Social'], ['media', 'Media'], ['communications', 'Communications'], ['comms', 'Comms'], ['pr', 'PR'],
  ['events', 'Events'], ['event', 'Event'], ['partnerships', 'Partnerships'], ['creative', 'Creative'], ['design', 'Design'],
  ['ecommerce', 'E-commerce'], ['e-commerce', 'E-commerce'], ['influencer', 'Influencer'], ['sales', 'Sales'], ['talent', 'Talent']]);
const JOINERS = new Set(['&', 'and', '/']);

// Words around a shoot's credits ("Photographer Tom Lee, Stylist Ana Ng, Creative Producer Sam Wu").
const CREDIT_WORDS = new Set(['photographer', 'photography', 'photographed', 'stylist', 'styling', 'styled', 'videographer',
  'cinematographer', 'cinematography', 'dop', 'hmua', 'retoucher', 'retouching', 'model', 'models', 'casting', 'credits',
  'filmed', 'shot']);

// Capitalised words found next to job titles on websites that are never part of a name.
const NOT_NAME = new Set(`
about academy account accessories act ages agency all also and annual apply arcade archive art arts artist atelier
australia australian autumn avenue award awards bag bags bar bay beach beauty best bespoke blog board book books
boutique boutiques brand brands bridal by cafe call card care career careers cart centre center chair chairman chief
city click club co collection collections college colour company contact cosmetics council couture creative creatives
culture customer daily day department design designer designs digital director directors discover double east edit
edition editor editorial email en enquire enquiries est established event events executive explore fall fashion
festival find first follow for foundation founded founder founders fragrance free friday from gallery general get
gift global gold government group hair head her here hills his history holdings home hotel house how in inc instagram
institute international introducing its jewellery jewelry join journal label lane latest learn limited london ltd
luxury made magazine maison make makeup manager marketing media meet melbourne member menu message men minister
ministry monday month more museum my national new news newsletter next north nsw now of office officer official on
online only opening opera order our out paddington parfum parfums partner partners people perfume perfumer photo
photography pr pre press principal privacy prize program pty read ready resort retail road rd room sale says school
search season see senior series shipping shop shopping sign skin skincare sky so social society south spring st
state stockists store stores story street studio studios style sunday surry sydney team terms the their this
thursday to today top tour trust tuesday uk university us usa view visit vogue wales was we wednesday week west who
winter with women world year your january february march august september october november december
kids wear womenswear menswear clothing dress dresses shoe shoes boots handbags watches eyewear swimwear knitwear denim
leather gowns wedding outlet items pieces goods homewares furniture lighting objects decor candles scents fragrances
sponsor sponsors supporter supporters patron patrons circle club members program artists exhibition exhibitions
`.split(/\s+/).filter(Boolean));

const PARTICLES = new Set(['van', 'von', 'de', 'der', 'den', 'da', 'di', 'del', 'della', 'du', 'la', 'le', 'dos', 'das']);
const HONORIFICS = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'prof', 'professor', 'sir', 'dame', 'madame', 'mme', 'monsieur']);
const BOUNDARY = new Set(['.', '!', '?', ';', '(', ')']);
const SEP = new Set([',', ':', '|', '·', '•', '–', '—', '-', '/', '+']);
const FWD_LINK = new Set(['and', '&', 'our', 'the']);
const BACK_LINK = new Set(['our', 'the', 'and', '&', 'is', 'as', 'her', 'his', 'their', 'its', 'a', 'now', 'also', 'was']);
const LIST_LINK = new Set(['and', '&', ',']);

// "Jane", "Jean-Paul", "McQueen", "O'Brien", "Zoë", or all-caps "JANE".
const TITLE_WORD = /^(?:\p{Lu}\p{Ll}+(?:-\p{Lu}\p{Ll}+)*|Ma?c\p{Lu}\p{Ll}+|\p{Lu}['’]\p{Lu}\p{Ll}+)$/u;
const CAPS_WORD = /^\p{Lu}{2,}(?:[-'’]\p{Lu}{2,})*$/u;

function tokenize(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/[\p{L}][\p{L}\p{M}'’-]*|\d+|[.,;:!?|·•–—&()/+-]/gu)) {
    let raw = m[0].normalize('NFC');
    let possessive = false;
    if (/['’]s$/i.test(raw) && raw.length > 3) { raw = raw.slice(0, -2); possessive = true; }
    raw = raw.replace(/['’-]+$/, '');
    if (!raw) continue;
    out.push({ raw, lower: raw.toLowerCase(), possessive });
  }
  return out;
}

function isNameToken(t) {
  if (!t || NOT_NAME.has(t.lower) || ROLE_WORDS.has(t.lower) || HONORIFICS.has(t.lower)) return false;
  return TITLE_WORD.test(t.raw) || CAPS_WORD.test(t.raw);
}

/** The job title starting at token i, if any: { title, weight, length }. */
function roleAt(tokens, i) {
  for (const r of ROLES) {
    if (r.words.every((w, k) => tokens[i + k]?.lower === w)) return { title: r.title, weight: r.weight, length: r.words.length, credit: r.credit };
  }
  return null;
}

/**
 * Where a title that begins with a department really starts: "Marketing & Communications Manager" starts at
 * "Marketing", not at "Communications Manager". Returns that index and the title in full.
 */
function titleStart(tokens, i, role) {
  const depts = [];
  let s = i;
  if (DEPARTMENTS.has(tokens[i]?.lower)) {
    while (depts.length < 3) {
      const joiner = tokens[s - 1];
      const dept = tokens[s - 2];
      if (!joiner || !dept || !DEPARTMENTS.has(dept.lower) || dept.possessive) break;
      if (!JOINERS.has(joiner.lower) && !(joiner.raw === ',' && depts.length)) break;
      depts.unshift(DEPARTMENTS.get(dept.lower));
      s -= 2;
    }
  }
  return depts.length ? { start: s, title: `${depts.join(', ')} & ${role.title}` } : { start: i, title: role.title };
}

function titleCase(word) {
  return word.toLowerCase().replace(/(^|[-'’])(\p{Ll})/gu, (_, sep, ch) => sep + ch.toUpperCase());
}

/**
 * Turns a run of name tokens into "Jane Smith", or null if it doesn't look like a person:
 * two or three words (plus particles such as "van"), honorifics dropped.
 */
function toName(seq) {
  const words = seq.slice();
  while (words.length && (HONORIFICS.has(words[0].lower) || PARTICLES.has(words[0].lower))) words.shift();
  while (words.length && PARTICLES.has(words[words.length - 1].lower)) words.pop();
  const core = words.filter((w) => !PARTICLES.has(w.lower));
  if (core.length < 2 || core.length > 3 || words.length > 4) return null;
  if (core.some((w) => w.raw.length < 2 || w.raw.length > 20)) return null;
  const caps = core.every((w) => CAPS_WORD.test(w.raw));
  const name = words.map((w) => (PARTICLES.has(w.lower) ? w.lower : (CAPS_WORD.test(w.raw) ? titleCase(w.raw) : w.raw))).join(' ');
  return { name, caps, first: core[0].lower };
}

/** Name tokens ending just before index j (skipping commas, dashes and "our"/"the"). */
function nameBefore(tokens, j) {
  let k = j - 1;
  let loose = false;
  for (let steps = 0; k >= 0 && steps < 3; steps += 1) {
    const t = tokens[k];
    if (BOUNDARY.has(t.raw)) return null;
    if (SEP.has(t.raw)) { k -= 1; continue; }
    if (BACK_LINK.has(t.lower)) { loose = true; k -= 1; continue; }
    break;
  }
  const seq = [];
  while (k >= 0 && seq.length < 4) {
    const t = tokens[k];
    // "Zimmermann's founder ..." names the brand, not a person: look after the title instead.
    if (t.possessive) break;
    if (isNameToken(t) || (seq.length && PARTICLES.has(t.lower))) { seq.unshift(t); k -= 1; } else break;
  }
  return seq.length ? { seq, loose } : null;
}

/** Name tokens starting after the title that ends at index e, unless the name has its own title. */
function nameAfter(tokens, e) {
  let k = e + 1;
  let loose = false;
  for (let steps = 0; k < tokens.length && steps < 6; steps += 1) {
    const t = tokens[k];
    if (BOUNDARY.has(t.raw)) return null;
    const role = roleAt(tokens, k);
    if (role) { k += role.length; continue; }
    if (SEP.has(t.raw)) { k += 1; continue; }
    if (FWD_LINK.has(t.lower)) { loose = loose || t.lower !== 'and'; k += 1; continue; }
    break;
  }
  const seq = [];
  while (k < tokens.length && seq.length < 4) {
    const t = tokens[k];
    if (isNameToken(t) || (seq.length && PARTICLES.has(t.lower) && isNameToken(tokens[k + 1]))) {
      seq.push(t);
      k += 1;
      if (t.possessive) break;
    } else break;
  }
  if (!seq.length) return null;
  let n = k;
  while (n < tokens.length && SEP.has(tokens[n].raw)) n += 1;
  if (roleAt(tokens, n)) return null;
  return { seq, loose };
}

/** "founded by Nicky and Simone Zimmermann" → two names (a lone first name borrows the surname). */
function namesAfterBy(tokens, i) {
  let k = i;
  for (let skipped = 0; k < tokens.length && skipped < 5; skipped += 1) {
    const t = tokens[k];
    if (BOUNDARY.has(t.raw)) return [];
    if (isNameToken(t) && (isNameToken(tokens[k + 1]) || LIST_LINK.has(tokens[k + 1]?.lower))) break;
    k += 1;
  }
  const groups = [];
  let seq = [];
  for (; k < tokens.length && k < i + 24; k += 1) {
    const t = tokens[k];
    if (isNameToken(t) || (seq.length && PARTICLES.has(t.lower) && isNameToken(tokens[k + 1]))) {
      seq.push(t);
      if (t.possessive) { groups.push(seq); seq = []; break; }
      continue;
    }
    if (seq.length) { groups.push(seq); seq = []; }
    if (LIST_LINK.has(t.lower) || t.raw === ',') continue;
    break;
  }
  if (seq.length) groups.push(seq);
  const last = groups[groups.length - 1];
  const surname = last && last.length >= 2 ? last[last.length - 1] : null;
  return groups.map((g) => (g.length === 1 && surname && g[0] !== surname ? [g[0], surname] : g));
}

function candidate(seqInfo, role, evidence) {
  const n = seqInfo && toName(seqInfo.seq || seqInfo);
  if (!n) return null;
  let confidence = { jsonld: 3, founded: 2, adjacent: 2, loose: 1 }[evidence] || 1;
  if (isKnownFirstName(n.first)) confidence += 2;
  else if (!n.caps && role.weight >= 70) confidence += 1; // a clean "Jane Smith" next to a senior title
  return { name: n.name, title: role.title, weight: role.weight, confidence, evidence };
}

/** Every person named on one page, with how confident we are; mergePeople() decides who counts. */
export function findPeople(text, jsonLdPeople = []) {
  const found = [];
  for (const p of jsonLdPeople) {
    const toks = tokenize(p.name);
    const roleToks = tokenize(p.title || 'founder');
    let role = null;
    for (let i = 0; i < roleToks.length && !role; i += 1) role = roleAt(roleToks, i);
    if (!role) continue;
    const c = candidate(toks.filter((t) => isNameToken(t) || PARTICLES.has(t.lower) || HONORIFICS.has(t.lower)), role, 'jsonld');
    if (c && toks.every((t) => isNameToken(t) || PARTICLES.has(t.lower) || HONORIFICS.has(t.lower))) found.push(c);
  }

  const tokens = tokenize(String(text || '').slice(0, 60000));
  const prev = (i, n = 1) => tokens[i - n]?.lower;
  for (let i = 0; i < tokens.length && found.length < 40; i += 1) {
    const t = tokens[i];

    // "founded (in 2012) by ...", "established by ...", "the brainchild of ..."
    if (/^(co-?founded|founded|established|started)$/.test(t.lower) || (t.lower === 'brainchild' && tokens[i + 1]?.lower === 'of')) {
      if ([prev(i), prev(i, 2), prev(i, 3)].some((w) => /^(web|website|site|designed|developed|powered|photography|photos?)$/.test(w || ''))) continue;
      let by = -1;
      for (let k = i + 1; k < Math.min(tokens.length, i + 8); k += 1) {
        if (BOUNDARY.has(tokens[k].raw)) break;
        if (tokens[k].lower === 'by' || (t.lower === 'brainchild' && tokens[k].lower === 'of')) { by = k; break; }
      }
      if (by < 0) continue;
      const role = /^co-?founded$/.test(t.lower) ? { title: 'Co-founder', weight: 100 } : { title: 'Founder', weight: 100 };
      for (const g of namesAfterBy(tokens, by + 1)) {
        const c = candidate(g, role, 'founded');
        if (c) found.push(c);
      }
      continue;
    }

    const matched = roleAt(tokens, i);
    if (!matched) continue;
    const end = i + matched.length - 1;
    const after = tokens[end + 1];
    const { start, title } = titleStart(tokens, i, matched);
    const role = { ...matched, title };
    if (NOT_THEIR_ROLE.has(prev(start) || '') || tokens[end].possessive) { i = end; continue; }
    if (['director', 'designer', 'principal', 'curator'].includes(tokens[end].lower) && after?.lower === 'of') { i = end; continue; }
    if (role.credit && tokens.slice(Math.max(0, start - 12), end + 13).some((t) => CREDIT_WORDS.has(t.lower))) { i = end; continue; }

    const before = nameBefore(tokens, start);
    const c1 = before && candidate(before, role, before.loose ? 'loose' : 'adjacent');
    if (c1) found.push(c1);
    else {
      const fwd = nameAfter(tokens, end);
      const c2 = fwd && candidate(fwd, role, fwd.loose ? 'loose' : 'adjacent');
      if (c2) found.push(c2);
    }
    i = end;
  }
  return found;
}

const plain = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');

/** The person an inbox belongs to: jane@, jane.smith@, jsmith@, janes@ or smith@ for Jane Smith. */
export function personForEmail(email, people = []) {
  const local = String(email || '').split('@')[0].toLowerCase();
  const toks = local.split(/[._+-]+/).filter(Boolean);
  const compact = toks.join('');
  if (!compact) return null;
  for (const p of people) {
    const parts = String(p.name).split(/\s+/).filter((w) => !PARTICLES.has(w.toLowerCase())).map(plain).filter(Boolean);
    if (parts.length < 2) continue;
    const first = parts[0];
    const last = parts[parts.length - 1];
    if (first.length < 3) continue;
    if (toks[0] === first && (toks.length === 1 || toks[1] === last || toks[1] === last[0])) return p;
    if ([first + last, first[0] + last, first + last[0]].includes(compact)) return p;
    if (compact === last && last.length >= 5) return p;
  }
  return null;
}

/**
 * Combines what every page said about people: repeated mentions and a matching inbox raise
 * confidence, and only confident names are kept, most senior first.
 */
export function mergePeople(lists, emails = [], { max = 6 } = {}) {
  const byName = new Map();
  for (const list of lists) {
    for (const p of list || []) {
      const key = p.name.toLowerCase();
      const cur = byName.get(key);
      if (!cur) { byName.set(key, { ...p, mentions: 1 }); continue; }
      cur.mentions += 1;
      cur.confidence = Math.max(cur.confidence, p.confidence);
      if (p.weight > cur.weight) { cur.title = p.title; cur.weight = p.weight; }
      // The first page that named them, and the first LinkedIn link a page gave for them.
      if (!cur.source_url && p.source_url) cur.source_url = p.source_url;
      if (!cur.linkedin && p.linkedin) { cur.linkedin = p.linkedin; cur.linkedin_source_url = p.linkedin_source_url || p.source_url || null; }
    }
  }
  const locals = emails.map((e) => (typeof e === 'string' ? e : e?.email)).filter(Boolean);
  return [...byName.values()]
    .map((p) => {
      let confidence = p.confidence + (p.mentions >= 2 ? 1 : 0);
      if (locals.some((e) => personForEmail(e, [p]))) confidence += 3;
      return {
        name: p.name,
        title: p.title,
        weight: p.weight,
        confidence,
        mentions: p.mentions,
        ...(p.source_url ? { source_url: p.source_url } : {}),
        ...(p.linkedin ? { linkedin: p.linkedin, linkedin_source_url: p.linkedin_source_url || p.source_url || null } : {}),
      };
    })
    .filter((p) => p.confidence >= 3)
    .sort((a, b) => b.weight - a.weight || b.confidence - a.confidence || b.mentions - a.mentions)
    .slice(0, max);
}

/** How senior and relevant a job title is, on the same scale as the people found on websites (0 if none of ROLES). */
export function titleWeight(title) {
  const toks = tokenize(title);
  let best = 0;
  for (let i = 0; i < toks.length; i += 1) {
    const r = roleAt(toks, i);
    if (r && r.weight > best) best = r.weight;
  }
  return best;
}

const words = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z]+/).filter(Boolean);
const nameParts = (name) => words(name).filter((w) => !PARTICLES.has(w) && !HONORIFICS.has(w));

/**
 * Which person a LinkedIn link on a page belongs to: its address (/in/jane-smith), its own words ("Jane Smith on
 * LinkedIn") or the card it sits in, when that card names only one of the people on the page. A link that could be
 * either of two people is left out. Returns the people with `linkedin` added; the links are only read, never fetched.
 */
export function linkPeople(people = [], links = []) {
  if (!people.length || !links.length) return people;
  const named = people.map((p) => {
    const parts = nameParts(p.name);
    return { first: parts[0], last: parts.length > 1 ? parts[parts.length - 1] : null };
  });
  const has = (ws, n) => n.first && n.last && ws.includes(n.first) && ws.includes(n.last);
  const strength = (link, n) => {
    if (!n.first || !n.last || n.first.length < 2) return 0;
    const slug = String(link.url).split('/in/')[1] || '';
    const toks = words(slug.replace(/[0-9]+/g, ' '));
    const compact = toks.join('');
    if ((toks.includes(n.first) && toks.includes(n.last)) || compact.startsWith(n.first + n.last)
      || (n.last.length >= 4 && compact === n.first[0] + n.last)) return 3;
    if (has(words(link.label), n)) return 2;
    const ctx = words(link.context);
    if (has(ctx, n) && named.filter((o) => has(ctx, o)).length === 1) return 1;
    return 0;
  };
  const out = people.map((p) => ({ ...p }));
  const pairs = [];
  for (const link of links) {
    const scores = named.map((n) => strength(link, n));
    const best = Math.max(...scores);
    if (best > 0 && scores.filter((x) => x === best).length === 1) pairs.push({ link, i: scores.indexOf(best), best });
  }
  pairs.sort((a, b) => b.best - a.best);
  const used = new Set();
  for (const { link, i } of pairs) {
    if (out[i].linkedin || used.has(link.url)) continue;
    out[i].linkedin = link.url;
    used.add(link.url);
  }
  return out;
}

/** "Jane Smith, Founder" */
export function describePerson(p) {
  return p ? `${p.name}, ${p.title}` : null;
}
