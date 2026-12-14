// The spam-rate brakes, and the numbers behind the Reputation page.
//
// Google's rule for anyone emailing Gmail users: keep the share of email that people report as spam
// under 0.1%, and never let it reach 0.3%. Gmail shows a sender that number only through Postmaster
// Tools, a day or two late and only on days when enough email reached Gmail users, so the brakes also
// act on the app's own earlier signs:
//   - Replies calling the email spam ("how did you get my email?"): one starts careful mode, two pause.
//   - Opt-outs and "not interested" replies: careful mode at half the pause level (guards.js pauses).
//   - Google's spam rate: careful mode from 0.05% on any recent day, and a pause at 0.08%, before 0.1%.
// Careful mode halves the day's limit, holds follow-ups, and sends first emails only where the email
// carries the lead's own personal line: short, personal emails to the right person are the ones
// nobody reports. It lifts by itself once the signs are more than a week old.
import { config } from '../config.js';
import { query, one } from '../db.js';
import { getState, setState } from '../settings.js';
import { autoPause, countFrom, MIN_SENT } from './guards.js';
import { zonedParts } from './policy.js';

export const SPAM_CAREFUL = 0.0005; // 0.05%: careful mode
export const SPAM_PAUSE = 0.0008; // 0.08%: pause, before reaching Google's line
export const SPAM_LIMIT = 0.001; // 0.1%: Google's line to stay under
export const SPAM_NEVER = 0.003; // 0.3%: Google's hard limit
export const COMPLAINT_PAUSE = 2; // replies calling the email spam since the last pause (within a week)
export const MIN_OPT_OUTS_CAREFUL = 2;
export const CHART_DAYS = 90;
const RECENT_DAYS = 9; // Google's numbers arrive a day or two late, so its "last week" reaches back 9 days
const DAY_MS = 86400000;
const OUT_KINDS = "('campaign', 'direct')";
const DISMISSED_KEY = 'reputation:alert_dismissed';
const GOOGLE_PAUSE_KEY = 'reputation:google_pause_date';

export const CAREFUL_EFFECTS = [
  'Half the usual number of emails a day',
  'Follow-ups wait',
  'First emails go only to leads with a personal line in the email',
  'First emails go without the booking link',
];

const isoDate = (d) => d.toISOString().slice(0, 10);
const addDays = (key, n) => isoDate(new Date(Date.parse(`${key}T00:00:00Z`) + n * DAY_MS));

/** 0.0008 → "0.08%". */
export function formatRate(rate) {
  if (!Number.isFinite(rate)) return '–';
  const p = rate * 100;
  let s = p >= 1 ? p.toFixed(1) : p.toFixed(2);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return `${s}%`;
}

/** "2026-12-10" → "Thu 10 Dec". */
export function dayLabel(date) {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return String(date);
  return d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** Where a Google spam rate sits: ok | watch (careful) | near (paused) | over (past 0.1%) | critical (0.3%+); none without a number. */
export function spamLevel(rate) {
  if (!Number.isFinite(rate)) return 'none';
  if (rate >= SPAM_NEVER) return 'critical';
  if (rate >= SPAM_LIMIT) return 'over';
  if (rate >= SPAM_PAUSE) return 'near';
  if (rate >= SPAM_CAREFUL) return 'watch';
  return 'ok';
}

/** Google's daily numbers for the sending domain, oldest first: [{ date, spam, spf, dkim, dmarc, errors }] (fractions). */
export async function googleDays(days = 120, domain = config.sender.domain) {
  const { rows } = await query(
    `SELECT to_char(date, 'YYYY-MM-DD') AS date, spam_rate AS spam, spf_rate AS spf, dkim_rate AS dkim,
            dmarc_rate AS dmarc, delivery_error_rate AS errors
     FROM postmaster_stats WHERE domain = $1 AND date >= CURRENT_DATE - $2::int ORDER BY date`,
    [domain, days],
  );
  return rows;
}

/**
 * From Google's days: the newest number (`latest`, and `current` when it's from Google's last week)
 * and the worst day in Google's last week (`worst`), which decides careful mode.
 */
export function googleSignal(rows, now = new Date()) {
  const since = isoDate(new Date(now.getTime() - RECENT_DAYS * DAY_MS));
  const rated = (rows || []).filter((r) => Number.isFinite(r.spam));
  const latest = rated[rated.length - 1] || null;
  const worst = rated.filter((r) => r.date >= since).reduce((w, r) => (w && w.spam >= r.spam ? w : r), null);
  const current = latest && latest.date >= since ? latest : null;
  return {
    latest,
    current,
    worst,
    level: spamLevel(current?.spam),
    careful: Boolean(worst && worst.spam >= SPAM_CAREFUL),
  };
}

/** The app's own signs over the last 7 days (opt-outs include replies calling the email spam). */
export async function appSignals(settings, now = new Date()) {
  const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
  const from = await countFrom(now);
  const row = await one(
    `SELECT
       (SELECT COUNT(*) FROM messages WHERE direction = 'out' AND kind IN ${OUT_KINDS} AND created_at > $1)::int AS sent,
       (SELECT COUNT(*) FROM suppressions WHERE reason IN ('unsubscribed', 'not_interested') AND created_at > $1)::int AS opt_outs,
       (SELECT COUNT(*) FROM messages WHERE direction = 'in' AND kind = 'complaint' AND created_at > $1)::int AS complaints,
       (SELECT COUNT(*) FROM messages WHERE direction = 'in' AND kind = 'complaint' AND created_at > $2)::int AS complaints_counting,
       (SELECT MAX(id) FROM messages WHERE direction = 'in' AND kind = 'complaint' AND created_at > $1) AS latest_complaint`,
    [weekAgo, from],
  );
  const pauseRate = Number(settings?.sending?.complaint_pause_rate) || 0.05;
  const carefulRate = pauseRate / 2;
  const optOuts = row.opt_outs + row.complaints;
  return {
    sent: row.sent,
    optOuts,
    optOutRate: row.sent ? optOuts / row.sent : null,
    pauseRate,
    carefulRate,
    optOutsCareful: row.sent >= MIN_SENT && optOuts >= MIN_OPT_OUTS_CAREFUL && optOuts / row.sent >= carefulRate,
    complaints: row.complaints,
    complaintsCounting: row.complaints_counting, // since the last automatic pause: two pause sending
    latestComplaintId: row.latest_complaint ? Number(row.latest_complaint) : null,
  };
}

/** Is careful mode on, and why? { on, reasons: [{ key, text }], google, app } */
export async function carefulMode(settings, now = new Date()) {
  const [rows, app] = await Promise.all([googleDays(RECENT_DAYS + 5), appSignals(settings, now)]);
  const google = googleSignal(rows, now);
  const reasons = [];
  if (google.careful) {
    reasons.push({ key: 'google', text: `Google’s spam rate was ${formatRate(google.worst.spam)} on ${dayLabel(google.worst.date)} (careful mode starts at ${formatRate(SPAM_CAREFUL)}).` });
  }
  if (app.complaints) {
    reasons.push({ key: 'complaints', text: `${app.complaints === 1 ? 'Someone' : `${app.complaints} people`} replied this week calling the email spam or asking how you got their address.` });
  }
  if (app.optOutsCareful) {
    reasons.push({ key: 'opt_outs', text: `${app.optOuts} of the last ${app.sent} emails led to an opt-out or a “not interested” reply (${formatRate(app.optOutRate)}; careful mode starts at ${formatRate(app.carefulRate)}).` });
  }
  return { on: reasons.length > 0, reasons, google, app };
}

/** Pauses sending when Google's newest number reaches 0.08%, once for each day of Google's data. */
export async function googleSpamGuard(now = new Date()) {
  const day = googleSignal(await googleDays(RECENT_DAYS + 5), now).current;
  if (!day || day.spam < SPAM_PAUSE) return false;
  if ((await getState(GOOGLE_PAUSE_KEY)) === day.date) return false; // already paused for that day's number
  await setState(GOOGLE_PAUSE_KEY, day.date);
  await autoPause(`Paused automatically: Google Postmaster Tools says ${formatRate(day.spam)} of the email Gmail users got from ${config.sender.domain} on ${dayLabel(day.date)} was reported as spam. Google wants it under 0.1% and never at 0.3%, so sending stops at ${formatRate(SPAM_PAUSE)}, before it gets there. Check who’s being emailed and what the email says (the Reputation page lists the signs), then resume. Sending stays in careful mode for about a week after.`);
  return true;
}

/** Pauses sending when two people reply calling the email spam (within a week, counted since the last automatic pause). */
export async function complaintReplyGuard(now = new Date()) {
  const from = await countFrom(now);
  const { n } = await one(`SELECT COUNT(*)::int AS n FROM messages WHERE direction = 'in' AND kind = 'complaint' AND created_at > $1`, [from]);
  if (n < COMPLAINT_PAUSE) return false;
  await autoPause(`Paused automatically: ${n} people replied this week calling the email spam or asking how you got their address. People who feel that way also click “Report spam”, and Gmail counts every click against ${config.sender.domain}. Look at who they were and what they were sent (the Reputation page lists them), then resume. If one wasn’t really a complaint, mark it “Not a complaint” there.`);
  return true;
}

const GOOGLE_TITLES = {
  watch: 'Spam rate is rising',
  near: 'Spam rate is close to 0.1%',
  over: 'Spam rate is over 0.1%',
  critical: 'Spam rate is over 0.3%',
};

/**
 * The warning pop-up: when Google's spam rate is closing in on 0.1%, or the app's own signs are up.
 * Each warning has a key; dismissing it hides that warning until something changes (a new day of
 * Google's numbers, a higher level, another complaint or opt-out). Null when all is well.
 */
export async function reputationAlert(settings, now = new Date(), state = null) {
  const s = state || await carefulMode(settings, now);
  const paused = Boolean(settings.sending.paused);
  const day = s.google.current;
  let alert = null;
  if (day && day.spam >= SPAM_CAREFUL) {
    const level = spamLevel(day.spam);
    const rate = formatRate(day.spam);
    const said = `Google Postmaster Tools says ${rate} of the email Gmail users got from ${config.sender.domain} on ${dayLabel(day.date)} was reported as spam.`;
    const message = {
      watch: `${said} Google wants it under 0.1%. Careful mode is on, and sending pauses by itself at ${formatRate(SPAM_PAUSE)}.`,
      near: `${said} That’s close to Google’s 0.1% line, so ${paused ? 'sending is paused' : 'sending pauses'} before it gets there.`,
      over: `${said} That’s over Google’s 0.1% line, and at 0.3% Gmail can send most of your email to spam or turn it away. ${paused ? 'Sending is paused.' : 'Sending pauses.'}`,
      critical: `${said} That’s over Google’s 0.3% limit, so Gmail may be sending much of your email to spam or turning it away. ${paused ? 'Sending is paused.' : 'Sending pauses.'} Only resume once you know what caused it.`,
    }[level];
    alert = { key: `google:${level}:${day.date}`, level, title: GOOGLE_TITLES[level], message, rate: day.spam, date: day.date };
  } else if (s.app.complaints) {
    const n = s.app.complaints;
    // Two complaints since the last automatic pause (or resume) pause sending.
    const more = Math.max(1, COMPLAINT_PAUSE - (s.app.complaintsCounting || 0));
    const next = paused ? 'Sending is paused.' : `Careful mode is on, and ${more === 1 ? 'one more pauses' : `${more === 2 ? 'two' : more} more pause`} sending.`;
    alert = {
      key: `complaints:${s.app.latestComplaintId}`,
      level: n >= COMPLAINT_PAUSE ? 'near' : 'watch',
      title: n === 1 ? 'Someone called your email spam' : `${n} people called your email spam`,
      message: `${n === 1 ? 'A reply this week' : `${n} replies this week`} called the email spam or asked how you got their address. People who feel that way also click “Report spam”, which counts towards Google’s spam rate. ${next}`,
    };
  } else if (s.app.optOutsCareful) {
    alert = {
      key: `opt_outs:${s.app.optOuts}`,
      level: 'watch',
      title: 'More people are opting out',
      message: `${s.app.optOuts} of the last ${s.app.sent} emails led to an opt-out or a “not interested” reply (${formatRate(s.app.optOutRate)}). It often comes before spam reports. ${paused ? 'Sending is paused.' : `Careful mode is on, and sending pauses at ${formatRate(s.app.pauseRate)}.`}`,
    };
  }
  if (!alert) return null;
  return { ...alert, sender: config.sender.expectedEmail, careful: s.on, paused, dismissed: (await getState(DISMISSED_KEY)) === alert.key };
}

/** The Overview's spam-rate card. */
export async function reputationSummary(settings, now = new Date()) {
  const s = await carefulMode(settings, now);
  const latest = s.google.latest;
  return {
    latest: latest ? { date: latest.date, spam: latest.spam, level: spamLevel(latest.spam), current: Boolean(s.google.current) } : null,
    careful: { on: s.on, reasons: s.reasons },
    complaints: s.app.complaints,
    optOuts: s.app.optOuts,
    optOutRate: s.app.optOutRate,
    sent: s.app.sent,
  };
}

export async function dismissAlert(key) {
  await setState(DISMISSED_KEY, String(key || '').slice(0, 200));
}

/** Everything the Reputation page shows. */
export async function reputationReport(settings, now = new Date()) {
  const tz = settings.sending.timezone || 'Australia/Sydney';
  const [careful, days, sent, complaints] = await Promise.all([
    carefulMode(settings, now),
    googleDays(CHART_DAYS + 3),
    query(
      `SELECT to_char((created_at AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS date, COUNT(*)::int AS n
       FROM messages WHERE direction = 'out' AND kind IN ${OUT_KINDS} AND created_at > NOW() - INTERVAL '95 days' GROUP BY 1`,
      [tz],
    ),
    query(
      `SELECT m.id, m.from_email, m.subject, m.snippet, m.created_at, m.lead_id, l.company
       FROM messages m LEFT JOIN leads l ON l.id = m.lead_id
       WHERE m.direction = 'in' AND m.kind = 'complaint' AND m.created_at > NOW() - INTERVAL '30 days'
       ORDER BY m.created_at DESC LIMIT 20`,
    ),
  ]);
  const alert = await reputationAlert(settings, now, careful);
  // One row per day, oldest first: Google's numbers (null when it has none) and the emails sent.
  const byDate = new Map(days.map((d) => [d.date, d]));
  const sentBy = new Map(sent.rows.map((r) => [r.date, r.n]));
  const end = zonedParts(now, tz).dateKey;
  const series = [];
  for (let i = CHART_DAYS - 1; i >= 0; i -= 1) {
    const date = addDays(end, -i);
    const g = byDate.get(date) || {};
    series.push({
      date,
      spam: g.spam ?? null,
      spf: g.spf ?? null,
      dkim: g.dkim ?? null,
      dmarc: g.dmarc ?? null,
      errors: g.errors ?? null,
      sent: sentBy.get(date) || 0,
    });
  }
  const g = careful.google;
  return {
    domain: config.sender.domain,
    senderEmail: config.sender.expectedEmail,
    thresholds: { careful: SPAM_CAREFUL, pause: SPAM_PAUSE, limit: SPAM_LIMIT, never: SPAM_NEVER },
    series,
    latest: g.latest ? { ...g.latest, level: spamLevel(g.latest.spam), current: Boolean(g.current) } : null,
    worst: g.worst || null,
    daysWithData: series.filter((d) => d.spam != null).length,
    careful: { on: careful.on, reasons: careful.reasons, effects: CAREFUL_EFFECTS },
    signals: {
      sent: careful.app.sent,
      optOuts: careful.app.optOuts,
      optOutRate: careful.app.optOutRate,
      carefulRate: careful.app.carefulRate,
      pauseRate: careful.app.pauseRate,
      complaints: careful.app.complaints,
      complaintsCounting: careful.app.complaintsCounting,
      complaintPause: COMPLAINT_PAUSE,
      minSent: MIN_SENT,
    },
    complaints: complaints.rows,
    sending: { paused: Boolean(settings.sending.paused), pausedReason: settings.sending.auto_paused_reason || null },
    alert,
  };
}
