// When people can book a call: the booking hours (settings.booking, in its time zone) from the
// minimum notice to the furthest day ahead, less busy times. Pure functions (time passed in), so they're
// easy to test; src/booking/bookings.js adds the Google Calendar and the bookings already made.
import { zonedParts, zonedTimeToUtc, nswPublicHolidays } from '../email/policy.js';

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm || '0:0').split(':').map(Number);
  return h * 60 + (m || 0);
};

/**
 * Every time a call could start under the booking hours, from `now` plus the notice, before busy
 * times are taken out: [{ start, end, dateKey }] in order, dateKey being the local date ('YYYY-MM-DD').
 */
export function candidateSlots(b, now = new Date()) {
  const tz = b.timezone || 'Australia/Sydney';
  const duration = Number(b.duration_minutes) || 30;
  const step = Number(b.slot_minutes) || duration;
  const earliest = now.getTime() + (Number(b.min_notice_hours) || 0) * 3600000;
  const first = toMinutes(b.start_time);
  const last = toMinutes(b.end_time);
  const today = zonedParts(now, tz);
  const out = [];
  for (let i = 0; i < (Number(b.max_days_ahead) || 21); i += 1) {
    // Local noon i days on: stepping from noon keeps daylight saving from skipping or repeating a date.
    const p = zonedParts(zonedTimeToUtc(today.year, today.month, today.day + i, 12, 0, tz), tz);
    if (!(b.days || []).includes(p.weekday)) continue;
    if (b.skip_public_holidays && nswPublicHolidays(p.year).has(p.dateKey)) continue;
    for (let m = first; m + duration <= last; m += step) {
      const start = zonedTimeToUtc(p.year, p.month, p.day, Math.floor(m / 60), m % 60, tz);
      if (start.getTime() < earliest) continue;
      out.push({ start, end: new Date(start.getTime() + duration * 60000), dateKey: p.dateKey });
    }
  }
  return out;
}

const ms = (v) => new Date(v).getTime();

/**
 * The slots left once busy times are taken out. `busy` is the calendar's busy times and `bookings` the
 * calls already booked here, both [{ start, end }]; each keeps `buffer_minutes` free on either side.
 * A day with `max_per_day` calls booked here is full.
 */
export function freeSlots(candidates, { busy = [], bookings = [], buffer_minutes: buffer = 0, max_per_day: maxPerDay = 0, timezone = 'Australia/Sydney' } = {}) {
  const pad = (Number(buffer) || 0) * 60000;
  const blocks = [...busy, ...bookings]
    .map((x) => [ms(x.start) - pad, ms(x.end) + pad])
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s);
  const perDay = new Map();
  if (maxPerDay > 0) {
    for (const x of bookings) {
      const key = zonedParts(new Date(x.start), timezone).dateKey;
      perDay.set(key, (perDay.get(key) || 0) + 1);
    }
  }
  return candidates.filter((c) => {
    if (maxPerDay > 0 && (perDay.get(c.dateKey) || 0) >= maxPerDay) return false;
    const s = c.start.getTime();
    const e = c.end.getTime();
    return !blocks.some(([bs, be]) => s < be && e > bs);
  });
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
