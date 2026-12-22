// Alert emails to the owner (settings.alerts): a search that failed, sending that paused itself, careful
// mode starting, and the booking page losing the calendar. Plain text from the connected mailbox
// (hello@) to the owner's address: hello@ itself unless Settings → Alerts names another. They go to the
// owner, never to a lead, so they don't go through the paced sender and don't count towards its limits.
//
// At most one email per kind of alert every 12 hours, and 6 a day in all. Each is recorded before it's
// handed to the mailbox, so a send whose answer got lost is never repeated. The last 25 are kept for
// Settings → Alerts, including those held back and those that couldn't go. Inbox sync skips mail from
// hello@ itself (inbox.js), so an alert sent to hello@ is never read as a reply.
import { config } from './config.js';
import { tx } from './db.js';
import { randomId } from './crypto.js';
import { getSettings, getState, setState } from './settings.js';
import { buildMime, makeMessageId } from './email/mime.js';
import { deliver, getMailbox } from './email/mailbox.js';

export const ALERT_KINDS = {
  search_failed: 'A search failed',
  sending_paused: 'Sending paused itself',
  careful_mode: 'Careful mode started',
  calendar: 'The booking page lost the calendar',
  test: 'Test alert',
};
export const REPEAT_HOURS = 12;
export const DAILY_MAX = 6;
const REPEAT_MS = REPEAT_HOURS * 3600 * 1000;
const TEST_REPEAT_MS = 60 * 1000;
const KEEP = 25;
const LOG_KEY = 'state:alerts:log';
const LOCK = "SELECT pg_advisory_xact_lock(hashtext('hs-alerts'))";

/** Where alerts go: the address in Settings → Alerts, else the connected mailbox (hello@). */
export function alertAddress(settings, mailbox) {
  return settings.alerts?.email || mailbox?.email || config.sender.expectedEmail;
}

/** The alerts kept for Settings → Alerts, newest first. */
export async function recentAlerts() {
  const log = await getState('alerts:log', []);
  return Array.isArray(log) ? log : [];
}

async function withLog(db, change) {
  await db.query(LOCK);
  const { rows } = await db.query('SELECT value FROM settings WHERE key = $1', [LOG_KEY]);
  const log = Array.isArray(rows[0]?.value) ? rows[0].value : [];
  const { next, result } = change(log);
  await db.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [LOG_KEY, JSON.stringify(next.slice(0, KEEP))],
  );
  return result;
}

const went = (x) => x.status === 'sent' || x.status === 'sending';

/** What happens to a new alert of `kind`, given the log: send it, or hold it back (and why). */
export function alertDecision(log, kind, { now = new Date(), test = false, connected = true } = {}) {
  if (!connected) return { status: 'not_sent', note: 'Email isn’t connected, so this couldn’t be emailed.' };
  const since = now.getTime() - (test ? TEST_REPEAT_MS : REPEAT_MS);
  if (log.some((x) => x.kind === kind && went(x) && new Date(x.at).getTime() > since)) {
    return {
      status: 'held',
      note: test ? 'A test alert went less than a minute ago.' : `One about this went in the last ${REPEAT_HOURS} hours.`,
    };
  }
  const dayAgo = now.getTime() - 24 * 3600 * 1000;
  if (!test && log.filter((x) => went(x) && new Date(x.at).getTime() > dayAgo).length >= DAILY_MAX) {
    return { status: 'held', note: `${DAILY_MAX} alerts went in the last 24 hours, the most a day.` };
  }
  return { status: 'sending', note: null };
}

/** The alert's text: what happened, what to do, and where in the app. Plain text, no tracking. */
export function alertText({ title, lines = [], path = '' }) {
  const base = config.publicBaseUrl;
  return [
    title,
    '',
    ...lines.filter((l) => l != null).map(String),
    ...(base ? ['', `Open the app: ${base}${path || '/'}`] : []),
    '',
    `You get these because alerts are on in Settings → Alerts. At most one email about each kind of problem every ${REPEAT_HOURS} hours.`,
  ].join('\n');
}

/**
 * Records an alert and emails it to the owner, unless alerts are off, one about the same thing went in
 * the last 12 hours, or 6 went today. `alert`: { title, lines: [string], path: where in the app }.
 * Never throws: an alert that can't go is recorded as such. Returns the entry, or null when alerts are off.
 */
export async function raiseAlert(kind, alert, { now = new Date(), test = false } = {}) {
  try {
    const settings = await getSettings();
    if (!test && !settings.alerts?.enabled) return null;
    const mailbox = await getMailbox();
    const connected = Boolean(mailbox.kind && mailbox.connected);
    const to = alertAddress(settings, mailbox);
    const entry = await tx((db) => withLog(db, (log) => {
      const { status, note } = alertDecision(log, kind, { now, test, connected });
      const e = { id: randomId(8), kind, title: String(alert.title).slice(0, 200), at: now.toISOString(), status, note, to };
      return { next: [e, ...log], result: e };
    }));
    if (entry.status !== 'sending') {
      console.warn(`[alerts] ${entry.title} (${entry.note})`);
      return entry;
    }
    let status = 'sent';
    let note = null;
    try {
      const raw = await buildMime({
        from: { name: 'Human Studios Outreach', address: mailbox.email },
        to,
        subject: `Outreach alert: ${entry.title}`,
        text: alertText(alert),
        messageId: makeMessageId(String(mailbox.email).split('@')[1] || config.sender.domain),
      });
      await deliver(raw, { to, mailbox });
    } catch (err) {
      status = 'failed';
      note = `Couldn’t email it: ${String(err.message || err).slice(0, 200)}`;
    }
    await tx((db) => withLog(db, (log) => ({
      next: log.map((x) => (x.id === entry.id ? { ...x, status, note } : x)),
      result: null,
    })));
    console.log(`[alerts] ${entry.title}: ${status}${note ? ` (${note})` : ''}`);
    return { ...entry, status, note };
  } catch (err) {
    console.error('[alerts] couldn’t record or send an alert:', err.message);
    return null;
  }
}

/** Careful mode (reputation.js) as the sender last saw it: emails the owner once when it switches on. */
export async function noteCareful(careful, { now = new Date() } = {}) {
  const on = Boolean(careful?.on);
  const was = Boolean(await getState('alerts:careful_on', false));
  if (on === was) return null;
  await setState('alerts:careful_on', on);
  if (!on) return null;
  return raiseAlert('careful_mode', {
    title: 'Careful mode started',
    lines: [
      ...(careful.reasons || []).map((r) => r.text),
      '',
      'Until it lifts, the day’s limit is halved, follow-ups wait, and only first emails with the lead’s own personal line and no files attached go out. The Reputation page shows why and when it lifts.',
    ],
    path: '/reputation',
  }, { now });
}
