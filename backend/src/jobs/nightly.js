// The nightly search: every night, between two times (1:30am to 7am Sydney time unless changed on the
// Find page), the server runs the most recent search started by hand again, with the same settings, and
// stops it at the end of the window. It runs on the server, so nobody's computer needs to be on.
// These are the pure parts (time passed in); runner.js starts the search and pipeline.js stops it.
import { zonedParts, zonedTimeToUtc } from '../email/policy.js';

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
 * The settings a nightly search copies from the search it repeats. Websites added by hand were a
 * one-off list, so they aren't checked again every night; with nothing else picked, the
 * recommended sources are used.
 */
export function nightlyFields(src) {
  const out = Object.fromEntries(COPIED.map((k) => [k, src[k]]));
  out.sources = (src.sources || []).filter((s) => s !== 'manual');
  return { ...out, seed_urls: [], schedule: null, parent_id: null };
}
