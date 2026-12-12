// "Why now": signs on a business's own website that it may be due for new branding or a new
// website. Only what the crawler already read (the homepage and the few pages it visits): no extra
// sources and no social media. Instagram activity can't be read without logging in, so it's not
// used. Pure functions, so they are easy to test.

// Anniversaries worth a campaign.
const MILESTONES = new Set([10, 15, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 100, 125, 150]);

// A short homepage that says the real site isn't there yet.
const HOLDING_RE = /\b(coming soon|launching soon|launching in \d{4}|under construction|opening soon|(new|our) (web ?)?site is (coming|on its way|under construction)|(web ?)?site (is )?(coming soon|under construction|being (re)?built|being (re)?designed|being updated)|(we('| a)re|we are) (currently )?(re)?(building|designing|updating) (our|a new) (web ?)?site|stay tuned|join (the|our) wait ?list|be the first to know)\b/i;
const HOLDING_MAX_CHARS = 1500;

const OWNERSHIP_RE = /\b(under new (ownership|management)|meet the new owners?|the new owners?|new owners (are|have|of)|now (owned|operated) by|(has|have) been (acquired|taken over) by)\b/i;
const REBRAND_RE = /\b(formerly known as|previously known as|formerly trading as|formerly called|now known as|we('ve| have) rebranded|(has|have) rebranded|rebranded (as|to)|(our|a) new name|new name,? same|new look,? same|new brand identity)\b/i;
const FOUNDED_RE = /\b(?:since|est\.?|estd\.?|established(?: in)?|founded(?: in)?)\s+((?:18|19|20)\d\d)\b/gi;
const CELEBRATING_RE = /\b(?:celebrat(?:e|es|ing) (\d{1,3}) years|(\d{1,3})(?:st|nd|rd|th) (?:anniversary|birthday))\b/i;
const NEW_PLACE_RE = /\b(?:(?:our|a|the) )?(?:new|second|another) (?:home|address|location|store|showroom|boutique|gallery|flagship|venue|cellar door|studio|space|site|outpost)\b/gi;
const OPENING_RE = /\b(now open|grand opening|opening soon|opens? (in|on|this)|opening (in|on|this)|newly opened|just opened|coming soon)\b/i;
const MOVED_RE = /\b((we('ve| have)|has|have) (moved|relocated)|(we('re| are)|is) (moving|relocating)) to (a |our )?(new|\d)/i;

// Website builders that are no longer supported.
const BUILDERS = [
  [/adobe muse|\bmuse\b/i, 'Adobe Muse'],
  [/\biweb\b/i, 'iWeb'],
  [/frontpage/i, 'Microsoft FrontPage'],
];

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const quote = (s, max = 120) => {
  const t = clean(s);
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};
// The sentence-ish snippet around a match, for showing as evidence.
function around(text, index, length, pad = 60) {
  const start = Math.max(0, index - pad);
  const end = Math.min(text.length, index + length + pad);
  return quote(`${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`, 160);
}

/** The newest year named in the page's copyright notices ("© 2012–2019 Brand" → 2019), or null. */
export function copyrightYear(text, now = new Date()) {
  const s = String(text || '');
  const max = now.getFullYear() + 1;
  let best = null;
  const re = /©|&copy;|\(c\)|\bcopyright\b/gi;
  let m;
  while ((m = re.exec(s))) {
    const window = s.slice(m.index, m.index + 90);
    for (const y of window.match(/\b(19[89]\d|20\d\d)\b/g) || []) {
      const n = Number(y);
      if (n <= max && (best == null || n > best)) best = n;
    }
  }
  return best;
}

/** The builder a page was made with when it's one that's no longer supported, or null. */
export function oldBuilder({ generator, flash } = {}) {
  if (flash) return 'Flash';
  const g = String(generator || '');
  for (const [re, label] of BUILDERS) if (re.test(g)) return label;
  return null;
}

/**
 * Signs a site is due for a brand refresh, newest-first evidence. `f`:
 *  secure (true / false / null when unknown), viewport (bool, homepage), builder (string or null),
 *  copyrightYear (number or null), homeText (homepage text), allText (every page read).
 * Returns [{ key, label, evidence? }], at most one of each kind.
 */
export function refreshSigns(f = {}, now = new Date()) {
  const year = now.getFullYear();
  const signs = [];
  const add = (key, label, evidence = null) => signs.push(evidence ? { key, label, evidence } : { key, label });
  const home = clean(f.homeText);
  const all = clean(f.allText || f.homeText);

  // The real website isn't there yet.
  const holding = home.length <= HOLDING_MAX_CHARS && HOLDING_RE.exec(home);
  if (holding) add('holding_page', 'Holding page instead of a full website', around(home, holding.index, holding[0].length));

  // Dated website.
  if (f.secure === false) add('not_secure', 'Website isn’t secure (no https)');
  if (f.viewport === false && !holding) add('not_mobile', 'Website isn’t built for phones');
  if (f.builder) add('old_builder', `Website built with ${f.builder}, which is no longer supported`);
  if (Number.isFinite(f.copyrightYear) && year - f.copyrightYear >= 3) add('old_copyright', `Copyright line last updated ${f.copyrightYear}`);

  // Change in the business.
  const owner = OWNERSHIP_RE.exec(all);
  if (owner) add('new_owner', 'New owners or management', around(all, owner.index, owner[0].length));
  const rebrand = REBRAND_RE.exec(all);
  if (rebrand) add('new_name', 'Recently changed its name or look', around(all, rebrand.index, rebrand[0].length));

  // An anniversary this year or next.
  let anniversary = null;
  const celebrating = CELEBRATING_RE.exec(all);
  const years = celebrating ? Number(celebrating[1] || celebrating[2]) : null;
  if (years && MILESTONES.has(years)) anniversary = { label: `Celebrating ${years} years`, at: celebrating.index, len: celebrating[0].length };
  if (!anniversary) {
    FOUNDED_RE.lastIndex = 0;
    let m;
    while (!anniversary && (m = FOUNDED_RE.exec(all))) {
      const founded = Number(m[1]);
      if (founded < 1800 || founded >= year) continue;
      for (const y of [year, year + 1]) {
        if (MILESTONES.has(y - founded)) {
          anniversary = { label: `${y - founded} years in ${y} (since ${founded})`, at: m.index, len: m[0].length };
          break;
        }
      }
    }
  }
  if (anniversary) add('anniversary', anniversary.label, around(all, anniversary.at, anniversary.len));

  // A new location, store or showroom: a "new …" with an opening or this year or next nearby.
  let place = null;
  NEW_PLACE_RE.lastIndex = 0;
  let m;
  while (!place && (m = NEW_PLACE_RE.exec(all))) {
    const near = all.slice(Math.max(0, m.index - 120), m.index + m[0].length + 120);
    if (OPENING_RE.test(near) || new RegExp(`\\b(${year}|${year + 1})\\b`).test(near)) place = m;
  }
  const moved = !place && MOVED_RE.exec(all);
  if (place) add('new_location', 'Opening a new location', around(all, place.index, place[0].length));
  else if (moved) add('new_location', 'Moving to a new location', around(all, moved.index, moved[0].length));

  return signs;
}
