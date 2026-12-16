// Google Calendar for the booking page: the calendar's busy times (free/busy), and an event for each
// booking with the person invited (Google sends them the invitation) and, for a video call, a Google
// Meet link. Uses the same Google OAuth client as Gmail and Postmaster Tools, with its own permission:
// create and change events, and see when the calendar is busy (never what's in it). The lasting
// permission (refresh token) is stored encrypted, like Gmail's.
import { config } from '../config.js';
import { encrypt, decrypt } from '../crypto.js';
import { getSettings, getState, setState, useBookingPageLink } from '../settings.js';
import { getOAuthClient, tokenRequest } from '../email/gmail.js';
import { emailFromIdToken } from '../email/postmaster.js';

export const CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events', // add, move and cancel the booked calls
  'https://www.googleapis.com/auth/calendar.freebusy', // when the calendar is busy (not what's on it)
];
const SCOPES = ['openid', 'email', ...CALENDAR_SCOPES];
const ACCOUNT_KEY = 'calendar_account';
const CHECK_KEY = 'calendar_check';
export const CALENDAR_API_LIBRARY_URL = 'https://console.cloud.google.com/apis/library/calendar-json.googleapis.com';

export class CalendarError extends Error {
  constructor(message, { kind = 'other', status } = {}) {
    super(message);
    this.kind = kind; // not_connected | no_client | reconnect | scope | api_disabled | not_found | rate_limited | network | other
    this.status = status;
  }
}

/** Google's sign-in address for the calendar permission. Any account with a calendar can connect. */
export function calendarAuthUrl({ clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline', // keeps working without signing in again
    prompt: 'consent select_account',
    state,
  });
  return `${config.google.authUrl}?${params}`;
}

let memToken = null; // { token, expiresAt }
let pendingToken = null; // a new token on its way: calls made at the same moment share it
let tokenGeneration = 0; // moves on when the account changes, so a token asked for before then isn't kept
/** Moves on when the calendar is connected or disconnected (the booking page's shared times depend on it). */
export const calendarGeneration = () => tokenGeneration;

const granted = (tokens) => new Set(String(tokens.scope || '').split(/\s+/).filter(Boolean));

export async function completeCalendarConnection(tokens) {
  const scopes = granted(tokens);
  if (!CALENDAR_SCOPES.every((s) => scopes.has(s) || scopes.has('https://www.googleapis.com/auth/calendar'))) {
    throw new CalendarError('Google Calendar permission wasn’t granted. Connect again and tick every box on Google’s screen.', { kind: 'scope' });
  }
  if (!tokens.refresh_token) throw new CalendarError('Google didn’t give a lasting permission. Click Connect again.', { kind: 'reconnect' });
  const account = {
    email: emailFromIdToken(tokens.id_token),
    refresh_token_enc: encrypt(tokens.refresh_token),
    connected_at: new Date().toISOString(),
  };
  await setState(ACCOUNT_KEY, account);
  tokenGeneration += 1;
  pendingToken = null;
  memToken = tokens.access_token ? { token: tokens.access_token, expiresAt: Date.now() + ((Number(tokens.expires_in) || 3600) - 60) * 1000 } : null;
  const settings = await getSettings({ fresh: true });
  const check = await checkCalendar({ others: settings.booking.busy_calendars });
  return { email: account.email, connectedAt: account.connected_at, check };
}

export async function disconnectCalendar() {
  const account = await getState(ACCOUNT_KEY);
  const refresh = account?.refresh_token_enc ? decrypt(account.refresh_token_enc) : null;
  if (refresh) {
    await fetch(`${config.google.revokeUrl}?token=${encodeURIComponent(refresh)}`, { method: 'POST', signal: AbortSignal.timeout(10000) }).catch(() => {});
  }
  tokenGeneration += 1;
  pendingToken = null;
  memToken = null;
  await setState(ACCOUNT_KEY, null);
  await setState(CHECK_KEY, null);
}

export async function calendarConnection() {
  const [account, check, client] = await Promise.all([getState(ACCOUNT_KEY), getState(CHECK_KEY), getOAuthClient()]);
  return {
    connected: Boolean(account?.refresh_token_enc),
    email: account?.email || null,
    connectedAt: account?.connected_at || null,
    clientConfigured: Boolean(client),
    check: check || null,
  };
}

function accessToken() {
  if (memToken && memToken.expiresAt > Date.now()) return Promise.resolve(memToken.token);
  if (!pendingToken) {
    const request = newAccessToken(tokenGeneration).finally(() => { if (pendingToken === request) pendingToken = null; });
    pendingToken = request;
  }
  return pendingToken;
}

async function newAccessToken(generation) {
  const account = await getState(ACCOUNT_KEY);
  const refresh = account?.refresh_token_enc ? decrypt(account.refresh_token_enc) : null;
  if (!refresh) throw new CalendarError('Google Calendar isn’t connected.', { kind: 'not_connected' });
  const client = await getOAuthClient();
  if (!client) throw new CalendarError('The Google OAuth client (Client ID and secret) is missing. Add it in Outreach → Settings under Sign in with Google.', { kind: 'no_client' });
  try {
    const json = await tokenRequest({
      client_id: client.clientId, client_secret: client.clientSecret, refresh_token: refresh, grant_type: 'refresh_token',
    });
    if (generation === tokenGeneration) memToken = { token: json.access_token, expiresAt: Date.now() + ((Number(json.expires_in) || 3600) - 60) * 1000 };
    return json.access_token;
  } catch (err) {
    if (err.reconnect) throw new CalendarError('Google stopped the app’s access to the calendar (the permission was removed or ran out). Connect it again in Settings → Booking.', { kind: 'reconnect' });
    throw new CalendarError(err.message, { kind: 'other' });
  }
}

/** Turns Google's error into one the owner can act on. */
export function readCalendarError(status, json) {
  const e = json?.error || {};
  const reasons = (e.errors || []).map((x) => x.reason).concat((e.details || []).map((x) => x.reason)).filter(Boolean);
  const text = `${e.status || ''} ${e.message || ''} ${reasons.join(' ')}`;
  if (status === 401) return new CalendarError('Google turned down the app’s permission. Connect the calendar again in Settings → Booking.', { kind: 'reconnect', status });
  if (/SERVICE_DISABLED|accessNotConfigured|has not been used in project|it is disabled/i.test(text)) {
    return new CalendarError('The Google Calendar API isn’t switched on in your Google Cloud project. Open the API page in Google Cloud (the same project as your OAuth client), click Enable, wait a minute, then check again.', { kind: 'api_disabled', status });
  }
  if (/insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes/i.test(text)) {
    return new CalendarError('The calendar permission is missing a part. Connect the calendar again and tick every box on Google’s screen.', { kind: 'scope', status });
  }
  if (status === 404 || status === 410) return new CalendarError('Google Calendar couldn’t find that event.', { kind: 'not_found', status });
  if (status === 429 || /rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i.test(text)) {
    return new CalendarError('Google asked the app to slow down. Try again in a minute.', { kind: 'rate_limited', status });
  }
  return new CalendarError(`Google Calendar answered ${status}${e.message ? `: ${e.message}` : ''}.`, { kind: 'other', status });
}

async function calendarApi(path, { method = 'GET', body, params } = {}) {
  const token = await accessToken();
  const qs = params ? `?${new URLSearchParams(params)}` : '';
  let resp;
  try {
    resp = await fetch(`${config.google.calendarBase}/calendar/v3/${path}${qs}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    throw new CalendarError(`Couldn’t reach Google Calendar (${err.message}).`, { kind: 'network' });
  }
  if (resp.status === 204) return {};
  const json = await resp.json().catch(() => ({}));
  if (resp.ok) return json;
  if (resp.status === 401) memToken = null;
  throw readCalendarError(resp.status, json);
}

/**
 * Busy times on the connected calendar ('primary') and on `others` (calendars it can see the busy
 * times of), between two instants: { busy: [{ start, end }], unreadable: [calendar ids Google refused] }.
 * The connected calendar must answer; another that doesn't is listed and skipped.
 */
export async function freeBusy({ timeMin, timeMax, others = [] }) {
  const ids = ['primary', ...others.filter((c) => c && c !== 'primary')];
  const json = await calendarApi('freeBusy', {
    method: 'POST',
    body: { timeMin: new Date(timeMin).toISOString(), timeMax: new Date(timeMax).toISOString(), timeZone: 'UTC', items: ids.map((id) => ({ id })) },
  });
  const calendars = json.calendars || {};
  const busy = [];
  const unreadable = [];
  for (const id of ids) {
    const cal = calendars[id];
    if (!cal || cal.errors?.length) {
      const reason = cal?.errors?.map((x) => x.reason).join(', ') || 'no answer';
      if (id === 'primary') throw new CalendarError(`Google Calendar couldn’t give the connected calendar’s busy times (${reason}).`, { kind: 'other' });
      unreadable.push(id);
      continue;
    }
    for (const x of cal.busy || []) busy.push({ start: x.start, end: x.end });
  }
  return { busy, unreadable };
}

const eventPath = (calendarId, eventId) => `calendars/${encodeURIComponent(calendarId)}/events${eventId ? `/${encodeURIComponent(eventId)}` : ''}`;

/** Adds an event to the connected calendar. sendUpdates 'all' has Google email the invitation. */
export function insertEvent(event, { calendarId = 'primary', sendUpdates = 'all' } = {}) {
  return calendarApi(eventPath(calendarId), {
    method: 'POST',
    body: event,
    params: { sendUpdates, ...(event.conferenceData ? { conferenceDataVersion: '1' } : {}) },
  });
}

export function patchEvent(eventId, patch, { calendarId = 'primary', sendUpdates = 'all' } = {}) {
  return calendarApi(eventPath(calendarId, eventId), { method: 'PATCH', body: patch, params: { sendUpdates } });
}

/** Deletes an event (Google tells the guests, with sendUpdates 'all'). One that's already gone is fine. */
export async function deleteEvent(eventId, { calendarId = 'primary', sendUpdates = 'all' } = {}) {
  try {
    await calendarApi(eventPath(calendarId, eventId), { method: 'DELETE', params: { sendUpdates } });
    return true;
  } catch (err) {
    if (err.kind === 'not_found') return false;
    throw err;
  }
}

/** The event, or null if it's been deleted. */
export async function getEvent(eventId, { calendarId = 'primary' } = {}) {
  try {
    return await calendarApi(eventPath(calendarId, eventId));
  } catch (err) {
    if (err.kind === 'not_found') return null;
    throw err;
  }
}

/** The Meet address of an event, if it has one. */
export function meetUrlOf(event) {
  return event?.hangoutLink
    || event?.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri
    || null;
}

/**
 * Asks Google for the next day's busy times, to confirm the connection works (the API switched on, the
 * permission still there), and remembers the answer for the Booking settings.
 */
export async function checkCalendar({ others = [] } = {}) {
  const at = new Date().toISOString();
  let check;
  try {
    const now = Date.now();
    const { unreadable } = await freeBusy({ timeMin: now, timeMax: now + 86400000, others });
    check = { ok: true, at, unreadable };
  } catch (err) {
    check = { ok: false, at, error: err.message, errorKind: err.kind || 'other' };
  }
  await setState(CHECK_KEY, check);
  if (check.ok) await bookingPageReady();
  return check;
}

// The booking page can show free times: from now on emails link there (once; see useBookingPageLink).
async function bookingPageReady() {
  try {
    await useBookingPageLink();
  } catch (err) {
    console.error('[booking] moving the emails’ booking link to the booking page:', err.message);
  }
}

/** Remembers that a call to Google failed (shown in Settings → Booking), or that one worked again. */
export async function noteCalendarResult(err) {
  const prev = await getState(CHECK_KEY);
  if (!err) {
    if (prev && !prev.ok) {
      await setState(CHECK_KEY, { ok: true, at: new Date().toISOString(), unreadable: prev.unreadable || [] });
      await bookingPageReady();
    }
    return;
  }
  await setState(CHECK_KEY, { ok: false, at: new Date().toISOString(), error: err.message, errorKind: err.kind || 'other' });
}
