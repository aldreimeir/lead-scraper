// The booking page's API (src/booking/).
// Public, under /api/public/booking: the times that can be booked, booking one, and the private link
// the person gets to change or cancel it. The page lives on humanstudios.co (Shopify), so these answer
// that website's browsers (CORS) and refuse other websites'. Each visitor is limited to a few
// bookings an hour.
// Behind the login: Settings → Booking (connecting Google Calendar) and the bookings list.
import { Router } from 'express';
import { config, publicBaseUrl } from '../config.js';
import { query, one } from '../db.js';
import { getSettings } from '../settings.js';
import { getOAuthClient } from '../email/gmail.js';
import { rateLimiter, sharedRateLimiter } from '../utils/ratelimit.js';
import {
  availability, sharedAvailability, createBooking, findByToken, rescheduleBooking, cancelBooking, publicBooking, syncBookings,
  BookingError, LOCATION_LABEL, bookingLimit,
} from '../booking/bookings.js';
import {
  calendarConnection, calendarAuthUrl, checkCalendar, disconnectCalendar, CALENDAR_API_LIBRARY_URL,
} from '../booking/calendar.js';
import { startGoogleSignIn, redirectUriFor } from './gmail.js';

// ---------------------------------------------------------------------------
// Which websites may use the booking API from a browser
// ---------------------------------------------------------------------------
export function bookingOriginAllowed(origin, req) {
  if (!origin) return true; // not a browser on another website
  const o = String(origin).toLowerCase().replace(/\/+$/, '');
  const self = [publicBaseUrl(req), req ? `${req.protocol}://${req.get('host')}` : ''].map((x) => String(x).toLowerCase());
  if (self.includes(o)) return true; // the app's own /book page
  if (config.booking.origins.length) return config.booking.origins.includes(o);
  const d = config.sender.domain;
  if (o === `https://${d}` || o === `https://www.${d}`) return true;
  if (o === config.booking.shopOrigin) return true; // the shop's own Shopify address: its theme editor
  return !config.isProd && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
}

function bookingCors(req, res, next) {
  const origin = req.get('origin');
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  res.set('X-Robots-Tag', 'noindex');
  res.set('Cache-Control', 'no-store');
  res.vary('Origin');
  if (origin && !bookingOriginAllowed(origin, req)) {
    return res.status(403).json({ message: `Calls can only be booked on ${config.sender.domain}.` });
  }
  if (origin) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    res.set('Access-Control-Max-Age', '600');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  return next();
}

// Booking and changing a call are counted in the database, so a restart or a second server doesn't start
// the count again; looking at free times costs nothing (the answer is shared), so memory does for that.
const limits = {
  look: rateLimiter({ max: 120, windowMs: 10 * 60 * 1000 }),
  book: sharedRateLimiter({ bucket: 'booking:book', max: 6, windowMs: 60 * 60 * 1000 }),
  manage: sharedRateLimiter({ bucket: 'booking:manage', max: 40, windowMs: 10 * 60 * 1000 }),
};
const limited = (which) => async (req, res, next) => ((await limits[which](req.ip || 'unknown'))
  ? res.status(429).json({ message: `Too many tries. Wait a few minutes, or email ${config.sender.expectedEmail}.` })
  : next());

function sendError(res, err) {
  if (err instanceof BookingError) return res.status(err.status).json({ message: err.message, code: err.code });
  console.error('[booking] failed:', err);
  return res.status(500).json({ message: `Something went wrong. Try again, or email ${config.sender.expectedEmail}.` });
}

// ---------------------------------------------------------------------------
// Public (mounted at /api/public/booking, before the login check)
// ---------------------------------------------------------------------------
export const bookingPublic = Router();
bookingPublic.use(bookingCors);
bookingPublic.param('token', (req, res, next, token) => (/^[\w-]{16,100}$/.test(token) ? next() : res.status(404).json({ message: 'Not found' })));

// Every visitor gets the same answer, worked out once (bookings.js: sharedAvailability).
bookingPublic.get('/', limited('look'), async (req, res) => {
  try {
    const answer = await sharedAvailability();
    const gzip = req.acceptsEncodings('gzip', 'identity') === 'gzip';
    const bytes = gzip ? answer.gzip : answer.json;
    res.vary('Accept-Encoding');
    res.set('Content-Type', 'application/json; charset=utf-8');
    if (gzip) res.set('Content-Encoding', 'gzip');
    res.set('Content-Length', String(bytes.length));
    res.end(bytes);
  } catch (err) {
    sendError(res, err);
  }
});

bookingPublic.post('/', limited('book'), async (req, res) => {
  // A hidden field people never see: only bots fill it in.
  if (req.body?.url) return res.status(400).json({ message: 'Something went wrong. Try again.' });
  try {
    const { booking, token } = await createBooking(req.body || {}, { source: req.get('referer') || req.get('origin') || null });
    res.status(201).json({ booking: publicBooking(booking, await getSettings()), token });
  } catch (err) {
    sendError(res, err);
  }
});

async function byToken(req, res) {
  const booking = await findByToken(req.params.token);
  if (!booking) res.status(404).json({ message: 'This link doesn’t match a booking. Check it’s the whole link from your calendar invitation.' });
  return booking;
}

bookingPublic.get('/:token', limited('manage'), async (req, res) => {
  try {
    const booking = await byToken(req, res);
    if (!booking) return undefined;
    const settings = await getSettings();
    const upcoming = booking.status === 'confirmed' && new Date(booking.start_at) > new Date();
    const times = upcoming ? await availability({ exclude: booking }) : null;
    return res.json({ ...(times || {}), booking: publicBooking(booking, settings), canChange: upcoming });
  } catch (err) {
    return sendError(res, err);
  }
});

bookingPublic.post('/:token/reschedule', limited('book'), async (req, res) => {
  try {
    const booking = await byToken(req, res);
    if (!booking) return undefined;
    const moved = await rescheduleBooking(booking, req.body?.start);
    return res.json({ booking: publicBooking(moved, await getSettings()) });
  } catch (err) {
    return sendError(res, err);
  }
});

bookingPublic.post('/:token/cancel', limited('manage'), async (req, res) => {
  try {
    const booking = await byToken(req, res);
    if (!booking) return undefined;
    if (booking.status === 'confirmed' && new Date(booking.end_at) <= new Date()) {
      return res.status(409).json({ message: 'This call has already happened.', code: 'past' });
    }
    const cancelled = await cancelBooking(booking, { by: 'booker', reason: req.body?.reason });
    return res.json({ booking: publicBooking(cancelled, await getSettings()) });
  } catch (err) {
    return sendError(res, err);
  }
});

bookingPublic.use((_req, res) => res.status(404).json({ message: 'Not found' }));

// ---------------------------------------------------------------------------
// Behind the login: Settings → Booking, and the bookings list
// ---------------------------------------------------------------------------
const r = Router();
r.param('id', (req, res, next, id) => (/^\d+$/.test(id) ? next() : res.status(404).json({ message: 'Not found' })));

async function setup(req) {
  const settings = await getSettings({ fresh: true });
  const base = publicBaseUrl(req);
  return {
    booking: settings.booking,
    calendar: { ...(await calendarConnection()), apiLibraryUrl: CALENDAR_API_LIBRARY_URL, redirectUri: redirectUriFor(req) },
    // How the booking page on humanstudios.co loads the scheduler from this server.
    widget: { scriptUrl: `${base}/book/widget.js`, pageUrl: `${base}/book` },
    publicBaseUrl: base,
    publicBaseUrlSet: Boolean(config.publicBaseUrl),
    booking_limit: await bookingLimit(),
  };
}

r.get('/booking/setup', async (req, res) => res.json(await setup(req)));

r.post('/booking/calendar/connect', async (req, res) => {
  const client = await getOAuthClient();
  if (!client) {
    return res.status(400).json({ message: 'Add your Google OAuth client first: in Outreach → Settings choose “Gmail — sign in with Google” and follow steps 2 to 5. The calendar uses the same client.' });
  }
  const { state, redirectUri } = startGoogleSignIn(req, res, 'calendar');
  return res.json({ url: calendarAuthUrl({ clientId: client.clientId, redirectUri, state }) });
});

r.post('/booking/calendar/check', async (req, res) => {
  const settings = await getSettings({ fresh: true });
  await checkCalendar({ others: settings.booking.busy_calendars });
  res.json(await setup(req));
});

r.post('/booking/calendar/disconnect', async (req, res) => {
  await disconnectCalendar();
  res.json(await setup(req));
});

const SCOPES = {
  upcoming: "b.status = 'confirmed' AND b.end_at > NOW()",
  past: "b.status = 'confirmed' AND b.end_at <= NOW()",
  cancelled: "b.status = 'cancelled'",
  all: 'TRUE',
};

export function adminBooking(row) {
  return {
    id: row.id,
    status: row.status === 'confirmed' && new Date(row.end_at) <= new Date() ? 'held' : row.status,
    start: row.start_at,
    end: row.end_at,
    title: row.title,
    name: row.name,
    email: row.email,
    company: row.company,
    website: row.website,
    phone: row.phone,
    notes: row.notes,
    location: row.location,
    location_label: LOCATION_LABEL[row.location] || row.location,
    time_zone: row.time_zone,
    meet_url: row.meet_url,
    event_url: row.event_url,
    reschedules: row.reschedules,
    cancelled_at: row.cancelled_at,
    cancelled_by: row.cancelled_by,
    cancel_reason: row.cancel_reason,
    created_at: row.created_at,
    lead_id: row.lead_id,
    lead_company: row.lead_company || null,
    lead_vertical: row.lead_vertical || null,
    emailed: Boolean(row.emailed),
  };
}

export const BOOKING_LEAD_COLS = `l.company AS lead_company, l.vertical AS lead_vertical,
  EXISTS (SELECT 1 FROM messages m WHERE m.direction = 'out' AND m.kind IN ('campaign', 'direct')
          AND (m.lead_id = b.lead_id OR LOWER(m.to_email) = LOWER(b.email))) AS emailed`;

r.get('/bookings', async (req, res) => {
  const scope = SCOPES[req.query.scope] ? req.query.scope : 'upcoming';
  const params = [];
  const where = [SCOPES[scope]];
  if (req.query.search) {
    params.push(`%${String(req.query.search).trim()}%`);
    where.push(`(b.name ILIKE $1 OR b.email ILIKE $1 OR b.company ILIKE $1 OR l.company ILIKE $1)`);
  }
  const order = scope === 'upcoming' ? 'b.start_at ASC' : 'b.start_at DESC';
  const [{ rows }, counts] = await Promise.all([
    query(
      `SELECT b.*, ${BOOKING_LEAD_COLS} FROM bookings b LEFT JOIN leads l ON l.id = b.lead_id
       WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 300`,
      params,
    ),
    one(`SELECT
        COUNT(*) FILTER (WHERE status = 'confirmed' AND end_at > NOW())::int AS upcoming,
        COUNT(*) FILTER (WHERE status = 'confirmed' AND end_at <= NOW())::int AS past,
        COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
        COUNT(*)::int AS all
      FROM bookings`),
  ]);
  res.json({ bookings: rows.map(adminBooking), counts, scope });
});

r.post('/bookings/:id/cancel', async (req, res) => {
  const booking = await one('SELECT * FROM bookings WHERE id = $1', [req.params.id]);
  if (!booking) return res.status(404).json({ message: 'Not found' });
  try {
    const cancelled = await cancelBooking(booking, { by: 'owner', reason: req.body?.reason });
    return res.json({ booking: adminBooking(cancelled) });
  } catch (err) {
    return sendError(res, err);
  }
});

r.post('/bookings/sync', async (_req, res) => {
  res.json(await syncBookings());
});

export default r;
