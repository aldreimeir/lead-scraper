// A suggested first line for a lead: a few words on what's new at the brand (its strongest "why now" sign) and
// a published project close to its sector. It's only a suggestion, shown in the lead panel: it becomes the lead's
// personal line only when the owner chooses it ("Use this line"), so careful mode (first emails only with the
// lead's own line) counts only lines the owner approved. Pure functions, no database.
//
// The project lines say only what humanstudios.co's published credits say (pages/productions), and the owner can
// change them in Settings → Sender & signature. A dated website is never mentioned: it reads as criticism.

import { VERTICALS } from '../scraper/taxonomy.js';
import { TIMING_POINTS } from '../scraper/timing.js';

const FASHION_LINE = 'We shot a fashion story around Réseau’s Call of the Siren dress.';
export const DEFAULT_FIRST_LINES = {
  general: 'We make films and photography for brands in Sydney.',
  projects: {
    fragrance: 'We created content for the Valentino Vendetta and Montblanc Legend fragrance influencer campaigns.',
    beauty: 'We shot campaign and website photography for Kulan Beauty.',
    luxury: 'We made a series of jewellery videos for Harlin Jones.',
    fashion: FASHION_LINE,
    leather: FASHION_LINE,
  },
};
export const FIRST_LINE_MAX = 200;

const plainLine = (v, max) => String(v || '').replace(/[<>{}\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const LINK_RE = /https?:\/\/|www\.|\b[a-z0-9-]+\.(com|au|co|net|org|io)\b/i;

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

/**
 * The first-line settings as they can be kept: { general, projects: { sector: line } }. Saving (`strict`) refuses a
 * line with a link in it: one link (the booking line) is the most a cold email should carry.
 */
export function cleanFirstLines(value, { strict = false } = {}) {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const check = (line, where) => {
    if (strict && LINK_RE.test(line)) throw badRequest(`Leave the link out of the line for ${where}: the booking line is the only link an email should have.`);
    return line;
  };
  const general = check(plainLine(v.general, FIRST_LINE_MAX), 'every other sector') || DEFAULT_FIRST_LINES.general;
  const projects = {};
  const given = v.projects && typeof v.projects === 'object' && !Array.isArray(v.projects) ? v.projects : DEFAULT_FIRST_LINES.projects;
  for (const [k, line] of Object.entries(given)) {
    if (!(k in VERTICALS)) continue;
    const clean = check(plainLine(line, FIRST_LINE_MAX), VERTICALS[k].label);
    if (clean) projects[k] = clean;
  }
  return { general, projects };
}

const PLACE_RE = /\b(new|second|another)\s+(store|showroom|boutique|gallery|flagship|venue|cellar door|studio)\b/i;

// The person and title in a "new marketing lead" change: "New Head of Marketing on their team: Jane Smith".
function newPerson(sign) {
  const m = /^New (.+?)(?: on their team)?: (.+)$/.exec(String(sign.label || ''));
  return m ? { title: m[1], name: m[2] } : null;
}
const lowerTitle = (t) => String(t || '').replace(/\b(Head|Director|Manager|Lead|Officer|Of|And|Global|Senior|Brand|Marketing|Content|Social|Media|Digital|Creative|Communications|Partnerships|General|Managing)\b/g, (w) => w.toLowerCase());

/** The opening for one sign, about the brand (never about its website), or null when the sign has none. */
function openingFor(sign, company, now, lead = {}) {
  const evidence = String(sign.evidence || '');
  const label = String(sign.label || '');
  const name = plainLine(company, 80) || 'the business';
  switch (sign.key) {
    case 'new_location': {
      if (/^moving/i.test(label)) return 'I saw the news about your move.';
      const m = PLACE_RE.exec(evidence);
      return m ? `I saw the news about your ${m[1].toLowerCase() === 'another' ? 'new' : m[1].toLowerCase()} ${m[2].toLowerCase()}.` : 'I saw the news about your new space.';
    }
    case 'new_owner':
      return `I saw there’s a new chapter underway at ${name}.`;
    case 'new_name':
      return /formerly|previously|now known|new name|renamed|trading as/i.test(evidence) ? 'I saw the news about the new name.' : 'I saw the news about the new look.';
    case 'holding_page':
      return /launch|opening soon|wait ?list|be the first/i.test(evidence) ? `I saw ${name} is launching soon.` : null;
    case 'new_marketing_lead':
    case 'new_leader': {
      const p = newPerson(sign);
      if (!p) return null;
      // Written to the new person themselves when the address is theirs; otherwise about the brand, unnamed.
      const first = String(lead.first_name || '').trim().toLowerCase();
      if (first && p.name.toLowerCase().split(' ')[0] === first) return `Congratulations on the new role at ${name}.`;
      const title = /^[A-Z]{2,4}$/.test(p.title) ? p.title : lowerTitle(p.title);
      return `I saw ${name} has a new ${title}.`;
    }
    case 'hiring_content': {
      const role = /^Hiring an? (.+)$/.exec(label)?.[1];
      return role ? `I saw ${name} is hiring a ${lowerTitle(role).replace(/^(.)/, (c) => c.toLowerCase())}.` : null;
    }
    case 'new_collection': {
      const c = (/: (.+)$/.exec(label)?.[1] || '').replace(/^the\s+/i, '').replace(/\s+collection$/i, '').trim();
      return c && c.length <= 40 ? `I saw the new ${c} collection.` : null;
    }
    case 'anniversary': {
      const years = /(\d{1,3}) years/.exec(label)?.[1];
      if (!years) return null;
      const year = Number(/ in (\d{4})/.exec(label)?.[1]);
      if (year && year > now.getFullYear()) return `I saw ${name} turns ${years} in ${year}.`;
      return `I saw ${name} is celebrating ${years} years.`;
    }
    default:
      return null;
  }
}

// An agency or a distributor (src/scraper/partners.js): the luxury brands its own site names (leads.vendors).
function partnerOpening(lead) {
  if (!['agency', 'distributor'].includes(lead?.lead_type)) return null;
  const names = (Array.isArray(lead.vendors) ? lead.vendors : []).map((n) => plainLine(n, 40)).filter(Boolean).slice(0, 2);
  return names.length ? { opening: `I saw you work with ${names.join(' and ')}.`, names } : null;
}

/**
 * The suggested first line for a lead, or null when nothing on its site gives a reason to write now:
 * { text, opening, project, project_from ('sector' or 'general'), sector, sign: { key, label, evidence } }.
 * A "why now" sign comes first; an agency or distributor without one gets a line about the brands it works with
 * (sign key 'clients').
 */
export function draftFirstLine(lead, lines = DEFAULT_FIRST_LINES, now = new Date()) {
  const signs = (Array.isArray(lead?.why_now) ? lead.why_now : []).filter((s) => s && TIMING_POINTS[s.key]);
  signs.sort((a, b) => TIMING_POINTS[b.key] - TIMING_POINTS[a.key]);
  const own = lines?.projects?.[lead?.vertical];
  const project = own || lines?.general || DEFAULT_FIRST_LINES.general;
  const draft = (opening, sign) => ({
    text: `${opening} ${project}`,
    opening,
    project,
    project_from: own ? 'sector' : 'general',
    sector: lead.vertical || null,
    sign,
  });
  for (const sign of signs) {
    const opening = openingFor(sign, lead.company, now, lead);
    if (opening) return draft(opening, { key: sign.key, label: sign.label || null, evidence: sign.evidence || null });
  }
  const partner = partnerOpening(lead);
  if (partner) return draft(partner.opening, { key: 'clients', label: 'Brands named on their site', evidence: partner.names.join(', ') });
  return null;
}
