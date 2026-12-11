// When and how fast to send: Sydney business hours, warm-up ramp, daily/hourly caps and
// natural spacing between emails. Pure functions (time passed in) so they're easy to test.

export function zonedParts(date, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-AU', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    weekday: 'short', hour12: false,
  }).formatToParts(date).map((p) => [p.type, p.value]));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  const hour = Number(parts.hour) % 24;
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour, minute: Number(parts.minute),
    weekday, dateKey: `${parts.year}-${parts.month}-${parts.day}`, minutes: hour * 60 + Number(parts.minute),
  };
}

function offsetMinutes(date, timeZone) {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(date)
    .find((p) => p.type === 'timeZoneName')?.value || 'GMT';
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

/** Is `now` inside the sending window? Also returns minutes left today and the next opening. */
export function windowInfo(now, s) {
  const tz = s.timezone || 'Australia/Sydney';
  const p = zonedParts(now, tz);
  const start = toMinutes(s.start_time);
  const end = toMinutes(s.end_time);
  const dayOk = (s.days || []).includes(p.weekday);
  const open = dayOk && p.minutes >= start && p.minutes < end;
  let nextOpen = null;
  if (!open) {
    // Walk forward day by day to the next allowed day's start time.
    for (let i = 0; i < 8; i += 1) {
      const probe = new Date(now.getTime() + i * 86400000);
      const pp = zonedParts(probe, tz);
      if (!(s.days || []).includes(pp.weekday)) continue;
      const at = zonedTimeToUtc(pp.year, pp.month, pp.day, Math.floor(start / 60), start % 60, tz);
      if (at > now) { nextOpen = at; break; }
    }
  }
  return { open, minutesLeft: open ? end - p.minutes : 0, nextOpen, local: p };
}

/** Today's limit: the configured cap, ramped up from a low start while the mailbox warms up. */
export function effectiveDailyCap(s, sendingDaysSoFar, campaignLimit = null) {
  let cap = Number(s.daily_cap) || 0;
  if (s.warmup_enabled) cap = Math.min(cap, Number(s.warmup_start_cap) + Number(s.warmup_increment) * Math.max(0, sendingDaysSoFar));
  if (campaignLimit) cap = Math.min(cap, campaignLimit);
  return Math.max(0, Math.floor(cap));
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
  for (let i = 0; i < 10; i += 1) {
    const probe = new Date(base.getTime() + i * 86400000);
    const p = zonedParts(probe, tz);
    if (!(s.days || []).includes(p.weekday)) continue;
    const minute = Math.floor(start + 20 + rand() * Math.max(1, latest - start - 20));
    const at = zonedTimeToUtc(p.year, p.month, p.day, Math.floor(minute / 60), minute % 60, tz);
    if (at > from) return at;
  }
  return base;
}

/**
 * Roughly when `count` more emails will all have gone out: walks forward through the sending days,
 * using each day's warm-up cap. stats: { sentToday, sendingDays } (sending days before today).
 * Returns { date: 'YYYY-MM-DD' (local), days: sending days needed, startsToday } or null.
 */
export function estimateFinish(count, s, { sentToday = 0, sendingDays = 0 } = {}, now = new Date()) {
  if (!(count > 0) || !(s.days || []).length) return null;
  const tz = s.timezone || 'Australia/Sydney';
  const end = toMinutes(s.end_time);
  const today = zonedParts(now, tz);
  let left = count;
  let warm = sendingDays;
  let used = 0;
  let startsToday = false;
  for (let i = 0; i < 400; i += 1) {
    // Step a day at a time from local noon, so daylight-saving changes can't skip a date.
    const p = i === 0 ? today : zonedParts(zonedTimeToUtc(today.year, today.month, today.day + i, 12, 0, tz), tz);
    if (!(s.days || []).includes(p.weekday)) continue;
    let room;
    if (i === 0) {
      room = p.minutes >= end ? 0 : Math.max(0, effectiveDailyCap(s, warm) - sentToday);
      if (room > 0) startsToday = true;
      if (sentToday > 0 || room > 0) warm += 1;
    } else {
      room = effectiveDailyCap(s, warm);
      warm += 1;
    }
    if (room <= 0) continue;
    used += 1;
    left -= room;
    if (left <= 0) return { date: p.dateKey, days: used, startsToday };
  }
  return null;
}
