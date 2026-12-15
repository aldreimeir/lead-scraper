// When and how fast to send: Sydney business hours, warm-up ramp, daily/hourly caps and
// natural spacing between emails. Pure functions (time passed in) so they're easy to test.

// Setting up a formatter costs far more than using one, and the booking page works out thousands of
// times at once, so each time zone's formatters are made once and kept.
const formatters = new Map();
function formatter(kind, timeZone, make) {
  const key = `${kind} ${timeZone}`;
  let f = formatters.get(key);
  if (!f) {
    if (formatters.size > 100) formatters.clear();
    f = make();
    formatters.set(key, f);
  }
  return f;
}

export function zonedParts(date, timeZone) {
  const parts = Object.fromEntries(formatter('parts', timeZone, () => new Intl.DateTimeFormat('en-AU', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    weekday: 'short', hour12: false,
  })).formatToParts(date).map((p) => [p.type, p.value]));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  const hour = Number(parts.hour) % 24;
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour, minute: Number(parts.minute),
    weekday, dateKey: `${parts.year}-${parts.month}-${parts.day}`, minutes: hour * 60 + Number(parts.minute),
  };
}

function offsetMinutes(date, timeZone) {
  const name = formatter('offset', timeZone, () => new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }))
    .formatToParts(date).find((p) => p.type === 'timeZoneName')?.value || 'GMT';
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name);
  if (!m) return 0;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0));
}

/** Local wall-clock time in `timeZone` -> UTC Date (handles daylight saving). */
export function zonedTimeToUtc(year, month, day, hour, minute, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let utc = guess - offsetMinutes(new Date(guess), timeZone) * 60000;
  utc = guess - offsetMinutes(new Date(utc), timeZone) * 60000; // second pass across DST edges
  return new Date(utc);
}

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm || '0:0').split(':').map(Number);
  return h * 60 + (m || 0);
};

// ---------------------------------------------------------------------------
// Days off: NSW public holidays and the Christmas break. Nobody reads cold email on Boxing Day, and
// a pile of unread messages from one sender is exactly what spam filters learn from.
// ---------------------------------------------------------------------------
const pad2 = (n) => String(n).padStart(2, '0');
const dateKey = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
const weekdayOf = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
function shiftDate(y, m, d, days) {
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
}
/** The n-th (1-based) `weekday` (0 = Sunday) of a month. */
function nthWeekday(year, month, weekday, n) {
  return 1 + ((weekday - weekdayOf(year, month, 1) + 7) % 7) + (n - 1) * 7;
}

/** Easter Sunday (Gregorian calendar, the "anonymous" algorithm). */
export function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return { month: Math.floor(n / 31), day: (n % 31) + 1 };
}

const holidayCache = new Map();
/**
 * NSW public holidays for a year, as a Map of 'YYYY-MM-DD' -> name, following the Public Holidays
 * Act 2010 (NSW): the extra weekday when New Year's Day, Christmas or Boxing Day falls on a weekend,
 * Australia Day moved to the Monday, and no substitute for Anzac Day. The Bank Holiday in August is
 * left out: it only closes banks.
 */
export function nswPublicHolidays(year) {
  if (holidayCache.has(year)) return holidayCache.get(year);
  const h = new Map();
  const add = (y, m, d, name) => { const k = dateKey(y, m, d); if (!h.has(k)) h.set(k, name); };
  add(year, 1, 1, 'New Year’s Day');
  const newYear = weekdayOf(year, 1, 1);
  if (newYear === 6) add(year, 1, 3, 'New Year’s Day (additional day)');
  if (newYear === 0) add(year, 1, 2, 'New Year’s Day (additional day)');
  const australiaDay = weekdayOf(year, 1, 26);
  if (australiaDay === 6) add(year, 1, 28, 'Australia Day (observed)');
  else if (australiaDay === 0) add(year, 1, 27, 'Australia Day (observed)');
  else add(year, 1, 26, 'Australia Day');
  const easter = easterSunday(year);
  add(...shiftDate(year, easter.month, easter.day, -2), 'Good Friday');
  add(...shiftDate(year, easter.month, easter.day, -1), 'Easter Saturday');
  add(year, easter.month, easter.day, 'Easter Sunday');
  add(...shiftDate(year, easter.month, easter.day, 1), 'Easter Monday');
  add(year, 4, 25, 'Anzac Day');
  add(year, 6, nthWeekday(year, 6, 1, 2), 'King’s Birthday');
  add(year, 10, nthWeekday(year, 10, 1, 1), 'Labour Day');
  add(year, 12, 25, 'Christmas Day');
  add(year, 12, 26, 'Boxing Day');
  const christmas = weekdayOf(year, 12, 25);
  if (christmas === 5) add(year, 12, 28, 'Boxing Day (additional day)'); // Boxing Day on a Saturday
  if (christmas === 6) { add(year, 12, 27, 'Christmas Day (additional day)'); add(year, 12, 28, 'Boxing Day (additional day)'); }
  if (christmas === 0) add(year, 12, 27, 'Christmas Day (additional day)'); // Boxing Day is the Monday
  holidayCache.set(year, h);
  return h;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const md = (v) => { const [m, d] = String(v || '').split('-').map(Number); return { m, d, n: m * 100 + d }; };
/** 'MM-DD' -> '22 Dec'. */
export function monthDayLabel(v) {
  const { m, d } = md(v);
  return m >= 1 && m <= 12 && d >= 1 ? `${d} ${MONTHS[m - 1]}` : String(v || '');
}

/** Is a local date inside the quiet period? quiet_start/quiet_end are 'MM-DD', inclusive, and may wrap the new year. */
export function inQuietPeriod(month, day, s) {
  if (!s.quiet_enabled) return false;
  const a = md(s.quiet_start).n;
  const b = md(s.quiet_end).n;
  if (!(a > 0) || !(b > 0)) return false;
  const x = month * 100 + day;
  return a <= b ? x >= a && x <= b : x >= a || x <= b;
}

/** Why no email goes out on this local date (zonedParts), or null on an ordinary day. */
export function dayOffReason(p, s) {
  if (inQuietPeriod(p.month, p.day, s)) return `Christmas break (no sending ${monthDayLabel(s.quiet_start)} – ${monthDayLabel(s.quiet_end)})`;
  if (s.skip_public_holidays) {
    const name = nswPublicHolidays(p.year).get(p.dateKey);
    if (name) return `${name} (NSW public holiday)`;
  }
  return null;
}

const isSendingDay = (p, s) => (s.days || []).includes(p.weekday) && !dayOffReason(p, s);
/** Local noon `i` days after the date in `p`: stepping from noon keeps daylight saving from skipping a date. */
const dayAfter = (p, i, tz) => zonedParts(zonedTimeToUtc(p.year, p.month, p.day + i, 12, 0, tz), tz);

/**
 * Is `now` inside the sending window? Also returns minutes left today, the next opening and, when
 * today is a holiday or in the Christmas break, why (dayOff).
 */
export function windowInfo(now, s) {
  const tz = s.timezone || 'Australia/Sydney';
  const p = zonedParts(now, tz);
  const start = toMinutes(s.start_time);
  const end = toMinutes(s.end_time);
  const dayOff = dayOffReason(p, s);
  const dayOk = (s.days || []).includes(p.weekday) && !dayOff;
  const open = dayOk && p.minutes >= start && p.minutes < end;
  let nextOpen = null;
  if (!open) {
    // Walk forward day by day to the next sending day's start time (the Christmas break plus
    // weekends and holidays can close the window for a few weeks).
    for (let i = 0; i < 70; i += 1) {
      const pp = i === 0 ? p : dayAfter(p, i, tz);
      if (!isSendingDay(pp, s)) continue;
      const at = zonedTimeToUtc(pp.year, pp.month, pp.day, Math.floor(start / 60), start % 60, tz);
      if (at > now) { nextOpen = at; break; }
    }
  }
  return { open, minutesLeft: open ? end - p.minutes : 0, nextOpen, local: p, dayOff };
}

// ---------------------------------------------------------------------------
// How many emails today. Mailbox providers judge a sender by its history, so volume only ever rises
// gradually: a warm-up ramp from a low start, a hard ceiling, never far above the busiest recent day,
// and a fresh warm-up after a break.
// ---------------------------------------------------------------------------
export const DAILY_CEILING = 100; // the most any day can send, whatever the settings say
export const REWARM_AFTER_DAYS = 15; // 14 whole days or more without sending: warm up again
export const RECENT_DAYS = 14; // "the busiest recent day" looks this far back
export const RAMP_FACTOR = 1.2; // at most about 20% above the busiest recent day

const dayNumber = (key) => Date.UTC(...String(key).split('-').map((v, i) => Number(v) - (i === 1 ? 1 : 0))) / 86400000;

/**
 * The mailbox's recent sending history, from the days it sent outreach before today.
 * days: [{ date: 'YYYY-MM-DD', n }] (any order); todayKey: today's local 'YYYY-MM-DD'.
 * Returns { warmDays: sending days in the current warm-up run, recentPeak: most sent on one day in the
 * last 14 days, restarted: a break of 14+ days ended an earlier run, lastSentDate }.
 */
export function sendingHistory(days, todayKey) {
  const sorted = [...(days || [])].filter((d) => d && d.date < todayKey).sort((a, b) => (a.date < b.date ? 1 : -1));
  const today = dayNumber(todayKey);
  let warmDays = 0;
  let prev = today;
  for (const d of sorted) {
    if (prev - dayNumber(d.date) >= REWARM_AFTER_DAYS) break;
    warmDays += 1;
    prev = dayNumber(d.date);
  }
  const recentPeak = sorted.filter((d) => today - dayNumber(d.date) <= RECENT_DAYS).reduce((m, d) => Math.max(m, Number(d.n) || 0), 0);
  return { warmDays, recentPeak, restarted: sorted.length > warmDays, lastSentDate: sorted[0]?.date || null };
}

/**
 * Today's limit. history: { warmDays, recentPeak, careful } from sendingHistory and careful mode (a bare
 * number is read as warmDays with no recent-volume limit). Returns the smallest of: the daily limit
 * (never above 100), the warm-up ramp, about 20% above the busiest recent day, and the campaign's own
 * limit; halved while careful mode is on.
 */
export function effectiveDailyCap(s, history = {}, campaignLimit = null) {
  const h = typeof history === 'number' ? { warmDays: history, recentPeak: null } : (history || {});
  const start = Math.max(1, Number(s.warmup_start_cap) || 1);
  const step = Math.max(0, Number(s.warmup_increment) || 0);
  let cap = Math.min(DAILY_CEILING, Number(s.daily_cap) || 0);
  if (s.warmup_enabled) cap = Math.min(cap, start + step * Math.max(0, Number(h.warmDays) || 0));
  if (h.recentPeak != null) cap = Math.min(cap, rampLimit(s, h.recentPeak));
  if (campaignLimit) cap = Math.min(cap, campaignLimit);
  // Careful mode (reputation.js): half the usual number while the spam-rate signs are up.
  if (h.careful?.on && cap > 0) cap = Math.max(1, Math.floor(cap / 2));
  return Math.max(0, Math.floor(cap));
}

/** The most a day may send given the busiest recent day: never below the Day 1 limit. */
export function rampLimit(s, recentPeak) {
  const start = Math.max(1, Number(s.warmup_start_cap) || 1);
  const step = Math.max(0, Number(s.warmup_increment) || 0);
  const peak = Math.max(0, Number(recentPeak) || 0);
  return Math.max(start, peak + step, Math.ceil(peak * RAMP_FACTOR));
}

/** Seconds to wait before the next email: spread the remaining quota across the window, with jitter. */
export function nextGapSeconds(s, { remainingToday, minutesLeft }, rand = Math.random) {
  const min = Number(s.min_delay_sec) || 60;
  const max = Math.max(min, Number(s.max_delay_sec) || 900);
  let base;
  if (s.spread_evenly && remainingToday > 0 && minutesLeft > 0) base = (minutesLeft * 60) / remainingToday;
  else base = min + rand() * (max - min);
  const jittered = base * (0.7 + rand() * 0.6);
  return Math.round(Math.min(max, Math.max(min, jittered)));
}

/**
 * When a follow-up `delayDays` after `from` should go out: that day at a random time inside the
 * window (people don't reply at exactly the same minute every day), moved to the next allowed day if needed.
 */
export function followUpTime(from, delayDays, s, rand = Math.random) {
  const tz = s.timezone || 'Australia/Sydney';
  const start = toMinutes(s.start_time);
  const end = toMinutes(s.end_time);
  const latest = Math.max(start + 15, end - 45);
  const base = new Date(from.getTime() + Math.max(0, delayDays) * 86400000);
  const first = zonedParts(base, tz);
  for (let i = 0; i < 70; i += 1) {
    // Day by day from the due date, past weekends, holidays and the Christmas break.
    const p = i === 0 ? first : dayAfter(first, i, tz);
    if (!isSendingDay(p, s)) continue;
    const minute = Math.floor(start + 20 + rand() * Math.max(1, latest - start - 20));
    const at = zonedTimeToUtc(p.year, p.month, p.day, Math.floor(minute / 60), minute % 60, tz);
    if (at > from) return at;
  }
  return base;
}

/**
 * Roughly when `count` more emails will all have gone out: walks forward through the sending days,
 * using each day's limit (warm-up ramp, the busiest-recent-day limit, days off).
 * stats: { sentToday, warmDays, recentPeak } (sendingHistory plus today's count; `sendingDays` is
 * read as warmDays). Returns { date: 'YYYY-MM-DD' (local), days: sending days needed, startsToday } or null.
 */
export function estimateFinish(count, s, stats = {}, now = new Date()) {
  if (!(count > 0) || !(s.days || []).length) return null;
  const sentToday = Number(stats.sentToday) || 0;
  const tz = s.timezone || 'Australia/Sydney';
  const end = toMinutes(s.end_time);
  const today = zonedParts(now, tz);
  let left = count;
  let warm = Number(stats.warmDays ?? stats.sendingDays) || 0;
  let peak = stats.recentPeak == null ? null : Number(stats.recentPeak) || 0;
  let used = 0;
  let startsToday = false;
  for (let i = 0; i < 400; i += 1) {
    // Step a day at a time from local noon, so daylight-saving changes can't skip a date.
    const p = i === 0 ? today : dayAfter(today, i, tz);
    if (!isSendingDay(p, s)) continue;
    const cap = effectiveDailyCap(s, { warmDays: warm, recentPeak: peak });
    let room;
    if (i === 0) {
      room = p.minutes >= end ? 0 : Math.max(0, cap - sentToday);
      if (room > 0) startsToday = true;
      if (sentToday > 0 || room > 0) {
        warm += 1;
        if (peak != null) peak = Math.max(peak, sentToday + Math.min(room, left));
      }
    } else {
      room = cap;
      warm += 1;
      if (peak != null) peak = Math.max(peak, Math.min(room, left));
    }
    if (room <= 0) continue;
    used += 1;
    left -= room;
    if (left <= 0) return { date: p.dateKey, days: used, startsToday };
  }
  return null;
}
