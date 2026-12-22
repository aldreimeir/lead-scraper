// The nightly search: every night, between two times (1:30am to 7am Sydney time unless changed on the
// Find page), the server runs a search and stops it at the end of the window. It looks for what was chosen
// for it on the Find page (settings.nightly.search), or, until something is, repeats the most recent search
// started by hand with the same settings. It runs on the server, so nobody's computer needs to be on.
// These are the pure parts (time passed in); runner.js starts the search and pipeline.js stops it.
import { zonedParts, zonedTimeToUtc } from '../email/policy.js';
import { VERTICALS, LEAD_TYPES } from '../scraper/taxonomy.js';
import { AREAS } from '../scraper/sydney.js';
import { httpError, intInRange } from '../utils/input.js';

export const DEFAULT_TZ = 'Australia/Sydney';
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (n) => String(n).padStart(2, '0');
const clockParts = (hhmm) => String(hhmm).split(':').map(Number);

/** A local date `offset` days from y-m-d, as [year, month, day]. */
function addDays(y, m, d, offset) {
  const t = new Date(Date.UTC(y, m - 1, d + offset));
  return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
}

/**
 * The nightly window that is open at `now`, or else the next one to open:
 * { key, startAt, endAt, open }. `key` is the local date the window starts on: one search per key.
 * A window that ends at or before its start time ends the next morning (22:00 to 06:00). Daylight
 * saving is handled: the night the clocks go forward is an hour shorter, the night they go back an
 * hour longer.
 */
export function nightlyWindow(now, { start, end, timeZone = DEFAULT_TZ }) {
  const [sh, sm] = clockParts(start);
  const [eh, em] = clockParts(end);
  const overnight = eh * 60 + em <= sh * 60 + sm;
  const p = zonedParts(now, timeZone);
  // The windows starting yesterday, today and tomorrow, in order: the first that hasn't ended yet.
  for (const offset of [-1, 0, 1]) {
    const [y, m, d] = addDays(p.year, p.month, p.day, offset);
    const startAt = zonedTimeToUtc(y, m, d, sh, sm, timeZone);
    const [ey, emonth, ed] = overnight ? addDays(y, m, d, 1) : [y, m, d];
    const endAt = zonedTimeToUtc(ey, emonth, ed, eh, em, timeZone);
    if (now < endAt) return { key: `${y}-${pad2(m)}-${pad2(d)}`, startAt, endAt, open: now >= startAt };
  }
  return null;
}

/** "7:00am" in the given time zone. */
export function clockLabel(date, timeZone = DEFAULT_TZ) {
  const p = zonedParts(new Date(date), timeZone);
  return `${p.hour % 12 || 12}:${pad2(p.minute)}${p.hour < 12 ? 'am' : 'pm'}`;
}

/** "Sun 13 Dec, 9:15pm" in the given time zone. */
export function whenLabel(date, timeZone = DEFAULT_TZ) {
  const p = zonedParts(new Date(date), timeZone);
  return `${WEEKDAYS[p.weekday]} ${p.day} ${MONTHS[p.month - 1]}, ${clockLabel(date, timeZone)}`;
}

/** "01:30" as the settings store it -> "1:30am". */
export function clockText(hhmm) {
  const [h, m] = clockParts(hhmm);
  return `${h % 12 || 12}:${pad2(m)}${h < 12 ? 'am' : 'pm'}`;
}

const COPIED = ['verticals', 'lead_types', 'areas', 'keywords', 'sources', 'target_count', 'min_score', 'require_email', 'strict_hq', 'refresh_only', 'find_people'];

/**
 * The settings of a nightly search, from the search it repeats or from its own settings. Websites added
 * by hand were a one-off list, so they aren't checked again every night; with nothing else picked, the
 * recommended sources are used.
 */
export function nightlyFields(src) {
  const out = Object.fromEntries(COPIED.map((k) => [k, src[k]]));
  out.sources = (src.sources || []).filter((s) => s !== 'manual');
  return { ...out, seed_urls: [], schedule: null, parent_id: null };
}

// The keys of `list` that `allowed` accepts, each once, in their order.
const keysIn = (list, allowed) => [...new Set((Array.isArray(list) ? list : []).filter((k) => typeof k === 'string' && allowed(k)))];

/**
 * The nightly search's own settings as they're saved (settings.nightly.search): the Find page's choices
 * less the number of leads (it keeps going until the end of the night), websites added by hand and the
 * repeat. Null means it has none and repeats the most recent search started by hand. Sectors, lead types,
 * areas and sources it doesn't know are dropped ("all of Greater Sydney" is no area picked); `sources`, the
 * keys there are, when the caller knows them. With no sector left, saving is refused (`strict`) and
 * stored settings read as none.
 */
export function cleanNightlySearch(value, { strict = false, sources = null } = {}) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    if (strict) throw httpError(400, 'Send what the nightly search looks for as a set of choices, or null to repeat your latest search.');
    return null;
  }
  const verticals = keysIn(value.verticals, (k) => Object.hasOwn(VERTICALS, k));
  if (!verticals.length) {
    if (strict) throw httpError(400, 'Choose at least one sector for the nightly search.');
    return null;
  }
  const areas = keysIn(value.areas, (k) => Object.hasOwn(AREAS, k));
  const knownSource = (k) => (sources ? sources.includes(k) : /^[a-z][a-z0-9_]{0,39}$/.test(k));
  return {
    verticals,
    lead_types: keysIn(value.lead_types, (k) => Object.hasOwn(LEAD_TYPES, k)),
    areas: areas.includes('all') ? [] : areas,
    keywords: typeof value.keywords === 'string' ? value.keywords.trim().slice(0, 300) : '',
    sources: keysIn(value.sources, (k) => k !== 'manual' && knownSource(k)),
    min_score: intInRange(value.min_score, { min: 0, max: 100, fallback: 40 }),
    require_email: value.require_email !== false,
    strict_hq: Boolean(value.strict_hq),
    refresh_only: Boolean(value.refresh_only),
    find_people: Boolean(value.find_people),
  };
}
