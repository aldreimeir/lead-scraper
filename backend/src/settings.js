import { query } from './db.js';
import { config } from './config.js';
import { dropSignoffName, dropSignoffNameInDesign } from './email/signature.js';
import { cleanSeasons, DEFAULT_SEASONS, timingPoints, timingSignal } from './scraper/timing.js';
import { cleanFirstLines, DEFAULT_FIRST_LINES } from './email/first-line.js';
import { cleanNightlySearch } from './jobs/nightly.js';

// The signature before the Human Studios layout. Kept to recognise one nobody changed.
const OLD_DEFAULT_SIGNATURE = 'Human Studios\nCreative & brand studio, Sydney\nhumanstudios.co';

// The booking link. Emails link to the cal.com calendar (CAL_BOOKING_URL) until the studio's own scheduler can
// take bookings: the first time Google Calendar works for the booking page on humanstudios.co
// (BOOKING_PAGE_URL), useBookingPageLink moves a cal.com link there, once.
export const CAL_BOOKING_URL = 'https://cal.com/human.studios/initial-consultation';
export const BOOKING_PAGE_URL = 'https://www.humanstudios.co/pages/book-a-call';

// Every tunable lives here with a conservative, deliverability-first default.
export const DEFAULT_SETTINGS = {
  sender: {
    from_name: '', // empty = use the Gmail account's display name
    first_name: '', // used for {{sender_first_name}} where an email mentions the sender by name
    // Goes straight under the closing "Best," (see email/signature.js), so it starts with a name. The
    // sender's own name and mobile number are added in Settings, never here: this repository is public.
    signature: 'HUMAN STUDIOS\nEMAIL. hello@humanstudios.co\nWEB. www.humanstudios.co',
    reply_to: '', // empty = replies come back to the sending mailbox; otherwise an address on the same domain
    // "Book a call: <link>" above the closing line of every email (email/signature.js). Plain text, which
    // email apps turn into a link by themselves: a button would need HTML, which pushes cold email into
    // Promotions. Empty = no booking line. booking_first_emails = false keeps it to follow-ups.
    booking_url: CAL_BOOKING_URL,
    booking_label: 'Book a call',
    booking_first_emails: true,
    // The DKIM selector set up in Google Admin (Gmail → Authenticate email): "google" unless another was chosen.
    dkim_selector: 'google',
  },
  compliance: {
    // Australian Spam Act 2003 requires a functional unsubscribe facility. A reply-based
    // opt-out reads like a normal 1:1 email and keeps the body free of extra links.
    include_opt_out: true,
    opt_out_text: 'If this isn\'t relevant, just reply "unsubscribe" and I won\'t contact you again.',
    // RFC 8058 one-click header. Lets Gmail/Outlook offer "Unsubscribe" instead of "Report spam".
    list_unsubscribe_header: true,
    // A site that says "no unsolicited email" hasn't consented (Spam Act), so it's never emailed. Always on.
    skip_no_solicit: true,
  },
  sending: {
    paused: false,
    auto_paused_reason: '',
    timezone: 'Australia/Sydney',
    days: [1, 2, 3, 4, 5], // Mon-Fri (0 = Sunday)
    start_time: '08:30',
    end_time: '17:00',
    daily_cap: 40,
    hourly_cap: 12,
    min_delay_sec: 75,
    max_delay_sec: 900,
    spread_evenly: true,
    warmup_enabled: true,
    warmup_start_cap: 10,
    warmup_increment: 3,
    per_domain_daily_cap: 2,
    // Pause sending when bounces reach this share of the last 7 days' emails (from 20 emails).
    bounce_pause_rate: 0.03,
    // Pause sending when opt-outs and "not interested" replies reach this share of the last 7 days'
    // emails (from 20 emails and 3 opt-outs): the nearest thing to spam reports, which Gmail never shares.
    complaint_pause_rate: 0.05,
    // Days off: NSW public holidays, and a Christmas break ('MM-DD', inclusive, may wrap the new year).
    skip_public_holidays: true,
    quiet_enabled: true,
    quiet_start: '12-22',
    quiet_end: '01-05',
  },
  scraper: {
    respect_robots: false,
    blocked_domains: [],
    // At most this many requests a month to the paid search APIs (src/scraper/sources/quota.js): their free
    // amounts by default (Google Places Text Search: 1,000; Brave Search: about 1,000 with its $5 monthly credit).
    places_monthly_limit: 1000,
    brave_monthly_limit: 1000,
    // Hunter (src/enrich/hunter.js) finds the people at a lead's business and checks their addresses. It's off until
    // switched on, and needs HUNTER_API_KEY. The limits start low (Hunter's free plan, to confirm on hunter.io/pricing).
    hunter_enabled: false,
    hunter_search_monthly_limit: 25,
    hunter_verify_monthly_limit: 50,
  },
  // The nightly search (src/jobs/nightly.js): between these times (the sending time zone, Sydney) the
  // server runs a search, and stops it at the end time. `search` is what it looks for, chosen on the Find
  // page (sectors, lead types, areas, keywords, sources, quality bar and switches; cleanNightlySearch).
  // Null: it repeats the most recent search started by hand, so a new search changes it.
  nightly: {
    enabled: true,
    start: '01:30',
    end: '07:00',
    search: null,
  },
  // Change tracking (src/watch/): each saved lead's own website read again every `every_days` days, to date what
  // makes now a good time to write (a new marketing lead, job ads, a new collection, store or website).
  watch: {
    enabled: true,
    every_days: 30,
  },
  // Trade press job moves (src/watch/press.js): free news feeds read every 6 hours for appointments at saved leads.
  // Each is the title's standard feed address; Settings → Data sources shows whether each one answers.
  press: {
    enabled: true,
    feeds: [
      'https://mumbrella.com.au/feed/',
      'https://www.bandt.com.au/feed/',
      'https://campaignbrief.com/feed/',
      'https://www.mediaweek.com.au/feed/',
      'https://insideretail.com.au/feed/',
      'https://www.marketingmag.com.au/feed/',
    ],
  },
  // Alert emails to the owner (src/alerts.js) when a search fails, sending pauses itself, careful mode
  // starts or the booking page loses the calendar. `email` empty: they go to the connected mailbox (hello@).
  alerts: {
    enabled: true,
    email: '',
  },
  // How a suggested first line ends, by sector (src/email/first-line.js): a published project close to theirs.
  // Only what humanstudios.co's credits say. A suggestion is used only when the owner chooses it in the lead panel.
  first_lines: DEFAULT_FIRST_LINES,
  // When each sector plans its campaigns (src/scraper/timing.js), shown on the Overview as "Good time to
  // email". It only shows them: nothing starts or sends by itself. Dates are 'MM-DD' in Sydney.
  seasons: {
    enabled: true,
    windows: DEFAULT_SEASONS,
  },
  // The booking page (src/booking/): the times people can book a call, in `timezone`, less whatever is
  // busy on the connected Google Calendar. Every weekday (Monday to Friday) is open up to the end of the
  // month a year ahead, except past ones, NSW public holidays and dates with no time left; Saturdays and
  // Sundays are closed (src/booking/slots.js). There is no setting for that. Each booking is an event on the calendar with the person invited.
  booking: {
    enabled: true,
    title: 'Initial consultation',
    description: 'A first conversation about your brand and what you have in mind.',
    duration_minutes: 30,
    slot_minutes: 30, // a call can start every this many minutes
    timezone: 'Australia/Sydney',
    start_time: '09:00', // the first call starts at this time
    end_time: '16:00', // and the last one ends by this time
    buffer_minutes: 0, // kept free before and after every busy time
    locations: ['meet', 'phone'], // meet (Google Meet video call) | phone | in_person
    in_person_address: '',
    busy_calendars: [], // other calendars whose busy times count too, besides the connected one
    page_url: BOOKING_PAGE_URL, // where the booking page is: the link to change or cancel a call goes there
  },
};

export const BOOKING_LOCATIONS = ['meet', 'phone', 'in_person'];

let cache = null;
let cacheAt = 0;

function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }

function deepMerge(base, patch) {
  if (!isObj(base) || !isObj(patch)) return patch === undefined ? base : patch;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = isObj(v) && isObj(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

export async function getSettings({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cacheAt < 5000) return cache;
  const { rows } = await query("SELECT key, value FROM settings WHERE key NOT LIKE 'state:%'");
  let merged = structuredClone(DEFAULT_SETTINGS);
  for (const r of rows) {
    if (r.key in merged) merged[r.key] = deepMerge(merged[r.key], r.value);
    else merged[r.key] = r.value;
    // The sectors' first lines are kept as saved, so one emptied in Settings doesn't come back from the defaults.
    if (r.key === 'first_lines' && r.value?.projects) merged.first_lines.projects = r.value.projects;
  }
  enforceRules(merged);
  cache = merged;
  cacheAt = Date.now();
  return merged;
}

const LIMITS = {
  'sending.daily_cap': [1, 100], // the sender never goes above 100 a day, whatever was saved before
  'sending.hourly_cap': [1, 100],
  'sending.min_delay_sec': [20, 3600],
  'sending.max_delay_sec': [30, 7200],
  'sending.warmup_start_cap': [1, 50],
  'sending.warmup_increment': [0, 50],
  'sending.per_domain_daily_cap': [1, 20],
  'sending.bounce_pause_rate': [0.01, 0.2],
  'sending.complaint_pause_rate': [0.01, 0.2],
  'booking.duration_minutes': [10, 180],
  'booking.slot_minutes': [5, 120],
  'booking.buffer_minutes': [0, 120],
  'scraper.places_monthly_limit': [0, 100000],
  'scraper.brave_monthly_limit': [0, 100000],
  'scraper.hunter_search_monthly_limit': [0, 100000],
  'scraper.hunter_verify_monthly_limit': [0, 100000],
  'watch.every_days': [7, 90],
};

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d$/; // 'HH:MM', 24-hour
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Is this address on the sending domain (humanstudios.co or one of its subdomains)? */
export function onSenderDomain(email, domain = config.sender.domain) {
  const d = String(email || '').trim().toLowerCase().split('@')[1] || '';
  return Boolean(domain) && (d === domain || d.endsWith(`.${domain}`));
}

/** An IANA time zone this server knows, like Australia/Sydney. */
export function validTimeZone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-AU', { timeZone: tz }).format(0); // eslint-disable-line no-new
    return true;
  } catch {
    return false;
  }
}

/** 'MM-DD' with a real day of the month. */
export function validMonthDay(v) {
  const m = /^(\d{2})-(\d{2})$/.exec(String(v || ''));
  if (!m) return false;
  const month = Number(m[1]);
  const day = Number(m[2]);
  return month >= 1 && month <= 12 && day >= 1 && day <= DAYS_IN_MONTH[month - 1];
}

// News feed addresses for the trade press reader: whole web addresses, at most 12, each once.
function cleanFeeds(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[\s,]+/);
  const out = [];
  for (const raw of list) {
    const s = String(raw ?? '').trim();
    if (!s) continue;
    let url;
    try { url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); } catch { url = null; }
    if (!url || !['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.') || s.length > 300 || url.username || url.password) {
      throw badRequest(`“${s.slice(0, 80)}” isn’t a feed address. Enter each one in full, like https://example.com.au/feed/.`);
    }
    url.hash = '';
    if (!out.includes(url.href)) out.push(url.href);
  }
  if (out.length > 12) throw badRequest('Add up to 12 news feeds.');
  return out;
}

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

const SHORTENER_HOSTS = /(^|\.)(bit\.ly|tinyurl\.com|goo\.gl|ow\.ly|t\.co|buff\.ly|rebrand\.ly|cutt\.ly|is\.gd|shorturl\.at|tiny\.cc|lnkd\.in)$/i;

/**
 * The booking link as it will be written in every email: the full https address, without tracking
 * parameters (utm_… make a link look like marketing). Empty means no booking line. A link shortener
 * is refused: shortened links are a strong spam signal.
 */
export function cleanBookingUrl(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  let url;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`); } catch { url = null; }
  if (!url || !/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) {
    throw badRequest('Enter the whole booking link, like https://www.humanstudios.co/pages/book-a-call, or leave it empty.');
  }
  if (SHORTENER_HOSTS.test(url.hostname)) throw badRequest('Use the full booking link: shortened links (bit.ly and the like) are a strong spam signal.');
  url.protocol = 'https:';
  for (const k of [...url.searchParams.keys()]) if (/^utm_/i.test(k)) url.searchParams.delete(k);
  url.hash = '';
  const out = url.href;
  if (out.length > 300) throw badRequest('That booking link is too long for an email. Use the shorter page address your calendar app gives you.');
  return out;
}

// Rules that hold whatever was saved: safeguards that can't be switched off, and stored numbers
// kept inside today's limits (an old daily limit of 500 reads as 100).
function enforceRules(s) {
  s.compliance.include_opt_out = true;
  s.compliance.skip_no_solicit = true;
  // Gmail's own Unsubscribe button turns would-be spam reports into unsubscribes. Always on.
  s.compliance.list_unsubscribe_header = true;
  for (const [path, [lo, hi]] of Object.entries(LIMITS)) {
    const [section, key] = path.split('.');
    const v = Number(s[section]?.[key]);
    s[section][key] = Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : DEFAULT_SETTINGS[section][key];
  }
  if (s.sender.reply_to && !onSenderDomain(s.sender.reply_to)) s.sender.reply_to = '';
  for (const k of ['quiet_start', 'quiet_end']) if (!validMonthDay(s.sending[k])) s.sending[k] = DEFAULT_SETTINGS.sending[k];
  s.nightly.enabled = Boolean(s.nightly.enabled);
  for (const k of ['start_time', 'end_time']) if (!CLOCK_RE.test(String(s.booking[k]))) s.booking[k] = DEFAULT_SETTINGS.booking[k];
  if (!validTimeZone(s.booking.timezone)) s.booking.timezone = DEFAULT_SETTINGS.booking.timezone;
  if (!Array.isArray(s.booking.locations) || !s.booking.locations.some((l) => BOOKING_LOCATIONS.includes(l))) s.booking.locations = DEFAULT_SETTINGS.booking.locations;
  // Booking settings that are gone (the weekdays, notice, days ahead, calls a day and the holiday switch:
  // every weekday is open now, except past ones, holidays and full ones) are dropped from what was saved.
  for (const k of Object.keys(s.booking)) if (!(k in DEFAULT_SETTINGS.booking)) delete s.booking[k];
  if (!Array.isArray(s.booking.busy_calendars)) s.booking.busy_calendars = [];
  for (const k of ['start', 'end']) if (!CLOCK_RE.test(String(s.nightly[k]))) s.nightly[k] = DEFAULT_SETTINGS.nightly[k];
  if (s.nightly.start === s.nightly.end) Object.assign(s.nightly, { start: DEFAULT_SETTINGS.nightly.start, end: DEFAULT_SETTINGS.nightly.end });
  s.nightly.search = cleanNightlySearch(s.nightly.search);
  s.seasons = cleanSeasons(s.seasons);
  s.first_lines = cleanFirstLines(s.first_lines);
  return s;
}

const plainLine = (v, max) => String(v || '').replace(/[<>\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** The booking page's settings as they can be saved (section 'booking'). */
function cleanBookingPatch(out) {
  for (const k of Object.keys(out)) if (!(k in DEFAULT_SETTINGS.booking)) delete out[k];
  if ('enabled' in out) out.enabled = Boolean(out.enabled);
  if ('title' in out) out.title = plainLine(out.title, 80) || DEFAULT_SETTINGS.booking.title;
  if ('description' in out) out.description = String(out.description || '').replace(/[<>]/g, '').trim().slice(0, 500);
  if ('timezone' in out && !validTimeZone(out.timezone)) throw badRequest('Choose a time zone like Australia/Sydney.');
  for (const t of ['start_time', 'end_time']) {
    if (t in out && !CLOCK_RE.test(String(out[t]))) throw badRequest('Enter the booking hours as hours and minutes, like 09:00.');
  }
  if ('locations' in out) {
    out.locations = BOOKING_LOCATIONS.filter((l) => (Array.isArray(out.locations) ? out.locations : []).includes(l));
    if (!out.locations.length) throw badRequest('Pick at least one way to meet: a video call, a phone call or in person.');
  }
  if ('in_person_address' in out) out.in_person_address = plainLine(out.in_person_address, 200);
  if ('busy_calendars' in out) {
    out.busy_calendars = [...new Set((Array.isArray(out.busy_calendars) ? out.busy_calendars : String(out.busy_calendars || '').split(/[\s,;]+/))
      .map((c) => String(c).trim().toLowerCase()).filter(Boolean))];
    const bad = out.busy_calendars.find((c) => !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(c));
    if (bad) throw badRequest(`“${bad}” isn’t a calendar address. Use the calendar’s email address or its ID from Google Calendar’s settings.`);
    if (out.busy_calendars.length > 10) throw badRequest('Add at most 10 other calendars.');
  }
  if ('page_url' in out) {
    let url = null;
    try { url = new URL(String(out.page_url || '').trim()); } catch { url = null; }
    if (!url || url.protocol !== 'https:') throw badRequest('Enter the booking page’s full https address, like https://www.humanstudios.co/pages/book-a-call.');
    url.hash = '';
    url.search = '';
    out.page_url = url.href;
  }
  return out;
}

function clampPatch(section, patch) {
  const out = { ...patch };
  for (const [k, v] of Object.entries(out)) {
    const lim = LIMITS[`${section}.${k}`];
    if (lim && v !== undefined && v !== null) {
      const n = Number(v);
      out[k] = Number.isFinite(n) ? Math.min(lim[1], Math.max(lim[0], n)) : DEFAULT_SETTINGS[section][k];
    }
  }
  if (section === 'compliance') {
    // Spam Act 2003 s18: every commercial email needs a working unsubscribe facility. Always on.
    if ('include_opt_out' in out) out.include_opt_out = true;
    // A published "no unsolicited email" notice means no consent: those leads are never emailed.
    if ('skip_no_solicit' in out) out.skip_no_solicit = true;
    // One-click unsubscribe keeps spam reports down: people unsubscribe instead of reporting.
    if ('list_unsubscribe_header' in out) out.list_unsubscribe_header = true;
    if ('opt_out_text' in out) {
      const t = String(out.opt_out_text || '').trim().slice(0, 300);
      out.opt_out_text = /unsubscribe|opt[ -]?out|remove|stop/i.test(t) ? t : DEFAULT_SETTINGS.compliance.opt_out_text;
    }
  }
  if (section === 'sender') {
    if ('from_name' in out) out.from_name = String(out.from_name || '').replace(/[<>"\r\n]/g, '').trim().slice(0, 80);
    if ('reply_to' in out) {
      // Replies should come back to humanstudios.co: a Reply-To on another domain is a phishing signal
      // to spam filters, and replies sent there would never reach the inbox check.
      const v = String(out.reply_to || '').trim();
      if (v && !EMAIL_RE.test(v)) throw badRequest('Enter a full Reply-To address, or leave it empty.');
      if (v && !onSenderDomain(v)) throw badRequest(`The Reply-To has to be an address @${config.sender.domain}, or empty so replies come back to ${config.sender.expectedEmail}.`);
      out.reply_to = v;
    }
    if ('dkim_selector' in out) {
      const v = String(out.dkim_selector || '').trim().toLowerCase().replace(/\._domainkey(\..*)?$/, '');
      out.dkim_selector = /^[a-z0-9]([a-z0-9_-]{0,61}[a-z0-9])?$/.test(v) ? v : DEFAULT_SETTINGS.sender.dkim_selector;
    }
    if ('signature' in out) out.signature = String(out.signature || '').slice(0, 1000);
    if ('booking_url' in out) out.booking_url = cleanBookingUrl(out.booking_url);
    if ('booking_label' in out) out.booking_label = String(out.booking_label || '').replace(/[<>{}\s]+/g, ' ').trim().slice(0, 60);
    if ('booking_first_emails' in out) out.booking_first_emails = Boolean(out.booking_first_emails);
    if ('first_name' in out) out.first_name = String(out.first_name || '').replace(/[<>{}\r\n]/g, '').trim().slice(0, 40);
  }
  if (section === 'scraper') {
    for (const k of ['places_monthly_limit', 'brave_monthly_limit', 'hunter_search_monthly_limit', 'hunter_verify_monthly_limit']) {
      if (k in out) out[k] = Math.round(out[k]);
    }
    if ('hunter_enabled' in out) out.hunter_enabled = Boolean(out.hunter_enabled);
  }
  if (section === 'scraper' && 'blocked_domains' in out) {
    out.blocked_domains = (Array.isArray(out.blocked_domains) ? out.blocked_domains : String(out.blocked_domains || '').split(/[\s,]+/))
      .map((d) => String(d).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '').trim())
      .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)).slice(0, 2000);
  }
  if (section === 'booking') cleanBookingPatch(out);
  if (section === 'seasons') {
    for (const k of Object.keys(out)) if (!['enabled', 'windows'].includes(k)) delete out[k];
    if ('enabled' in out) out.enabled = Boolean(out.enabled);
    if ('windows' in out) {
      if (!Array.isArray(out.windows)) throw badRequest('Send the seasons as a list.');
      out.windows = cleanSeasons({ windows: out.windows }, { strict: true }).windows;
    }
  }
  if (section === 'watch') {
    for (const k of Object.keys(out)) if (!(k in DEFAULT_SETTINGS.watch)) delete out[k];
    if ('enabled' in out) out.enabled = Boolean(out.enabled);
    if ('every_days' in out) out.every_days = Math.round(out.every_days);
  }
  if (section === 'press') {
    for (const k of Object.keys(out)) if (!(k in DEFAULT_SETTINGS.press)) delete out[k];
    if ('enabled' in out) out.enabled = Boolean(out.enabled);
    if ('feeds' in out) out.feeds = cleanFeeds(out.feeds);
  }
  if (section === 'alerts') {
    for (const k of Object.keys(out)) if (!(k in DEFAULT_SETTINGS.alerts)) delete out[k];
    if ('enabled' in out) out.enabled = Boolean(out.enabled);
    if ('email' in out) {
      const v = String(out.email || '').trim();
      if (v && (v.length > 254 || !EMAIL_RE.test(v))) throw badRequest('Enter a full email address for alerts, or leave it empty to use hello@.');
      out.email = v;
    }
  }
  if (section === 'nightly') {
    for (const k of Object.keys(out)) if (!(k in DEFAULT_SETTINGS.nightly)) delete out[k];
    if ('enabled' in out) out.enabled = Boolean(out.enabled);
    for (const t of ['start', 'end']) {
      if (t in out && !CLOCK_RE.test(String(out[t]))) throw badRequest('Enter the nightly search times as hours and minutes, like 01:30.');
    }
    if ('search' in out) out.search = cleanNightlySearch(out.search, { strict: true });
  }
  if (section === 'sending') {
    for (const t of ['start_time', 'end_time']) {
      if (t in out && !CLOCK_RE.test(String(out[t]))) delete out[t];
    }
    for (const t of ['quiet_start', 'quiet_end']) {
      if (t in out && !validMonthDay(out[t])) delete out[t];
    }
    for (const t of ['skip_public_holidays', 'quiet_enabled', 'warmup_enabled', 'spread_evenly']) {
      if (t in out) out[t] = Boolean(out[t]);
    }
    if ('days' in out) {
      out.days = Array.isArray(out.days)
        ? [...new Set(out.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
        : DEFAULT_SETTINGS.sending.days;
    }
  }
  return out;
}

export async function updateSettings(patch) {
  const current = await getSettings({ fresh: true });
  for (const [section, value] of Object.entries(patch || {})) {
    if (!(section in DEFAULT_SETTINGS) || !isObj(value)) continue;
    // The first lines are saved whole: a sector whose line was emptied uses the general line, not the old one.
    const clean = section === 'first_lines' ? null : clampPatch(section, value);
    const next = section === 'first_lines'
      ? cleanFirstLines({ ...current.first_lines, ...value }, { strict: true })
      : deepMerge(current[section], clean);
    if (section === 'sending') {
      if (next.max_delay_sec < next.min_delay_sec) next.max_delay_sec = next.min_delay_sec;
      if (!next.days?.length) next.days = DEFAULT_SETTINGS.sending.days;
      if (next.end_time <= next.start_time) next.end_time = DEFAULT_SETTINGS.sending.end_time;
    }
    if (section === 'booking') {
      const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
      if (minutes(next.end_time) - minutes(next.start_time) < next.duration_minutes) {
        throw badRequest('The booking hours need room for at least one call: the end time is too early.');
      }
      if (next.locations.includes('in_person') && !next.in_person_address) {
        throw badRequest('Add the address for calls in person, or untick “In person”.');
      }
    }
    if (section === 'nightly' && next.start === next.end) {
      throw badRequest('The nightly search needs an end time that’s different from its start time.');
    }
    // What the nightly search looks for is saved whole: a choice left out is gone, not kept from before.
    if (section === 'nightly' && 'search' in clean) next.search = clean.search;
    // eslint-disable-next-line no-await-in-loop
    await query(
      `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [section, JSON.stringify(next)],
    );
  }
  cache = null;
  return getSettings({ fresh: true });
}

// Internal state (not user-facing settings) stored in the same table.
export async function getState(key, fallback = null) {
  const { rows } = await query('SELECT value FROM settings WHERE key = $1', [`state:${key}`]);
  return rows[0] ? rows[0].value : fallback;
}

export async function setState(key, value) {
  await query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [`state:${key}`, JSON.stringify(value)],
  );
}

export function invalidateSettingsCache() { cache = null; }

// One-off changes to stored settings, each applied once (migrate.js runs these on every start).
const SETTINGS_MIGRATIONS = [
  {
    // The bounce pause moved from 5% to 3%. Saving any sending setting stores the whole section, so
    // the old default lives on in the database: move it too. A rate chosen later is left alone.
    id: '2026-12-bounce-pause-3pct',
    run: () => query(
      `UPDATE settings SET value = jsonb_set(value, '{bounce_pause_rate}', '0.03'::jsonb), updated_at = NOW()
       WHERE key = 'sending' AND value ? 'bounce_pause_rate' AND (value->>'bounce_pause_rate')::numeric = 0.05`,
    ),
  },
  {
    // Nightly searches used to stop at their number of leads; now they keep going until the end of the
    // night. If tonight's stopped at its number of leads and the night isn't over, it starts again.
    id: '2026-12-nightly-until-end',
    run: async () => {
      const last = (await query(
        `SELECT status, qualified, target_count, deadline_at FROM scrape_jobs WHERE origin = 'nightly'
         ORDER BY created_at DESC, id DESC LIMIT 1`,
      )).rows[0];
      if (last?.status === 'done' && last.qualified >= last.target_count && new Date(last.deadline_at) > new Date()) {
        await query(`DELETE FROM settings WHERE key = 'state:nightly'`);
      }
    },
  },
  {
    // Emails end at "Best," and the signature, which starts with the sender's name, goes straight under it.
    id: '2026-12-signature-under-sign-off',
    run: () => moveToSignatureLayout(),
  },
  {
    // "Why now" signs count in the score now (src/scraper/timing.js): leads found before get their points too.
    id: '2026-12-timing-in-score',
    run: () => addTimingToScores(),
  },
  {
    // Personal lines saved before there were suggestions were all typed by hand.
    id: '2026-12-personal-line-source',
    run: () => query(`UPDATE leads SET personal_line_source = 'written'
                      WHERE personal_line_source IS NULL AND COALESCE(TRIM(personal_line), '') <> ''`),
  },
];

/**
 * Adds the "why now" points to the score of leads found before they counted, with the reasons beside the rest
 * ("+8 why now: opening a new location"). A lead whose reasons already include them is left alone.
 */
export async function addTimingToScores() {
  const { rows } = await query(
    `SELECT id, why_now, signals FROM leads
     WHERE jsonb_typeof(why_now) = 'array' AND jsonb_array_length(why_now) > 0
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(signals) = 'array' THEN signals ELSE '[]'::jsonb END) s
                       WHERE s LIKE '%why now:%')`,
  );
  const ids = [];
  const adds = [];
  const extras = [];
  for (const l of rows) {
    const pts = timingPoints(l.why_now);
    if (!pts.length) continue;
    ids.push(l.id);
    adds.push(pts.reduce((sum, p) => sum + p.points, 0));
    extras.push(JSON.stringify(pts.map(timingSignal)));
  }
  for (let i = 0; i < ids.length; i += 1000) {
    // eslint-disable-next-line no-await-in-loop
    await query(
      `UPDATE leads l SET quality_score = LEAST(100, COALESCE(l.quality_score, 0) + v.add),
         signals = (CASE WHEN jsonb_typeof(l.signals) = 'array' THEN l.signals ELSE '[]'::jsonb END) || v.extra
       FROM unnest($1::int[], $2::int[], $3::jsonb[]) AS v(id, add, extra) WHERE l.id = v.id`,
      [ids.slice(i, i + 1000), adds.slice(i, i + 1000), extras.slice(i, i + 1000)],
    );
  }
  return ids.length;
}

const sameLink = (a, b) => {
  const bare = (u) => String(u || '').trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');
  return bare(a) === bare(b);
};

/**
 * The first time Google Calendar works for the booking page (connected and checked in Settings → Booking),
 * emails stop linking to the cal.com calendar and link to the booking page on humanstudios.co instead.
 * Only a link that is still the cal.com one moves, saved or the default (saving the sender settings stores
 * the whole section, so it often lives on in the database): a link someone chose is theirs, and an empty
 * one (no booking line) stays empty. It happens once, so a link chosen afterwards is left alone.
 */
export async function useBookingPageLink() {
  if (await getState('booking_page_link')) return false;
  const current = await getSettings({ fresh: true });
  const moved = sameLink(current.sender.booking_url, CAL_BOOKING_URL);
  if (moved) {
    await query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('sender', jsonb_build_object('booking_url', $1::text), NOW())
       ON CONFLICT (key) DO UPDATE SET value = settings.value || jsonb_build_object('booking_url', $1::text), updated_at = NOW()`,
      [BOOKING_PAGE_URL],
    );
    cache = null;
  }
  await setState('booking_page_link', { at: new Date().toISOString(), moved });
  return moved;
}

/**
 * Saved emails stop ending with the sender's first name ({{sender_first_name}} after "Best,"), since the
 * signature under them starts with the full name; a signature nobody changed takes the new layout.
 */
export async function moveToSignatureLayout() {
  await query(
    `UPDATE settings SET value = jsonb_set(value, '{signature}', to_jsonb($1::text)), updated_at = NOW()
     WHERE key = 'sender' AND value->>'signature' = $2`,
    [DEFAULT_SETTINGS.sender.signature, OLD_DEFAULT_SIGNATURE],
  );
  const saved = [
    { table: 'outreach_templates', text: 'body', design: 'builder_json' },
    { table: 'campaign_steps', text: 'body_text', design: 'builder' },
    { table: 'step_variants', text: 'body_text', design: null },
  ];
  for (const t of saved) {
    // eslint-disable-next-line no-await-in-loop
    const { rows } = await query(
      `SELECT id, ${t.text} AS text${t.design ? `, ${t.design} AS design` : ''} FROM ${t.table}
       WHERE ${t.text} LIKE '%sender_first_name%'${t.design ? ` OR ${t.design}::text LIKE '%sender_first_name%'` : ''}`,
    );
    for (const row of rows) {
      const text = dropSignoffName(row.text);
      const design = t.design && row.design ? dropSignoffNameInDesign(row.design) : null;
      const designChanged = Boolean(design) && JSON.stringify(design) !== JSON.stringify(row.design);
      if (text === row.text && !designChanged) continue;
      // eslint-disable-next-line no-await-in-loop
      await query(
        designChanged
          ? `UPDATE ${t.table} SET ${t.text} = $2, ${t.design} = $3 WHERE id = $1`
          : `UPDATE ${t.table} SET ${t.text} = $2 WHERE id = $1`,
        designChanged ? [row.id, text, JSON.stringify(design)] : [row.id, text],
      );
    }
  }
}

export async function migrateSettings() {
  const done = new Set(await getState('settings_migrations', []));
  for (const m of SETTINGS_MIGRATIONS) {
    if (done.has(m.id)) continue;
    // eslint-disable-next-line no-await-in-loop
    await m.run();
    done.add(m.id);
    // eslint-disable-next-line no-await-in-loop
    await setState('settings_migrations', [...done]);
  }
  cache = null;
}
