// The Admin page's API: everything in one place, from leads found to calls booked. Opens and clicks
// aren't tracked (a tracking pixel or redirected links push cold email into Promotions or spam), so
// the steps are found → emailed → replied → booked.
import { Router } from 'express';
import { intInRange, pageNumber } from '../utils/input.js';
import { query, one } from '../db.js';
import { getSettings } from '../settings.js';
import { calendarConnection } from '../booking/calendar.js';
import { adminBooking, BOOKING_LEAD_COLS } from './booking.js';
import { bookingLimit } from '../booking/bookings.js';

const r = Router();

const SENT = "direction = 'out' AND kind IN ('campaign', 'direct')";
const REPLIED = "direction = 'in' AND kind IN ('reply', 'negative')";
// A booking from someone the app emailed (as a lead, or at the address it wrote to).
const FROM_OUTREACH = `EXISTS (SELECT 1 FROM messages m WHERE m.direction = 'out' AND m.kind IN ('campaign', 'direct')
  AND (m.lead_id = b.lead_id OR LOWER(m.to_email) = LOWER(b.email)))`;

r.get('/admin/overview', async (_req, res) => {
  const settings = await getSettings();
  const tz = settings.sending.timezone || 'Australia/Sydney';
  const [totals, weekly, upcoming, recent, calendar, limit] = await Promise.all([
    one(`SELECT
       (SELECT COUNT(*)::int FROM leads) AS leads,
       (SELECT COUNT(*)::int FROM leads WHERE COALESCE(email, '') <> '') AS leads_with_email,
       (SELECT COUNT(*)::int FROM leads WHERE created_at > NOW() - INTERVAL '7 days') AS leads_week,
       (SELECT COUNT(*)::int FROM messages WHERE ${SENT}) AS emails_sent,
       (SELECT COUNT(*)::int FROM messages WHERE ${SENT} AND created_at > NOW() - INTERVAL '7 days') AS emails_week,
       (SELECT COUNT(DISTINCT COALESCE(lead_id::text, LOWER(to_email)))::int FROM messages WHERE ${SENT}) AS emailed,
       (SELECT COUNT(*)::int FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id
          WHERE cl.status = 'pending' AND c.status = 'active') AS queued,
       (SELECT COUNT(DISTINCT COALESCE(lead_id::text, LOWER(from_email)))::int FROM messages WHERE ${REPLIED}) AS replied,
       (SELECT COUNT(DISTINCT COALESCE(lead_id::text, LOWER(from_email)))::int FROM messages WHERE direction = 'in' AND kind = 'negative') AS not_interested,
       (SELECT COUNT(DISTINCT LOWER(email))::int FROM bookings WHERE status = 'confirmed') AS booked,
       (SELECT COUNT(DISTINCT LOWER(b.email))::int FROM bookings b WHERE b.status = 'confirmed' AND ${FROM_OUTREACH}) AS booked_from_outreach,
       (SELECT COUNT(*)::int FROM bookings WHERE status = 'confirmed' AND end_at > NOW()) AS upcoming,
       (SELECT COUNT(*)::int FROM bookings WHERE status = 'confirmed' AND end_at <= NOW()) AS held,
       (SELECT COUNT(*)::int FROM bookings WHERE status = 'cancelled') AS cancelled,
       (SELECT COUNT(*)::int FROM leads WHERE status = 'unsubscribed') AS opted_out,
       (SELECT COUNT(*)::int FROM leads WHERE status = 'bounced') AS bounced`),
    // The last 12 weeks, Monday to Sunday in Sydney time.
    query(
      `WITH w AS (
         SELECT generate_series(date_trunc('week', NOW() AT TIME ZONE $1) - INTERVAL '11 weeks', date_trunc('week', NOW() AT TIME ZONE $1), INTERVAL '1 week') AS week
       ),
       f AS (SELECT date_trunc('week', created_at AT TIME ZONE $1) AS week, COUNT(*)::int AS n FROM leads
             WHERE created_at > NOW() - INTERVAL '13 weeks' GROUP BY 1),
       s AS (SELECT date_trunc('week', created_at AT TIME ZONE $1) AS week, COUNT(*)::int AS n FROM messages
             WHERE ${SENT} AND created_at > NOW() - INTERVAL '13 weeks' GROUP BY 1),
       rp AS (SELECT date_trunc('week', created_at AT TIME ZONE $1) AS week, COUNT(*)::int AS n FROM messages
             WHERE ${REPLIED} AND created_at > NOW() - INTERVAL '13 weeks' GROUP BY 1),
       bk AS (SELECT date_trunc('week', created_at AT TIME ZONE $1) AS week, COUNT(*)::int AS n FROM bookings
             WHERE status = 'confirmed' AND created_at > NOW() - INTERVAL '13 weeks' GROUP BY 1)
       SELECT to_char(w.week, 'YYYY-MM-DD') AS week, COALESCE(f.n, 0) AS found, COALESCE(s.n, 0) AS sent,
         COALESCE(rp.n, 0) AS replies, COALESCE(bk.n, 0) AS booked
       FROM w LEFT JOIN f USING (week) LEFT JOIN s USING (week) LEFT JOIN rp USING (week) LEFT JOIN bk USING (week)
       ORDER BY w.week`,
      [tz],
    ),
    query(
      `SELECT b.*, ${BOOKING_LEAD_COLS} FROM bookings b LEFT JOIN leads l ON l.id = b.lead_id
       WHERE b.status = 'confirmed' AND b.end_at > NOW() ORDER BY b.start_at LIMIT 8`,
    ),
    // What's happened lately: calls booked or cancelled, replies, opt-outs and bounces, searches,
    // and the emails sent each day.
    query(
      `SELECT * FROM (
         (SELECT 'booked' AS kind, b.created_at AS at, b.lead_id, COALESCE(l.company, b.company, b.name) AS who, b.email,
            NULL::text AS detail, b.start_at
          FROM bookings b LEFT JOIN leads l ON l.id = b.lead_id ORDER BY b.created_at DESC LIMIT 20)
         UNION ALL
         (SELECT 'cancelled', b.cancelled_at, b.lead_id, COALESCE(l.company, b.company, b.name), b.email, b.cancel_reason, b.start_at
          FROM bookings b LEFT JOIN leads l ON l.id = b.lead_id WHERE b.status = 'cancelled' ORDER BY b.cancelled_at DESC LIMIT 10)
         UNION ALL
         (SELECT m.kind, m.created_at, m.lead_id, COALESCE(l.company, m.from_email), m.from_email, m.snippet, NULL
          FROM messages m LEFT JOIN leads l ON l.id = m.lead_id
          WHERE m.direction = 'in' AND m.kind IN ('reply', 'negative', 'unsubscribe', 'complaint', 'bounce')
          ORDER BY m.created_at DESC LIMIT 25)
         UNION ALL
         (SELECT 'search', j.finished_at, NULL, NULL, NULL, j.qualified::text, NULL
          FROM scrape_jobs j WHERE j.status = 'done' AND j.finished_at IS NOT NULL AND j.qualified > 0 ORDER BY j.finished_at DESC LIMIT 10)
         UNION ALL
         (SELECT 'sent', MAX(created_at), NULL, NULL, NULL, COUNT(*)::text, NULL
          FROM messages WHERE ${SENT} AND created_at > NOW() - INTERVAL '21 days'
          GROUP BY date_trunc('day', created_at AT TIME ZONE $1))
       ) x ORDER BY at DESC LIMIT 40`,
      [tz],
    ),
    calendarConnection(),
    bookingLimit(),
  ]);
  res.json({
    totals,
    funnel: [
      { key: 'found', label: 'Leads found', value: totals.leads },
      { key: 'emailed', label: 'Emailed', value: totals.emailed },
      { key: 'replied', label: 'Replied', value: totals.replied },
      { key: 'booked', label: 'Booked a call', value: totals.booked_from_outreach },
    ],
    weekly: weekly.rows,
    upcoming: upcoming.rows.map(adminBooking),
    recent: recent.rows,
    calendar: { connected: calendar.connected, email: calendar.email, ok: calendar.check ? calendar.check.ok : null },
    booking_limit: limit,
    timeZone: tz,
  });
});

// What works: of the leads emailed, how many replied, booked a call and bounced, by sector, kind of email, source, lead
// type, "why now" sign, first line and where the address came from. Replies count like the funnel's (including "not
// interested"); a call counts when a confirmed booking is the lead's or came from an address the app wrote to; a bounce
// is a hard bounce, or two soft ones in a month, from the lead's address. `days` keeps leads first emailed in the last
// so many days (0: all time). A lead with two signs counts under both. The first line is where the lead's personal line
// came from as it is now: 'drafted' (the suggestion, chosen), 'written' or 'none'. The address's origin is that of the
// lead's main email as it is now: 'hunter' (found by Hunter, then seen on their site), 'website' (read on their own
// site), 'import' (a CSV) or 'other' (typed by hand, or saved before the app kept track). Files is whether any email
// that went to the lead carried a file ('files') or none did ('none').
export const SEGMENTS = ['vertical', 'email', 'source', 'lead_type', 'why_now', 'first_line', 'address_from', 'files'];
const ADDRESS_FROM = `CASE
        WHEN EXISTS (SELECT 1 FROM contacts c WHERE c.lead_id = l.id AND LOWER(c.email) = LOWER(l.email) AND c.email_source = 'hunter') THEN 'hunter'
        WHEN COALESCE(l.email_source_url, '') <> '' THEN 'website'
        WHEN l.source = 'import' OR EXISTS (SELECT 1 FROM contacts c WHERE c.lead_id = l.id AND LOWER(c.email) = LOWER(l.email)
                                              AND c.email_source IN ('apollo', 'import')) THEN 'import'
        ELSE 'other' END`;
const SEGMENT_SQL = `
  WITH e AS (
    SELECT lead_id, MIN(created_at) AS first_sent, ARRAY_AGG(DISTINCT LOWER(to_email)) AS addresses,
      BOOL_OR(jsonb_typeof(attachments) = 'array' AND jsonb_array_length(attachments) > 0) AS with_files
    FROM messages WHERE ${SENT} AND lead_id IS NOT NULL GROUP BY lead_id
  ), o AS (
    SELECT l.id, COALESCE(l.vertical, '') AS vertical, COALESCE(l.email_role, '') AS email, COALESCE(l.source, '') AS source,
      COALESCE(l.lead_type, '') AS lead_type, COALESCE(NULLIF(l.personal_line_source, ''), 'none') AS first_line,
      ${ADDRESS_FROM} AS address_from, CASE WHEN e.with_files THEN 'files' ELSE 'none' END AS files,
      CASE WHEN jsonb_typeof(l.why_now) = 'array' THEN l.why_now ELSE '[]'::jsonb END AS why_now,
      (EXISTS (SELECT 1 FROM messages m WHERE m.lead_id = l.id AND m.direction = 'in' AND m.kind IN ('reply', 'negative'))
        OR EXISTS (SELECT 1 FROM messages m WHERE m.lead_id IS NULL AND m.direction = 'in' AND m.kind IN ('reply', 'negative')
                     AND LOWER(m.from_email) = ANY(e.addresses))) AS replied,
      (EXISTS (SELECT 1 FROM bookings b WHERE b.status = 'confirmed' AND b.lead_id = l.id)
        OR EXISTS (SELECT 1 FROM bookings b WHERE b.status = 'confirmed' AND LOWER(b.email) = ANY(e.addresses))) AS booked,
      (l.status = 'bounced' OR l.email_status = 'bounced'
        OR EXISTS (SELECT 1 FROM messages m WHERE m.lead_id = l.id AND m.direction = 'in' AND m.kind = 'bounce')) AS bounced
    FROM e JOIN leads l ON l.id = e.lead_id
    WHERE $1::int = 0 OR e.first_sent > NOW() - make_interval(days => $1::int)
  ), signs AS (
    SELECT o.id, o.replied, o.booked, o.bounced, COALESCE(s.key, 'none') AS key
    FROM o LEFT JOIN LATERAL (
      SELECT DISTINCT x->>'key' AS key FROM jsonb_array_elements(o.why_now) x WHERE COALESCE(x->>'key', '') <> ''
    ) s ON TRUE
  )
  ${['vertical', 'email', 'source', 'lead_type', 'first_line', 'address_from', 'files'].map((d) => `
  SELECT '${d}' AS segment, ${d} AS key, COUNT(*)::int AS emailed, COUNT(*) FILTER (WHERE replied)::int AS replied,
    COUNT(*) FILTER (WHERE booked)::int AS booked, COUNT(*) FILTER (WHERE bounced)::int AS bounced FROM o GROUP BY ${d}`).join('\n  UNION ALL')}
  UNION ALL
  SELECT 'why_now', key, COUNT(DISTINCT id)::int, COUNT(DISTINCT id) FILTER (WHERE replied)::int,
    COUNT(DISTINCT id) FILTER (WHERE booked)::int, COUNT(DISTINCT id) FILTER (WHERE bounced)::int FROM signs GROUP BY key
  UNION ALL
  SELECT 'all', '', COUNT(*)::int, COUNT(*) FILTER (WHERE replied)::int, COUNT(*) FILTER (WHERE booked)::int,
    COUNT(*) FILTER (WHERE bounced)::int FROM o`;

// Fewer leads emailed than this in a group, and its rates are shown as too early to compare.
export const SEGMENT_MIN = 20;
const per100 = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null);

r.get('/admin/segments', async (req, res) => {
  const days = intInRange(req.query.days, { min: 0, max: 3650, fallback: 0 });
  const { rows } = await query(SEGMENT_SQL, [days]);
  const withRates = (x) => ({
    ...x, reply_rate: per100(x.replied, x.emailed), booked_rate: per100(x.booked, x.emailed),
    bounce_rate: per100(x.bounced, x.emailed), few: x.emailed < SEGMENT_MIN,
  });
  const all = rows.find((x) => x.segment === 'all') || { emailed: 0, replied: 0, booked: 0, bounced: 0 };
  const segments = {};
  for (const seg of SEGMENTS) {
    // Groups with enough emails first, best reply rate (then booked calls) first; then the small ones, biggest first.
    segments[seg] = rows.filter((x) => x.segment === seg).map(({ segment, ...x }) => withRates(x)).sort((a, b) => (
      a.few !== b.few ? (a.few ? 1 : -1)
        : a.few ? b.emailed - a.emailed || a.key.localeCompare(b.key)
          : b.reply_rate - a.reply_rate || b.booked_rate - a.booked_rate || b.emailed - a.emailed
    ));
  }
  const { segment: _s, key: _k, ...total } = all;
  res.json({ days, min: SEGMENT_MIN, all: withRates(total), segments });
});

// Where each lead is up to. Booked beats everything; then a bounce or opt-out; then their latest reply.
const STAGES = ['found', 'queued', 'emailed', 'replied', 'not_interested', 'booked', 'opted_out', 'bounced'];
const PEOPLE = `
  WITH o AS (
    SELECT lead_id, COUNT(*)::int AS sent, MIN(created_at) AS first_sent, MAX(created_at) AS last_sent
    FROM messages WHERE ${SENT} AND lead_id IS NOT NULL GROUP BY lead_id
  ), i AS (
    SELECT DISTINCT ON (lead_id) lead_id, kind AS last_in_kind, created_at AS last_in_at, snippet AS last_in_snippet
    FROM messages WHERE direction = 'in' AND kind IN ('reply', 'negative', 'unsubscribe', 'complaint', 'bounce') AND lead_id IS NOT NULL
    ORDER BY lead_id, created_at DESC
  ), bk AS (
    SELECT DISTINCT ON (lead_id) lead_id, id AS booking_id, start_at AS booking_start, status AS booking_status, created_at AS booking_made
    FROM bookings WHERE lead_id IS NOT NULL
    ORDER BY lead_id, (status = 'confirmed') DESC, start_at DESC
  ), q AS (
    SELECT cl.lead_id, BOOL_OR(cl.status = 'pending') AS queued, BOOL_OR(cl.status IN ('pending', 'in_progress')) AS in_sequence
    FROM campaign_leads cl GROUP BY cl.lead_id
  ), p AS (
    SELECT l.id, l.company, l.domain, l.website_url, l.email, l.contact_name, l.first_name, l.vertical, l.suburb, l.status, l.created_at,
      l.replied_at, l.booked_at, COALESCE(o.sent, 0) AS sent, o.first_sent, o.last_sent, i.last_in_kind, i.last_in_at, i.last_in_snippet,
      bk.booking_id, bk.booking_start, bk.booking_status, COALESCE(q.queued, FALSE) AS queued, COALESCE(q.in_sequence, FALSE) AS in_sequence,
      CASE
        WHEN bk.booking_status = 'confirmed' THEN 'booked'
        WHEN l.status = 'bounced' THEN 'bounced'
        WHEN l.status = 'unsubscribed' THEN 'opted_out'
        WHEN i.last_in_kind = 'negative' THEN 'not_interested'
        WHEN l.replied_at IS NOT NULL OR i.last_in_kind = 'reply' THEN 'replied'
        WHEN o.sent > 0 THEN 'emailed'
        WHEN q.queued THEN 'queued'
        ELSE 'found'
      END AS stage,
      GREATEST(l.created_at, o.last_sent, i.last_in_at, bk.booking_made) AS last_activity
    FROM leads l LEFT JOIN o ON o.lead_id = l.id LEFT JOIN i ON i.lead_id = l.id
      LEFT JOIN bk ON bk.lead_id = l.id LEFT JOIN q ON q.lead_id = l.id
  )`;

r.get('/admin/people', async (req, res) => {
  const stage = STAGES.includes(req.query.stage) ? req.query.stage : (req.query.stage === 'contacted' ? 'contacted' : 'all');
  const page = pageNumber(req.query.page);
  const pageSize = 50;
  const params = [];
  const where = [];
  if (stage === 'contacted') where.push(`stage NOT IN ('found', 'queued')`);
  else if (stage !== 'all') { params.push(stage); where.push(`stage = $${params.length}`); }
  const search = String(req.query.search || '').trim();
  if (search) {
    params.push(`%${search}%`);
    where.push(`(company ILIKE $${params.length} OR email ILIKE $${params.length} OR domain ILIKE $${params.length} OR contact_name ILIKE $${params.length})`);
  }
  const sqlWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [{ rows }, total, counts] = await Promise.all([
    query(`${PEOPLE} SELECT * FROM p ${sqlWhere} ORDER BY last_activity DESC NULLS LAST, id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, params),
    one(`${PEOPLE} SELECT COUNT(*)::int AS n FROM p ${sqlWhere}`, params),
    query(`${PEOPLE} SELECT stage, COUNT(*)::int AS n FROM p GROUP BY stage`),
  ]);
  const byStage = Object.fromEntries(STAGES.map((s) => [s, 0]));
  for (const c of counts.rows) byStage[c.stage] = c.n;
  byStage.all = Object.values(byStage).reduce((a, b) => a + b, 0);
  byStage.contacted = byStage.all - byStage.found - byStage.queued;
  res.json({ people: rows, total: total.n, page, pageSize, counts: byStage, stage });
});

export default r;
