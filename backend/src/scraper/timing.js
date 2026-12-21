// Timing: what the "why now" signs (refresh.js) add to a lead's score, and the times of year each sector
// plans its campaigns, which the Overview shows as "Good time to email". Pure functions, no database, so
// they're easy to test. Nothing here starts a search or sends anything.

import { VERTICALS } from './taxonomy.js';

// Points each sign adds to a lead's score. A change in the business (a new space, new owners, a new name,
// a launch, an anniversary) is when a brand commissions new pictures and films, so it counts for most; a
// dated website only a little. At most TIMING_MAX in all, so timing lifts a good lead but never makes one.
export const TIMING_POINTS = {
  new_location: 8,
  new_marketing_lead: 8, // a new marketing, brand or content lead (their own site, or the trade press): src/watch/
  new_owner: 7,
  new_name: 7,
  holding_page: 7,
  anniversary: 6,
  hiring_content: 6, // job ads for marketing or content roles on their own careers page
  new_leader: 5, // a new CEO, managing director or general manager
  new_collection: 4,
  new_stockist: 3,
  old_builder: 2,
  not_mobile: 2,
  not_secure: 2,
  new_website: 2,
  old_copyright: 1,
};
export const TIMING_MAX = 10;

/** The points a lead's "why now" signs add to its score, strongest first: [{ key, label, points }]. */
export function timingPoints(whyNow) {
  const signs = (Array.isArray(whyNow) ? whyNow : []).filter((s) => s && TIMING_POINTS[s.key]);
  const seen = new Set();
  const out = [];
  let left = TIMING_MAX;
  for (const s of [...signs].sort((a, b) => TIMING_POINTS[b.key] - TIMING_POINTS[a.key])) {
    if (seen.has(s.key) || left <= 0) continue;
    seen.add(s.key);
    const points = Math.min(TIMING_POINTS[s.key], left);
    left -= points;
    out.push({ key: s.key, label: String(s.label || s.key), points });
  }
  return out;
}

/** How a sign's points read among a lead's score reasons: "+8 why now: opening a new location". */
export function timingSignal(p) {
  const label = p.label.charAt(0).toLowerCase() + p.label.slice(1);
  return `+${p.points} why now: ${label}`;
}

// When each sector plans its campaigns, as the weeks to email it: a shoot booked in these weeks is ready
// before the campaign goes live. Dates are 'MM-DD' in Sydney, both days included, and a season may run
// over the new year. These are starting points for the owner to check and change in Settings → Sending.
export const DEFAULT_SEASONS = [
  { label: 'Mother’s Day', note: 'Campaigns go live in late April', from: '01-15', to: '03-15', sectors: ['fragrance', 'beauty', 'luxury', 'fashion', 'leather'] },
  { label: 'Australian Fashion Week', note: 'Shows in Sydney in May', from: '02-01', to: '03-31', sectors: ['fashion', 'leather', 'beauty'] },
  { label: 'Spring/Summer collections', note: 'Collections launch in August and September', from: '04-01', to: '05-31', sectors: ['fashion', 'leather', 'outdoor'] },
  { label: 'Father’s Day', note: 'Campaigns go live in mid-August', from: '05-15', to: '07-10', sectors: ['fragrance', 'luxury', 'leather', 'fashion', 'wine', 'consumer_tech'] },
  { label: 'Sydney Contemporary', note: 'The art fair in September', from: '06-01', to: '07-31', sectors: ['art'] },
  { label: 'Christmas', note: 'Gift campaigns go live in November', from: '08-01', to: '09-30', sectors: ['fragrance', 'beauty', 'luxury', 'leather', 'fashion', 'wine', 'consumer_tech'] },
  { label: 'Summer season', note: 'Summer campaigns from December', from: '08-15', to: '10-15', sectors: ['hotels', 'yachting', 'clubs', 'wine'] },
  { label: 'Autumn/Winter collections', note: 'Collections launch in February and March', from: '10-01', to: '11-15', sectors: ['fashion', 'leather', 'outdoor'] },
  { label: 'Valentine’s Day', note: 'Campaigns go live in late January', from: '10-15', to: '11-30', sectors: ['fragrance', 'beauty', 'luxury'] },
];
export const MAX_SEASONS = 30;

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const isMonthDay = (v) => {
  const m = /^(\d{2})-(\d{2})$/.exec(String(v || ''));
  return Boolean(m) && Number(m[1]) >= 1 && Number(m[1]) <= 12 && Number(m[2]) >= 1 && Number(m[2]) <= DAYS_IN_MONTH[Number(m[1]) - 1];
};
const plainLine = (v, max) => String(v || '').replace(/[<>\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

/**
 * The season settings as they can be kept: { enabled, windows: [{ label, note, from, to, sectors }] }.
 * `strict` (saving from Settings) turns a season without a name, a sector or real dates into a 400 with a
 * clear message; otherwise (what was stored before) such a season is left out.
 */
export function cleanSeasons(value, { strict = false } = {}) {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const out = { enabled: v.enabled === undefined ? true : Boolean(v.enabled), windows: [] };
  const list = Array.isArray(v.windows) ? v.windows : DEFAULT_SEASONS;
  if (strict && list.length > MAX_SEASONS) throw badRequest(`Keep at most ${MAX_SEASONS} seasons.`);
  for (const [i, w] of list.slice(0, MAX_SEASONS).entries()) {
    const label = plainLine(w?.label, 60);
    const sectors = [...new Set((Array.isArray(w?.sectors) ? w.sectors : []).map(String))].filter((k) => k in VERTICALS);
    const problem = (!label && 'a name') || (!sectors.length && 'at least one sector')
      || ((!isMonthDay(w?.from) || !isMonthDay(w?.to)) && 'a first and a last day');
    if (problem) {
      if (strict) throw badRequest(`Season ${i + 1}${label ? ` (${label})` : ''} needs ${problem}.`);
      continue;
    }
    out.windows.push({ label, note: plainLine(w.note, 120), from: w.from, to: w.to, sectors });
  }
  return out;
}

const DAY = 86400000;

/** A date's day in a time zone, as a whole number of days (for counting days between dates) and 'YYYY-MM-DD'. */
function zonedDay(now, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]));
  return { year: parts.year, day: Date.UTC(parts.year, parts.month - 1, parts.day) / DAY };
}
const dayOf = (year, md) => Date.UTC(year, Number(md.slice(0, 2)) - 1, Number(md.slice(3))) / DAY;
const isoOf = (day) => new Date(day * DAY).toISOString().slice(0, 10);

/**
 * The seasons on a day (Sydney by default): `active`, each with the day it ends and the days left, soonest end
 * first; and `upcoming`, each with the day it starts and the days until then, soonest first.
 */
export function seasonsAt(windows, now = new Date(), tz = 'Australia/Sydney') {
  const today = zonedDay(now, tz);
  const active = [];
  const upcoming = [];
  for (const w of Array.isArray(windows) ? windows : []) {
    if (!isMonthDay(w?.from) || !isMonthDay(w?.to)) continue;
    // The times it runs around today: last year's (which may run into this year), this year's and next year's.
    const runs = [today.year - 1, today.year, today.year + 1].map((y) => {
      const start = dayOf(y, w.from);
      const end = w.to >= w.from ? dayOf(y, w.to) : dayOf(y + 1, w.to);
      return { start, end };
    });
    const now0 = runs.find((r) => r.start <= today.day && today.day <= r.end);
    if (now0) active.push({ ...w, ends: isoOf(now0.end), days_left: now0.end - today.day });
    else {
      const next = runs.find((r) => r.start > today.day);
      if (next) upcoming.push({ ...w, starts: isoOf(next.start), starts_in: next.start - today.day });
    }
  }
  active.sort((a, b) => a.days_left - b.days_left);
  upcoming.sort((a, b) => a.starts_in - b.starts_in);
  return { today: isoOf(today.day), active, upcoming };
}
