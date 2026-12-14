// Gmail connection (OAuth walkthrough), domain DNS check, sending controls and the replies inbox.
import { Router } from 'express';
import { config, publicBaseUrl } from '../config.js';
import { query, one } from '../db.js';
import { makeToken, readToken, randomId } from '../crypto.js';
import { getSettings, updateSettings, getState, setState } from '../settings.js';
import {
  connectionStatus, getOAuthClient, saveOAuthClient, clearOAuthClient, authUrl, exchangeCode, completeConnection,
  disconnect,
} from '../email/gmail.js';
import { getMailbox, deliver } from '../email/mailbox.js';
import { refreshDomainAuth, blocklistStatus } from '../email/guards.js';
import { buildMime, makeMessageId } from '../email/mime.js';
import { withSignature, withBookingLine, bookingFor } from '../email/signature.js';
import { senderStatus, senderIdentity } from '../email/sender.js';
import { syncInbox } from '../email/inbox.js';
import { completePostmasterConnection, syncPostmaster } from '../email/postmaster.js';
import { completeCalendarConnection } from '../booking/calendar.js';
import { sleep } from '../utils/pool.js';

const OAUTH_COOKIE = 'hs_oauth';
export const redirectUriFor = (req) => `${publicBaseUrl(req)}/api/gmail/oauth/callback`;

/**
 * Starts a Google sign-in: a short-lived cookie plus a signed state that names what it's for
 * ('gmail' connects hello@, 'postmaster' reads Postmaster Tools, 'calendar' connects the booking
 * page's Google Calendar). All come back to the same callback, so Google Cloud needs only the one
 * redirect URI.
 */
export function startGoogleSignIn(req, res, purpose = 'gmail') {
  const nonce = randomId(18);
  res.cookie(OAUTH_COOKIE, nonce, {
    httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge: 15 * 60 * 1000, path: '/api/gmail',
  });
  return { state: makeToken({ n: nonce, p: purpose }, 'gmail_oauth', 15 * 60), redirectUri: redirectUriFor(req) };
}

/** Postmaster Tools sign-in: back to the Reputation page with the outcome. */
async function postmasterCallback(req, res) {
  const back = (params) => res.redirect(`/reputation?${new URLSearchParams(params)}`);
  if (req.query.error) {
    const msg = req.query.error === 'access_denied'
      ? 'Google sign-in was cancelled, or this Google account isn’t allowed to use the app (it has to be a humanstudios.co account while the consent screen is “Internal”).'
      : `Google returned: ${req.query.error}`;
    return back({ postmaster: 'error', message: msg });
  }
  try {
    const tokens = await exchangeCode(String(req.query.code || ''), redirectUriFor(req));
    const account = await completePostmasterConnection(tokens);
    // Fetch Google's numbers straight away (without keeping the browser waiting long).
    await Promise.race([syncPostmaster(), sleep(8000)]);
    return back({ postmaster: 'connected', email: account.email || '' });
  } catch (err) {
    return back({ postmaster: 'error', message: err.message });
  }
}

/** Google Calendar sign-in for the booking page: back to Settings → Booking with the outcome. */
async function calendarCallback(req, res) {
  const back = (params) => res.redirect(`/settings/booking?${new URLSearchParams(params)}`);
  if (req.query.error) {
    const msg = req.query.error === 'access_denied'
      ? 'Google sign-in was cancelled, or this Google account isn’t allowed to use the app (it has to be a humanstudios.co account while the consent screen is “Internal”).'
      : `Google returned: ${req.query.error}`;
    return back({ calendar: 'error', message: msg });
  }
  try {
    const tokens = await exchangeCode(String(req.query.code || ''), redirectUriFor(req));
    const account = await completeCalendarConnection(tokens);
    return back({ calendar: 'connected', email: account.email || '' });
  } catch (err) {
    return back({ calendar: 'error', message: err.message });
  }
}

// ---------------------------------------------------------------------------
// Public: Google redirects the browser here after consent. Protected by a signed
// state token bound to a short-lived cookie (standard OAuth CSRF protection).
// ---------------------------------------------------------------------------
export const gmailPublic = Router();

gmailPublic.get('/gmail/oauth/callback', async (req, res) => {
  const back = (params) => res.redirect(`/outreach/settings?${new URLSearchParams(params)}`);
  const nonce = req.cookies?.[OAUTH_COOKIE];
  res.clearCookie(OAUTH_COOKIE, { path: '/api/gmail' });
  const state = readToken(String(req.query.state || ''), 'gmail_oauth');
  if (!state?.n || !nonce || state.n !== nonce) {
    return back({ gmail: 'error', message: 'The sign-in link expired or was opened in another browser. Click “Connect Gmail” again.' });
  }
  if (state.p === 'postmaster') return postmasterCallback(req, res);
  if (state.p === 'calendar') return calendarCallback(req, res);
  if (req.query.error) {
    const msg = req.query.error === 'access_denied'
      ? 'Google sign-in was cancelled, or this Google account isn’t allowed to use the app (check the consent screen is set to “Internal”).'
      : `Google returned: ${req.query.error}`;
    return back({ gmail: 'error', message: msg });
  }
  try {
    const tokens = await exchangeCode(String(req.query.code || ''), redirectUriFor(req));
    const granted = String(tokens.scope || '');
    if (!granted.includes('gmail.send')) {
      return back({ gmail: 'error', message: 'Gmail permission wasn’t granted. Connect again and tick every permission box on Google’s screen.' });
    }
    const account = await completeConnection(tokens);
    // Signing in with Google makes the Gmail API the way hello@ sends from now on.
    await setState('mail_transport', 'gmail_api');
    // Clear an old "reconnect" auto-pause now that access works again.
    const settings = await getSettings({ fresh: true });
    if (/Gmail access stopped working|app password/.test(settings.sending.auto_paused_reason || '')) {
      await updateSettings({ sending: { paused: false, auto_paused_reason: '' } });
    }
    syncInbox().catch(() => {});
    return back({ gmail: 'connected', email: account.email });
  } catch (err) {
    return back({ gmail: 'error', message: err.message });
  }
});

// ---------------------------------------------------------------------------
// Authenticated API
// ---------------------------------------------------------------------------
const r = Router();
r.param('id', (req, res, next, id) => (/^\d+$/.test(id) ? next() : res.status(404).json({ message: 'Not found' })));

r.get('/gmail/status', async (req, res) => {
  const status = await connectionStatus();
  const base = publicBaseUrl(req);
  res.json({
    ...status,
    expectedDomain: config.sender.domain,
    redirectUri: redirectUriFor(req),
    origin: base,
    publicBaseUrlSet: Boolean(config.publicBaseUrl),
    // Google accepts https redirect addresses, plus plain http on localhost for local testing.
    httpsOk: /^https:\/\//.test(base) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base),
    clientFromEnv: Boolean(config.google.clientId && config.google.clientSecret),
  });
});

r.post('/gmail/client', async (req, res) => {
  if (config.google.clientId && config.google.clientSecret) {
    return res.status(400).json({ message: 'The OAuth client is set with GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET on the server. Change it there.' });
  }
  try {
    await saveOAuthClient(req.body?.client_id, req.body?.client_secret);
    res.json({ ok: true });
  } catch (err) {
    res.status(err.status || 400).json({ message: err.message });
  }
});

r.delete('/gmail/client', async (_req, res) => {
  await clearOAuthClient();
  res.json({ ok: true });
});

r.post('/gmail/connect', async (req, res) => {
  const client = await getOAuthClient();
  if (!client) return res.status(400).json({ message: 'Add the OAuth Client ID and secret first (step 5).' });
  const { state, redirectUri } = startGoogleSignIn(req, res, 'gmail');
  res.json({ url: authUrl({ clientId: client.clientId, redirectUri, state }) });
});

r.post('/gmail/disconnect', async (_req, res) => {
  await disconnect();
  res.json({ ok: true });
});

r.post('/gmail/test', async (req, res) => {
  const mailbox = await getMailbox();
  if (!mailbox.kind || !mailbox.connected) return res.status(400).json({ message: 'Connect hello@humanstudios.co first (Outreach → Settings).' });
  const to = String(req.body?.to || mailbox.email).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return res.status(400).json({ message: 'Enter a valid email address.' });
  const settings = await getSettings();
  const sender = senderIdentity(settings, mailbox);
  // Laid out like an outreach email: the booking line above "Best,", then the signature.
  const text = withSignature(withBookingLine([
    'Hi,',
    '',
    `This is a test from the Human Studios outreach app. It was sent from ${sender.email} ${mailbox.kind === 'smtp' ? 'through Gmail (app password)' : 'through the Gmail API'}, exactly like outreach emails.`,
    '',
    'If it landed in your Primary inbox, the connection is working. In Gmail, open the message, click the three dots and "Show original" to confirm SPF, DKIM and DMARC all say PASS.',
    '',
    'Best,',
  ].join('\n'), bookingFor(settings.sender, { firstEmail: true })), settings.sender.signature || sender.name);
  try {
    const messageId = makeMessageId(sender.email.split('@')[1]);
    const raw = await buildMime({
      from: { name: sender.name, address: sender.email }, to, subject: 'Gmail connection test', text, messageId,
    });
    const sent = await deliver(raw, { from: sender.email, to, mailbox });
    await query(
      `INSERT INTO messages (direction, kind, to_email, from_email, subject, snippet, gmail_message_id, gmail_thread_id, rfc_message_id)
       VALUES ('out', 'test', $1, $2, 'Gmail connection test', $3, $4, $5, $6)`,
      [to, sender.email, text.slice(0, 300), sent.id, sent.threadId, sent.messageId || messageId],
    );
    res.json({ ok: true, to });
  } catch (err) {
    res.status(err.status && err.status < 500 ? 400 : 502).json({ message: err.message });
  }
});

// The domain's DNS (MX, SPF, DKIM, DMARC) and the Spamhaus blocklist. A fresh check also updates the
// sender's own view, so fixing SPF or DKIM lifts the hold on sending straight away.
r.get('/gmail/dns', async (req, res) => {
  const fresh = req.query.fresh === '1';
  const settings = await getSettings();
  const selector = settings.sender.dkim_selector;
  let check = await getState('dns_check');
  let auth = await getState('sender:domain_auth');
  const stale = !check?.checkedAt || Date.now() - new Date(check.checkedAt).getTime() >= 30 * 60 * 1000
    || check.domain !== config.sender.domain || (check.dkimSelector || 'google') !== selector;
  if (fresh || stale) ({ check, auth } = await refreshDomainAuth(settings));
  const blocklist = await blocklistStatus({ fresh });
  res.json({ ...check, hold: auth?.hold || null, blocklist, dkimSelector: selector });
});

// ---------------------------------------------------------------------------
// Sending controls
// ---------------------------------------------------------------------------
r.get('/sending/status', async (_req, res) => res.json(await senderStatus()));

r.post('/sending/pause', async (_req, res) => {
  await updateSettings({ sending: { paused: true } });
  res.json(await senderStatus());
});

r.post('/sending/resume', async (_req, res) => {
  await updateSettings({ sending: { paused: false, auto_paused_reason: '' } });
  res.json(await senderStatus());
});

// ---------------------------------------------------------------------------
// Replies inbox (replies, bounces, unsubscribes and auto-replies found by inbox sync)
// ---------------------------------------------------------------------------
r.get('/replies', async (req, res) => {
  const where = [`m.direction = 'in'`];
  const params = [];
  const kinds = String(req.query.kind || '').split(',').filter(Boolean);
  if (kinds.length) { params.push(kinds); where.push(`m.kind = ANY($${params.length})`); }
  if (req.query.handled === 'false') where.push('m.handled = FALSE');
  const { rows } = await query(
    `SELECT m.*, l.company, l.domain, l.suburb, l.vertical, c.name AS campaign_name
     FROM messages m LEFT JOIN leads l ON l.id = m.lead_id LEFT JOIN campaigns c ON c.id = m.campaign_id
     WHERE ${where.join(' AND ')} ORDER BY m.created_at DESC LIMIT 300`,
    params,
  );
  const { rows: counts } = await query(
    `SELECT kind, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE NOT handled)::int AS unhandled
     FROM messages WHERE direction = 'in' GROUP BY kind`,
  );
  const mailbox = await getMailbox();
  res.json({ replies: rows, counts, lastSyncAt: mailbox.lastSyncAt || null });
});

r.post('/replies/:id/handled', async (req, res) => {
  await query(`UPDATE messages SET handled = $2 WHERE id = $1 AND direction = 'in'`, [req.params.id, req.body?.handled !== false]);
  res.json({ ok: true });
});

r.post('/inbox/sync', async (_req, res) => {
  const result = await syncInbox();
  if (result.error) return res.status(502).json({ message: result.error });
  res.json(result);
});

export default r;
