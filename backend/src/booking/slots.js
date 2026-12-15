// When people can book a call. Every weekday (Monday to Friday, in the booking time zone) is open, from now to
// the end of the month a year ahead, except past ones, NSW public holidays and dates with no time left (every
// time booked, or busy in Google Calendar). Saturdays and Sundays are closed, by the owner's choice.
// The times on a date are the booking hours (settings.booking, in its time zone). Pure functions (time
// passed in), so they're easy to test; src/booking/bookings.js adds the Google Calendar and the bookings made.
import { zonedParts, zonedTimeToUtc, nswPublicHolidays } from '../email/policy.js';

export const MONTHS_AHEAD = 12;

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm || '0:0').split(':').map(Number);
  return h * 60 + (m || 0);
};
const pad2 = (n) => String(n).padStart(2, '0');
const keyOf = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
function dateAfter(y, m, d, days) {
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
}
const isWeekend = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay() % 6 === 0; // Sunday 0, Saturday 6

/** The dates that can be booked: from today to the last day of the month a year ahead ('YYYY-MM-DD', local). */
export function bookingRange(b, now = new Date()) {
  const today = zonedParts(now, b.timezone || 'Australia/Sydney');
  const last = new Date(Date.UTC(today.year, today.month - 1 + MONTHS_AHEAD + 1, 0)); // day 0 = the month's last day
  return { today, from: today.dateKey, until: keyOf(last.getUTCFullYear(), last.getUTCMonth() + 1, last.getUTCDate()) };
}

/**
 * Every time a call could start under the booking hours, after `now`, before busy times are taken out:
 * [{ start, end, dateKey }] in order, dateKey being the local date ('YYYY-MM-DD'). `day` keeps to one date.
 */
export function candidateSlots(b, now = new Date(), { day = null } = {}) {
  const tz = b.timezone || 'Australia/Sydney';
  const duration = Number(b.duration_minutes) || 30;
  const step = Number(b.slot_minutes) || duration;
  const first = toMinutes(b.start_time);
  const last = toMinutes(b.end_time);
  const lastStart = first + Math.floor((last - duration - first) / step) * step;
  const { today, until } = bookingRange(b, now);
  const out = [];
  if (lastStart < first || (day && !/^\d{4}-\d{2}-\d{2}$/.test(day))) return out;
  for (let i = 0; ; i += 1) {
    const [y, m, d] = day ? day.split('-').map(Number) : dateAfter(today.year, today.month, today.day, i);
    const key = keyOf(y, m, d);
    if (key > until || (day && i > 0)) break;
    if (key < today.dateKey || isWeekend(y, m, d) || nswPublicHolidays(y).has(key)) continue;
    // The UTC offset at the first and last start: the same, unless the clocks change during the hours,
    // and then each time is worked out on its own.
    const offset = (min) => Date.UTC(y, m - 1, d, 0, min) - zonedTimeToUtc(y, m, d, Math.floor(min / 60), min % 60, tz).getTime();
    const atFirst = offset(first);
    const steady = atFirst === offset(lastStart) ? atFirst : null;
    for (let min = first; min <= lastStart; min += step) {
      const start = new Date(Date.UTC(y, m - 1, d, 0, min) - (steady ?? offset(min)));
      if (start.getTime() <= now.getTime()) continue;
      if (out.length && start.getTime() <= out[out.length - 1].start.getTime()) continue; // a time the clocks skip
      out.push({ start, end: new Date(start.getTime() + duration * 60000), dateKey: key });
    }
  }
  return out;
}

const ms = (v) => new Date(v).getTime();

/**
 * The slots left once busy times are taken out. `busy` is the calendar's busy times and `bookings` the
 * calls already booked here, both [{ start, end }]; each keeps `buffer_minutes` free on either side.
 */
export function freeSlots(candidates, { busy = [], bookings = [], buffer_minutes: buffer = 0 } = {}) {
  const pad = (Number(buffer) || 0) * 60000;
  const blocks = [...busy, ...bookings]
    .map((x) => [ms(x.start) - pad, ms(x.end) + pad])
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s)
    .sort((a, b) => a[0] - b[0]);
  // Overlapping busy times merged, so that they're in order with their ends in order too.
  const merged = [];
  for (const [s, e] of blocks) {
    const prev = merged[merged.length - 1];
    if (prev && s <= prev[1]) prev[1] = Math.max(prev[1], e);
    else merged.push([s, e]);
  }
  const taken = (s, e) => {
    let lo = 0;
    let hi = merged.length;
    while (lo < hi) { // the first busy time that ends after s
      const mid = (lo + hi) >> 1;
      if (merged[mid][1] <= s) lo = mid + 1; else hi = mid;
    }
    return lo < merged.length && merged[lo][0] < e;
  };
  return candidates.filter((c) => !taken(c.start.getTime(), c.end.getTime()));
}

/** Busy times with [start, end) cut out of them: a call being moved doesn't stand in its own way. */
export function withoutInterval(busy, start, end) {
  const a = ms(start);
  const b = ms(end);
  const out = [];
  for (const x of busy) {
    const s = ms(x.start);
    const e = ms(x.end);
    if (e <= a || s >= b) { out.push(x); continue; }
    if (s < a) out.push({ start: new Date(s).toISOString(), end: new Date(a).toISOString() });
    if (e > b) out.push({ start: new Date(b).toISOString(), end: new Date(e).toISOString() });
  }
  return out;
}
