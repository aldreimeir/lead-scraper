// The booking page's calls: the times people can book (booking hours less the calendar's busy times),
// booking one (an event on the connected Google Calendar with the person invited), changing or
// cancelling it, and keeping up with changes made in Google Calendar itself. A booking is matched to
// a lead by email address or website, and stops that lead's sequences, like a reply does.
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { config } from '../config.js';
import { query, one, tx } from '../db.js';
import { randomId } from '../crypto.js';
import { getSettings, validTimeZone } from '../settings.js';
import { domainAcceptsMail } from '../email/verify.js';
import { rootDomain } from '../scraper/filters.js';
import { bookingRange, candidateSlots, freeSlots, withoutInterval } from './slots.js';
import { zonedParts } from '../email/policy.js';
import { raiseAlert } from '../alerts.js';
import {
  calendarConnection, calendarGeneration, freeBusy, insertEvent, patchEvent, deleteEvent, getEvent, meetUrlOf, noteCalendarResult,
} from './calendar.js';

export const STUDIO_NAME = 'Human Studios';
export const LOCATION_LABEL = { meet: 'Video call', phone: 'Phone call', in_person: 'In person' };
const MAX_UPCOMING_PER_PERSON = 2;
const MAX_BOOKINGS_PER_HOUR = 20; // more than this in an hour means something's wrong
// New bookings in any 24 hours. Each one makes Google email an invitation from our calendar to the
// address typed in, so past this the page stops taking them for a while, and Admin says so.
export const MAX_BOOKINGS_PER_DAY = 10;
const DAY_MS = 86400000;

export class BookingError extends Error {
  constructor(message, status = 400, code = 'invalid') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

// Webmail addresses say nothing about which brand someone is from.
const FREEMAIL = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'outlook.com.au', 'hotmail.com', 'hotmail.com.au', 'live.com', 'live.com.au',
  'msn.com', 'yahoo.com', 'yahoo.com.au', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me',
  'protonmail.com', 'pm.me', 'gmx.com', 'fastmail.com', 'zoho.com', 'bigpond.com', 'bigpond.net.au', 'optusnet.com.au',
  'iinet.net.au', 'tpg.com.au', 'internode.on.net', 'westnet.com.au', 'hey.com',
]);

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;
const line = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** A website as typed ("brand.com", "https://www.brand.com/about") → its root domain, or ''. */
function websiteDomain(v) {
  const s = line(v, 200);
  if (!s) return '';
  try {
    const host = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`).hostname.toLowerCase();
    return host.includes('.') ? rootDomain(host) || '' : '';
  } catch {
    return '';
  }
}

/** The booking form, checked and tidied. Throws a BookingError naming the field to fix. */
export function cleanBookingInput(input = {}, b) {
  const data = {
    name: line(input.name, 120),
    email: String(input.email || '').trim().toLowerCase().slice(0, 254),
    company: line(input.company, 160),
    website: line(input.website, 200),
    phone: line(input.phone, 40),
    notes: String(input.notes || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, '').replace(/[<>]/g, '').trim().slice(0, 2000),
    location: (b.locations || []).includes(input.location) ? input.location : (b.locations || ['meet'])[0],
    timeZone: validTimeZone(input.time_zone) ? input.time_zone : null,
    start: new Date(String(input.start || '')),
  };
  if (!data.name) throw new BookingError('Add your name.', 400, 'name');
  if (!EMAIL_RE.test(data.email)) throw new BookingError('Add an email address the invitation can go to.', 400, 'email');
  if (data.location === 'phone' && !/^\+?[\d\s().-]{6,}$/.test(data.phone)) throw new BookingError('Add a phone number to call you on.', 400, 'phone');
  if (Number.isNaN(data.start.getTime())) throw new BookingError('Pick a time.', 400, 'start');
  if (data.website && !websiteDomain(data.website)) data.website = '';
  return data;
}

// ---------------------------------------------------------------------------
// Busy times. The booking page never waits for Google: the answer is kept ready (asked again every
// minute while booking is open, by keepTimesReady below), and a visitor gets the last answer while a
// newer one comes. Booking or moving a call always asks Google afresh first.
// ---------------------------------------------------------------------------
const BUSY_FRESH_MS = 90 * 1000; // an answer this recent is used as it is
const BUSY_STALE_MS = 10 * 60 * 1000; // up to this old, it's used while a newer one is fetched
let busyCache = null; // { at, from, to, others, busy, unreadable }
let busyGeneration = 0; // moves on when the answer is dropped, so one asked for before then isn't kept
let busyRefresh = null;
// Google answers a busy-times question about at most 90 days, so a longer stretch is asked about in parts.
const GOOGLE_SPAN_MS = 85 * 86400000;

async function busyBetween(from, to, others) {
  const parts = [];
  for (let s = from; s < to; s += GOOGLE_SPAN_MS) parts.push([s, Math.min(to, s + GOOGLE_SPAN_MS)]);
  const answers = await Promise.all(parts.map(([timeMin, timeMax]) => freeBusy({ timeMin, timeMax, others })));
  return { busy: answers.flatMap((x) => x.busy), unreadable: [...new Set(answers.flatMap((x) => x.unreadable))] };
}

async function askGoogle(from, to, others, b, { keep = true } = {}) {
  const generation = busyGeneration;
  try {
    const { busy, unreadable } = await busyBetween(from, to, b.busy_calendars || []);
    if (keep && generation === busyGeneration) busyCache = { at: Date.now(), from, to, others, busy, unreadable };
    noteCalendarResult(null).catch(() => {});
    return busy;
  } catch (err) {
    noteCalendarResult(err).catch(() => {});
    throw err;
  }
}

/**
 * `keep: false` for a check of a single time (before booking): it doesn't replace the page's answer.
 * `used`, when given, gets the time of the kept answer the busy times came from (null if not kept).
 */
async function busyTimes(from, to, b, { fresh = false, keep = true, used = null } = {}) {
  const others = (b.busy_calendars || []).join(',');
  const f = new Date(from).getTime();
  const t = new Date(to).getTime();
  const c = busyCache;
  const age = c && c.others === others && c.from <= f && c.to >= t ? Date.now() - c.at : Infinity;
  const note = (at) => { if (used) used.at = at; };
  if (!fresh && age < BUSY_FRESH_MS) { note(c.at); return c.busy; }
  // Ask for a little more than needed, so the next visits reuse the answer.
  const from2 = Math.floor(f / 3600000) * 3600000;
  const to2 = t + 86400000;
  if (!fresh && age < BUSY_STALE_MS) {
    busyRefresh ||= askGoogle(from2, to2, others, b)
      .catch((err) => console.error('[booking] couldn’t refresh the calendar’s busy times:', err.message))
      .finally(() => { busyRefresh = null; });
    note(c.at);
    return c.busy;
  }
  const busy = await askGoogle(from2, to2, others, b, { keep });
  note(busyCache?.busy === busy ? busyCache.at : null);
  return busy;
}

export function forgetBusyTimes() {
  busyCache = null;
  busyGeneration += 1;
  forgetSharedTimes();
}

/** For tests: makes the answer kept look older. */
export function ageBusyTimes(ms) {
  if (busyCache) busyCache.at -= ms;
  if (shared) shared.at -= ms;
}

const confirmedBetween = (db, from, to, exceptId = 0) => db.query(
  `SELECT id, start_at AS start, end_at AS "end" FROM bookings
   WHERE status = 'confirmed' AND end_at > $1 AND start_at < $2 AND id <> $3`,
  [new Date(from), new Date(to), exceptId],
).then((r) => r.rows);

/** What the booking page shows about the call, before the times. */
function pageDetails(settings) {
  const b = settings.booking;
  return {
    title: b.title,
    description: b.description,
    duration: b.duration_minutes,
    timeZone: b.timezone,
    locations: b.locations.map((key) => ({
      key,
      label: LOCATION_LABEL[key],
      detail: key === 'meet' ? 'Google Meet' : key === 'phone' ? 'We’ll call you' : b.in_person_address,
    })),
    email: config.sender.expectedEmail,
  };
}

/**
 * The times that can be booked now, for the booking page: { open, reason?, ...details, until, slots: [ISO] },
 * `until` being the last date that can be booked (the calendar goes up to its month). `exclude` is a booking
 * being moved: its own time doesn't count as busy. `refresh` asks Google afresh (keepTimesReady does, so that
 * visitors don't have to).
 */
export async function availability({ now = new Date(), exclude = null, refresh = false, used = null } = {}) {
  const settings = await getSettings();
  const b = settings.booking;
  const details = { ...pageDetails(settings), until: bookingRange(b, now).until };
  if (!b.enabled) return { ...details, open: false, reason: 'closed', slots: [] };
  const conn = await calendarConnection();
  if (!conn.connected) return { ...details, open: false, reason: 'not_connected', slots: [] };
  const candidates = candidateSlots(b, now);
  if (!candidates.length) return { ...details, open: true, slots: [] };
  const from = candidates[0].start.getTime() - b.buffer_minutes * 60000;
  const to = candidates.at(-1).end.getTime() + b.buffer_minutes * 60000;
  let busy;
  try {
    busy = await busyTimes(from, to, b, { fresh: refresh, used });
  } catch (err) {
    console.error('[booking] couldn’t read the calendar’s busy times:', err.message);
    return { ...details, open: false, reason: 'calendar_error', slots: [] };
  }
  if (exclude) busy = withoutInterval(busy, exclude.start_at, exclude.end_at);
  const bookings = await confirmedBetween({ query }, from, to, exclude?.id || 0);
  const free = freeSlots(candidates, { busy, bookings, buffer_minutes: b.buffer_minutes });
  return { ...details, open: true, slots: free.map((s) => s.start.toISOString()) };
}

// ---------------------------------------------------------------------------
// The booking page's free times, worked out once and shared. Every visitor gets the same answer, already
// turned into JSON (and gzipped), instead of the year's times being worked out for each one: that used
// hundreds of megabytes when many visitors came at once. It's worked out again after 90 seconds, as soon as
// a newer answer from Google Calendar comes in, and straight after a booking, a change or a cancellation.
// A call being moved still gets its own answer (availability with `exclude`).
// ---------------------------------------------------------------------------
const SHARED_FRESH_MS = 90 * 1000;
let shared = null; // { at, key, busyAt, body, json, gzip }
let sharedBuild = null;
let sharedGeneration = 0; // moves on when the answer is dropped, so one worked out before then isn't kept
let sharedBuilds = 0;
/** How many times the shared answer has been worked out (the tests check visitors share it). */
export const sharedTimesBuilt = () => sharedBuilds;

export function forgetSharedTimes() {
  shared = null;
  sharedGeneration += 1;
}

const sharedKey = (settings) => `${calendarGeneration()}|${JSON.stringify(settings.booking)}`;

async function buildShared({ refresh = false } = {}) {
  sharedBuilds += 1;
  const generation = sharedGeneration;
  const key = sharedKey(await getSettings());
  // Which answer from Google it was worked out from (none when booking is closed or the calendar isn't
  // connected): a newer one coming in makes the next visitor work it out again.
  const used = {};
  const body = await availability({ refresh, used });
  const json = Buffer.from(JSON.stringify(body));
  const entry = { at: Date.now(), key, busyAt: used.at, body, json, gzip: zlib.gzipSync(json) };
  if (generation === sharedGeneration) shared = entry;
  return entry;
}

/** The free times for the booking page, as every visitor sees them: { body, json, gzip }. */
export async function sharedAvailability() {
  const key = sharedKey(await getSettings());
  const s = shared;
  if (s && s.key === key && Date.now() - s.at < SHARED_FRESH_MS
    && (s.busyAt === undefined || s.busyAt === (busyCache?.at ?? null))) return s;
  // Visitors arriving together wait for the same answer.
  sharedBuild ||= buildShared().finally(() => { sharedBuild = null; });
  return sharedBuild;
}

/** The time starting at `start`, if it's one people can book (on its date, under the booking hours, not past). */
function bookableSlot(b, start, now) {
  const day = zonedParts(start, b.timezone || 'Australia/Sydney').dateKey;
  return candidateSlots(b, now, { day }).find((c) => c.start.getTime() === start.getTime()) || null;
}

/** Is [start, end) free right now, asking Google afresh? (Called with the booking lock held.) */
async function stillFree(db, slot, b, exclude = null) {
  const pad = b.buffer_minutes * 60000;
  const from = slot.start.getTime() - pad;
  const to = slot.end.getTime() + pad;
  let busy = await busyTimes(from, to, b, { fresh: true, keep: false });
  if (exclude) busy = withoutInterval(busy, exclude.start_at, exclude.end_at);
  const bookings = await confirmedBetween(db, from, to, exclude?.id || 0);
  return freeSlots([slot], { busy, bookings, buffer_minutes: b.buffer_minutes }).length === 1;
}

// ---------------------------------------------------------------------------
// The calendar event
// ---------------------------------------------------------------------------
export function manageUrl(b, token) {
  const url = new URL(b.page_url);
  url.searchParams.set('booking', token);
  return url.href;
}

// What a visitor types goes into the invitation Google emails to the address they gave, from our calendar.
// So the invitation carries no links or other email addresses (no one can use the form to send someone a
// link in our name) and only the start of a long note. The booking keeps everything, for Admin.
const DOT = '[.\\u3002\\uff0e\\uff61]'; // a full stop, or one of the look-alikes some scripts use
const LINKISH = new RegExp([
  '(?:https?|ftp)://\\S+',
  `www${DOT}\\S+`,
  `[^\\s@]+@[^\\s@]+${DOT}[a-z]{2,}\\S*`,
  `\\b\\d{1,3}(?:${DOT}\\d{1,3}){3}\\b(?:[/:?#]\\S*)?`,
  `\\b[a-z0-9-]+(?:${DOT}[a-z0-9-]+)*${DOT}[a-z]{2,24}\\b(?:[/:?#]\\S*)?`,
].join('|'), 'gi');
const LINK_REMOVED = '[link removed]';
const INVITE_NOTE_MAX = 280;

/** Text from the form on one line, with any links or email addresses taken out (or marked as removed). */
function noLinks(v, { mark = false } = {}) {
  const s = String(v ?? '').replace(LINKISH, mark ? ` ${LINK_REMOVED} ` : ' ');
  return line(s, 2400).replace(/(?:\s*\[link removed\]){2,}/g, ` ${LINK_REMOVED}`).replace(/\[link removed\] ([,.;:!?])/g, `${LINK_REMOVED}$1`).trim();
}

/** At most `max` characters, cut at a word and ended with "…". */
function clip(v, max) {
  if (v.length <= max) return v;
  const cut = v.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?-]+$/, '')}…`;
}

/** The parts of a booking that go into the calendar invitation. */
export function invitationDetails(data) {
  const name = clip(noLinks(data.name), 60);
  const company = clip(noLinks(data.company), 60);
  const notes = clip(noLinks(data.notes, { mark: true }), INVITE_NOTE_MAX);
  const phone = /^\+?[\d\s().-]{6,40}$/.test(data.phone || '') ? data.phone : '';
  return { name, company, notes, phone, who: company || name };
}

function eventFor(b, data, slot, token) {
  const shown = invitationDetails(data);
  const lines = [
    `${b.title} with ${STUDIO_NAME} (${b.duration_minutes} minutes).`,
    b.description,
    '',
    shown.name ? `Name: ${shown.name}` : null,
    shown.company ? `Company: ${shown.company}` : null,
    `Email: ${data.email}`,
    shown.phone ? `Phone: ${shown.phone}` : null,
    data.location === 'phone' ? `We’ll call ${data.phone}.` : null,
    shown.notes ? '' : null,
    shown.notes ? `Notes: ${shown.notes}` : null,
    '',
    `To change or cancel: ${manageUrl(b, token)}`,
  ].filter((x) => x !== null);
  const event = {
    summary: shown.who ? `${b.title}: ${STUDIO_NAME} × ${shown.who}` : `${b.title}: ${STUDIO_NAME}`,
    description: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    start: { dateTime: slot.start.toISOString(), timeZone: b.timezone },
    end: { dateTime: slot.end.toISOString(), timeZone: b.timezone },
    attendees: [shown.name ? { email: data.email, displayName: shown.name } : { email: data.email }],
    guestsCanModify: false,
    reminders: { useDefault: true },
    // Only on our own copy of the event. The token is the one in the link above, for a try that finds this event.
    extendedProperties: { private: { hsBooking: '1', hsToken: token } },
  };
  if (data.location === 'meet') {
    event.conferenceData = { createRequest: { requestId: randomId(16), conferenceSolutionKey: { type: 'hangoutsMeet' } } };
  } else if (data.location === 'phone') {
    event.location = `Phone call: ${data.phone}`;
  } else if (data.location === 'in_person') {
    event.location = b.in_person_address;
  }
  return event;
}

/**
 * A booking's event id: the same for every try at one booking (this person, this time, and how many bookings
 * they've made before), so a try whose answer from Google got lost can't add the call twice. Google refuses an
 * id it already has, and the next try finds that event instead. (Google takes ids made of 0-9 and a-v.)
 */
export function eventIdFor(email, start, before) {
  const key = `${String(email).toLowerCase()}|${new Date(start).toISOString()}|${before}`;
  return `hsb${crypto.createHash('sha256').update(key).digest('hex').slice(0, 40)}`;
}

const LOST_TRY_MS = 30 * 60000;

/** This person's call at this time from a recent try whose answer got lost: on the calendar, but not saved here. */
async function lostTry(db, eventId, data, slot) {
  const event = await getEvent(eventId).catch(() => null);
  if (!event || event.status === 'cancelled' || event.extendedProperties?.private?.hsBooking !== '1') return null;
  if (new Date(event.start?.dateTime).getTime() !== slot.start.getTime()) return null;
  if (!(event.attendees || []).some((a) => String(a.email || '').toLowerCase() === data.email)) return null;
  if (event.created && Date.now() - Date.parse(event.created) > LOST_TRY_MS) return null;
  const saved = (await db.query('SELECT 1 FROM bookings WHERE calendar_event_id = $1', [eventId])).rows[0];
  return saved ? null : event;
}

// Tries whose answer got lost and that couldn't be found afterwards either (Google wasn't answering): the person
// was told the booking didn't go through. If Google added the call after all, the calendar check takes it off
// again (Google tells them), unless a later try found it and saved it. Event id -> when.
const unconfirmed = new Map();
const UNCONFIRMED_WAIT_MS = 5 * 60000;

/** Adds the event. When Google's answer is lost (cut off, timed out, or a server error), it looks for it first. */
async function addEvent(body, findLost) {
  try {
    return await insertEvent(body);
  } catch (err) {
    if (err.kind === 'network' || err.status >= 500 || err.status === 409) {
      const lost = await findLost();
      if (lost) return lost;
      // The id is taken by an event that isn't this booking's (deleted in Google Calendar): add it under a new one.
      if (err.status === 409) return insertEvent({ ...body, id: undefined });
      unconfirmed.set(body.id, Date.now());
    }
    throw err;
  }
}

/** Takes calls off the calendar that Google added after the booking page said they failed. Returns how many. */
export async function checkUnconfirmed({ olderThan = UNCONFIRMED_WAIT_MS } = {}) {
  let removed = 0;
  for (const [id, at] of unconfirmed) {
    if (Date.now() - at < olderThan) continue;
    if (Date.now() - at > DAY_MS) {
      unconfirmed.delete(id);
      continue;
    }
    try {
      // eslint-disable-next-line no-await-in-loop
      const gone = await tx(async (db) => {
        await db.query(LOCK);
        if ((await db.query('SELECT 1 FROM bookings WHERE calendar_event_id = $1', [id])).rows[0]) return false;
        const event = await getEvent(id);
        return Boolean(event && event.status !== 'cancelled' && (await deleteEvent(id)));
      });
      if (gone) {
        removed += 1;
        console.warn('[booking] Took a call off the calendar that Google added after the booking page said it hadn’t gone through.');
      }
      unconfirmed.delete(id);
    } catch {
      // Google isn't answering: the next check tries again.
    }
  }
  if (removed) forgetBusyTimes();
  return removed;
}

// ---------------------------------------------------------------------------
// Leads: a booking finds its lead, and stops its sequences
// ---------------------------------------------------------------------------
export async function matchLead(db, { email, website }) {
  const byEmail = (await db.query(
    `SELECT id FROM leads WHERE LOWER(email) = $1
     UNION ALL SELECT lead_id FROM campaign_leads WHERE LOWER(email) = $1
     LIMIT 1`,
    [email],
  )).rows[0];
  if (byEmail) return byEmail.id;
  const emailDomain = email.split('@')[1] || '';
  const domains = [...new Set([FREEMAIL.has(emailDomain) ? '' : rootDomain(emailDomain), websiteDomain(website)].filter(Boolean))];
  if (!domains.length) return null;
  const byDomain = (await db.query(
    `SELECT id FROM leads WHERE regexp_replace(LOWER(domain), '^www\\.', '') = ANY($1) ORDER BY id LIMIT 1`,
    [domains],
  )).rows[0];
  return byDomain?.id || null;
}

async function markBooked(db, leadId, email) {
  if (leadId) {
    await db.query(
      `UPDATE leads SET booked_at = NOW(), updated_at = NOW(),
         status = CASE WHEN status IN ('unsubscribed', 'bounced') THEN status ELSE 'booked' END
       WHERE id = $1`,
      [leadId],
    );
  }
  // Every sequence still going to them stops, whatever the campaign's stop-on-reply says.
  await db.query(
    `UPDATE campaign_leads SET status = 'replied', error = 'Booked a call'
     WHERE (lead_id = $1 OR LOWER(email) = $2) AND status IN ('pending', 'in_progress')`,
    [leadId || 0, email],
  );
}

/** After a cancelled call: a lead with no other call booked goes back to where it was. */
async function unmarkBooked(db, leadId) {
  if (!leadId) return;
  const other = (await db.query(`SELECT 1 FROM bookings WHERE lead_id = $1 AND status = 'confirmed' LIMIT 1`, [leadId])).rows[0];
  if (other) return;
  await db.query(
    `UPDATE leads SET booked_at = NULL, updated_at = NOW(),
       status = CASE WHEN status <> 'booked' THEN status
                     WHEN replied_at IS NOT NULL THEN 'replied'
                     WHEN last_contacted_at IS NOT NULL THEN 'contacted' ELSE 'new' END
     WHERE id = $1`,
    [leadId],
  );
}

// ---------------------------------------------------------------------------
// Booking, moving and cancelling
// ---------------------------------------------------------------------------
const LOCK = "SELECT pg_advisory_xact_lock(hashtext('hs-booking'))";

/** The booking as the booking page shows it to the person who made it. */
export function publicBooking(row, settings) {
  return {
    status: row.status,
    start: new Date(row.start_at).toISOString(),
    end: new Date(row.end_at).toISOString(),
    title: row.title || settings?.booking?.title,
    name: row.name,
    email: row.email,
    company: row.company || null,
    location: row.location,
    locationLabel: LOCATION_LABEL[row.location] || row.location,
    phone: row.location === 'phone' ? row.phone : null,
    address: row.location === 'in_person' ? settings?.booking?.in_person_address || null : null,
    meetUrl: row.meet_url || null,
    cancelledAt: row.cancelled_at || null,
  };
}

/**
 * Bookings made in the last 24 hours, against the daily limit, for the booking page and Admin's warning.
 * reopens_at: when the oldest of them is a day old, so the page takes bookings again (once it's full).
 */
export async function bookingLimit(db = { query }) {
  const { rows: [row] } = await db.query(
    `SELECT COUNT(*)::int AS n,
       (SELECT created_at FROM bookings WHERE created_at > NOW() - INTERVAL '24 hours'
        ORDER BY created_at DESC OFFSET $1 LIMIT 1) AS nth
     FROM bookings WHERE created_at > NOW() - INTERVAL '24 hours'`,
    [MAX_BOOKINGS_PER_DAY - 1],
  );
  const full = row.n >= MAX_BOOKINGS_PER_DAY;
  return {
    per_day: MAX_BOOKINGS_PER_DAY,
    last_day: row.n,
    full,
    reopens_at: full && row.nth ? new Date(new Date(row.nth).getTime() + DAY_MS).toISOString() : null,
  };
}

/** Books a call: checks the time is still free, adds the calendar event (Google emails the invitation) and saves it. */
export async function createBooking(input, { now = new Date(), source = null } = {}) {
  const settings = await getSettings({ fresh: true });
  const b = settings.booking;
  const data = cleanBookingInput(input, b);
  if (!b.enabled) throw new BookingError(`Bookings are closed right now. Email ${config.sender.expectedEmail} instead.`, 503, 'closed');
  if (!(await calendarConnection()).connected) throw new BookingError(`Bookings are closed right now. Email ${config.sender.expectedEmail} instead.`, 503, 'not_connected');
  const slot = bookableSlot(b, data.start, now);
  if (!slot) throw new BookingError('That time can’t be booked any more. Pick another time.', 409, 'slot_gone');
  const mx = await domainAcceptsMail(data.email.split('@')[1]);
  if (mx.ok === false) throw new BookingError('That email address can’t receive email. Check it and try again.', 400, 'email');
  const mine = await one(`SELECT COUNT(*)::int AS n FROM bookings WHERE LOWER(email) = $1 AND status = 'confirmed' AND end_at > NOW()`, [data.email]);
  if (mine.n >= MAX_UPCOMING_PER_PERSON) {
    throw new BookingError('You already have calls booked with us. Use the link in your calendar invitation to change one.', 409, 'too_many');
  }
  const recent = await one(`SELECT COUNT(*)::int AS n FROM bookings WHERE created_at > NOW() - INTERVAL '1 hour'`);
  if (recent.n >= MAX_BOOKINGS_PER_HOUR) {
    throw new BookingError(`We can’t take more bookings right now. Try again later, or email ${config.sender.expectedEmail}.`, 429, 'busy');
  }

  let token = randomId(24);
  let event = null;
  try {
    const row = await tx(async (db) => {
      await db.query(LOCK);
      const day = await bookingLimit(db);
      if (day.full) {
        console.warn(`[booking] Turned a booking away: ${day.last_day} were made in the last 24 hours, the most the booking page takes in a day.`);
        throw new BookingError(`We can’t take more bookings right now. Try again later, or email ${config.sender.expectedEmail}.`, 429, 'busy');
      }
      const before = (await db.query('SELECT COUNT(*)::int AS n FROM bookings WHERE LOWER(email) = $1', [data.email])).rows[0].n;
      const eventId = eventIdFor(data.email, slot.start, before);
      const findLost = () => lostTry(db, eventId, data, slot);
      if (await stillFree(db, slot, b)) {
        event = await addEvent({ ...eventFor(b, data, slot, token), id: eventId }, findLost);
      } else {
        // Busy: perhaps with this person's own try at it, whose answer got lost.
        event = await findLost();
        if (!event) throw new BookingError('Someone has just booked that time. Pick another time.', 409, 'slot_gone');
      }
      token = event.extendedProperties?.private?.hsToken || token;
      const leadId = await matchLead(db, data);
      const inserted = (await db.query(
        `INSERT INTO bookings (token_hash, status, start_at, end_at, title, name, email, company, website, phone, notes, location,
           time_zone, lead_id, calendar_id, calendar_event_id, meet_url, event_url, source)
         VALUES ($1, 'confirmed', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'primary', $14, $15, $16, $17) RETURNING *`,
        [hashToken(token), slot.start, slot.end, b.title, data.name, data.email, data.company || null, data.website || null,
          data.phone || null, data.notes || null, data.location, data.timeZone, leadId, event.id, meetUrlOf(event), event.htmlLink || null,
          source ? String(source).slice(0, 300) : null],
      )).rows[0];
      await markBooked(db, leadId, data.email);
      return inserted;
    });
    forgetBusyTimes();
    return { booking: row, token };
  } catch (err) {
    // The event was added but the booking couldn't be saved: take it off the calendar again.
    if (event?.id && !(err instanceof BookingError)) await deleteEvent(event.id).catch(() => {});
    if (err instanceof BookingError) throw err;
    if (err.kind) {
      console.error('[booking] Google Calendar refused a booking:', err.message);
      throw new BookingError(`The booking couldn’t be added to our calendar. Try again in a minute, or email ${config.sender.expectedEmail}.`, 502, 'calendar');
    }
    throw err;
  }
}

export function findByToken(token) {
  if (!token || String(token).length < 16 || String(token).length > 100) return null;
  return one('SELECT * FROM bookings WHERE token_hash = $1', [hashToken(token)]);
}

/** Moves a call to another free time; Google tells the person. */
export async function rescheduleBooking(booking, startInput, { now = new Date() } = {}) {
  const settings = await getSettings({ fresh: true });
  const b = settings.booking;
  if (booking.status !== 'confirmed') throw new BookingError('This call was cancelled, so it can’t be moved. Book a new one instead.', 409, 'cancelled');
  if (new Date(booking.start_at).getTime() <= now.getTime()) throw new BookingError('This call has already started.', 409, 'past');
  const start = new Date(String(startInput || ''));
  if (Number.isNaN(start.getTime())) throw new BookingError('Pick a time.', 400, 'start');
  const slot = bookableSlot(b, start, now);
  if (!slot) throw new BookingError('That time can’t be booked any more. Pick another time.', 409, 'slot_gone');
  try {
    const row = await tx(async (db) => {
      await db.query(LOCK);
      if (!(await stillFree(db, slot, b, booking))) throw new BookingError('Someone has just booked that time. Pick another time.', 409, 'slot_gone');
      if (booking.calendar_event_id) {
        await patchEvent(booking.calendar_event_id, {
          start: { dateTime: slot.start.toISOString(), timeZone: b.timezone },
          end: { dateTime: slot.end.toISOString(), timeZone: b.timezone },
        }, { calendarId: booking.calendar_id || 'primary' });
      }
      return (await db.query(
        `UPDATE bookings SET start_at = $2, end_at = $3, reschedules = reschedules + 1, updated_at = NOW() WHERE id = $1 RETURNING *`,
        [booking.id, slot.start, slot.end],
      )).rows[0];
    });
    forgetBusyTimes();
    return row;
  } catch (err) {
    if (err instanceof BookingError) throw err;
    if (err.kind === 'not_found') throw new BookingError(`This call is no longer on our calendar. Book a new time, or email ${config.sender.expectedEmail}.`, 409, 'gone');
    if (err.kind) throw new BookingError(`The call couldn’t be moved on our calendar. Try again in a minute, or email ${config.sender.expectedEmail}.`, 502, 'calendar');
    throw err;
  }
}

/**
 * Cancels a call. by: 'booker' (from their link), 'owner' (from the dashboard) or 'calendar' (it was
 * deleted or declined in Google Calendar, so there's nothing to remove there).
 */
export async function cancelBooking(booking, { by = 'booker', reason = '', removeEvent = true } = {}) {
  if (booking.status === 'cancelled') return booking;
  if (removeEvent && booking.calendar_event_id && by !== 'calendar') {
    try {
      await deleteEvent(booking.calendar_event_id, { calendarId: booking.calendar_id || 'primary' });
    } catch (err) {
      if (err.kind) throw new BookingError(`The call couldn’t be taken off our calendar. Try again in a minute, or email ${config.sender.expectedEmail}.`, 502, 'calendar');
      throw err;
    }
  }
  const row = await tx(async (db) => {
    const updated = (await db.query(
      `UPDATE bookings SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = $2, cancel_reason = $3, updated_at = NOW()
       WHERE id = $1 AND status = 'confirmed' RETURNING *`,
      [booking.id, by, line(reason, 500) || null],
    )).rows[0];
    if (updated) await unmarkBooked(db, updated.lead_id);
    return updated || booking;
  });
  forgetBusyTimes();
  return row;
}

// ---------------------------------------------------------------------------
// Keeping up with Google Calendar: a call deleted or moved there, or declined by the person
// ---------------------------------------------------------------------------
let syncing = null;

export function syncBookings() {
  if (!syncing) syncing = doSync().finally(() => { syncing = null; });
  return syncing;
}

async function doSync() {
  const conn = await calendarConnection();
  if (!conn.connected) return { checked: 0, changed: 0 };
  const { rows } = await query(
    `SELECT * FROM bookings WHERE status = 'confirmed' AND calendar_event_id IS NOT NULL
       AND end_at > NOW() - INTERVAL '1 day' AND start_at < NOW() + INTERVAL '400 days'
     ORDER BY start_at LIMIT 200`,
  );
  let changed = 0;
  for (const row of rows) {
    let event;
    try {
      // eslint-disable-next-line no-await-in-loop
      event = await getEvent(row.calendar_event_id, { calendarId: row.calendar_id || 'primary' });
    } catch (err) {
      // eslint-disable-next-line no-await-in-loop
      await noteCalendarResult(err).catch(() => {});
      console.error('[booking] calendar check stopped:', err.message);
      break;
    }
    const guest = event?.attendees?.find((a) => String(a.email || '').toLowerCase() === row.email.toLowerCase());
    if (!event || event.status === 'cancelled') {
      // eslint-disable-next-line no-await-in-loop
      await cancelBooking(row, { by: 'calendar', reason: 'Removed from Google Calendar' });
      changed += 1;
    } else if (guest?.responseStatus === 'declined') {
      // eslint-disable-next-line no-await-in-loop
      await cancelBooking(row, { by: 'calendar', reason: 'They declined the invitation' });
      changed += 1;
    } else {
      const start = event.start?.dateTime ? new Date(event.start.dateTime) : null;
      const end = event.end?.dateTime ? new Date(event.end.dateTime) : null;
      const meet = meetUrlOf(event);
      const moved = start && end && (start.getTime() !== new Date(row.start_at).getTime() || end.getTime() !== new Date(row.end_at).getTime());
      if (moved || (meet && meet !== row.meet_url)) {
        // eslint-disable-next-line no-await-in-loop
        await query(
          `UPDATE bookings SET start_at = $2, end_at = $3, meet_url = $4, updated_at = NOW() WHERE id = $1`,
          [row.id, moved ? start : row.start_at, moved ? end : row.end_at, meet || row.meet_url],
        );
        changed += 1;
      }
    }
  }
  await checkUnconfirmed().catch(() => 0);
  if (changed) forgetBusyTimes();
  return { checked: rows.length, changed };
}

// ---------------------------------------------------------------------------
// The booking page's free times, kept ready: asked for every minute while booking is open, so the page
// shows them as soon as it loads. While Google is failing (Settings → Booking says why), every ten minutes.
// ---------------------------------------------------------------------------
const READY_EVERY_MS = 60 * 1000;
let readySkips = 0;
let calendarFailures = 0; // in a row: the second (ten minutes after the first) emails the owner

function noteCalendar(failed) {
  calendarFailures = failed ? calendarFailures + 1 : 0;
  if (calendarFailures !== 2) return null;
  return raiseAlert('calendar', {
    title: 'The booking page can’t show free times',
    lines: [
      'Google Calendar didn’t answer twice in a row, ten minutes apart, so the booking page on humanstudios.co shows no times to book.',
      'Settings → Booking says what Google answered. If it asks, connect the calendar again there.',
    ],
    path: '/settings/booking',
  });
}

export async function keepTimesReady() {
  if (readySkips > 0) {
    readySkips -= 1;
    return null;
  }
  try {
    const { body: times } = await buildShared({ refresh: true });
    if (times.reason === 'calendar_error') readySkips = 9;
    await noteCalendar(times.reason === 'calendar_error');
    return times;
  } catch (err) {
    readySkips = 9;
    console.error('[booking] getting the free times ready failed:', err.message);
    await noteCalendar(true);
    return null;
  }
}

let timer = null;
let readyTimer = null;
export function startBookingSync() {
  const run = () => syncBookings().catch((err) => console.error('[booking] sync failed:', err.message));
  setTimeout(run, 60 * 1000).unref();
  timer = setInterval(run, 10 * 60 * 1000);
  timer.unref();
  setTimeout(keepTimesReady, 5 * 1000).unref();
  readyTimer = setInterval(keepTimesReady, READY_EVERY_MS);
  readyTimer.unref();
}
export function stopBookingSync() {
  clearInterval(timer);
  clearInterval(readyTimer);
}
