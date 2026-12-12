// The Reputation page's API: Google's spam rate for humanstudios.co (from Postmaster Tools), the app's
// own early signs, careful mode, and the warning pop-up.
import { Router } from 'express';
import { one, tx } from '../db.js';
import { getSettings } from '../settings.js';
import { getOAuthClient } from '../email/gmail.js';
import {
  postmasterConnection, postmasterAuthUrl, syncPostmaster, disconnectPostmaster, API_LIBRARY_URL,
} from '../email/postmaster.js';
import { reputationReport, dismissAlert, googleSpamGuard } from '../email/reputation.js';
import { senderStatus } from '../email/sender.js';
import { startGoogleSignIn, redirectUriFor } from './gmail.js';

const r = Router();
r.param('id', (req, res, next, id) => (/^\d+$/.test(id) ? next() : res.status(404).json({ message: 'Not found' })));

async function report(req) {
  const settings = await getSettings({ fresh: true });
  const [rep, postmaster, sender] = await Promise.all([reputationReport(settings), postmasterConnection(), senderStatus()]);
  return {
    ...rep,
    postmaster: { ...postmaster, apiLibraryUrl: API_LIBRARY_URL, redirectUri: redirectUriFor(req) },
    sender: {
      connected: sender.connected, paused: sender.paused, careful: sender.careful, dailyCap: sender.dailyCap, usualDailyCap: sender.usualDailyCap,
    },
  };
}

r.get('/reputation', async (req, res) => res.json(await report(req)));

// Google's sign-in for a read-only Postmaster Tools permission (the same OAuth client as Gmail's).
r.post('/reputation/postmaster/connect', async (req, res) => {
  const client = await getOAuthClient();
  if (!client) {
    return res.status(400).json({ message: 'Add your Google OAuth client first: in Outreach → Settings choose “Gmail — sign in with Google” and follow steps 2 to 5. Postmaster Tools uses the same client.' });
  }
  const { state, redirectUri } = startGoogleSignIn(req, res, 'postmaster');
  return res.json({ url: postmasterAuthUrl({ clientId: client.clientId, redirectUri, state }) });
});

r.post('/reputation/postmaster/sync', async (req, res) => {
  await syncPostmaster();
  await googleSpamGuard();
  res.json(await report(req));
});

r.post('/reputation/postmaster/disconnect', async (req, res) => {
  await disconnectPostmaster();
  res.json(await report(req));
});

r.post('/reputation/alert/dismiss', async (req, res) => {
  await dismissAlert(req.body?.key);
  res.json({ ok: true });
});

// A reply the app read as a complaint that wasn't one: it becomes an ordinary reply again, and the
// address comes off the do-not-contact list (unless it's on it for another reason).
r.post('/reputation/complaints/:id/not-complaint', async (req, res) => {
  const msg = await one(`SELECT * FROM messages WHERE id = $1 AND direction = 'in' AND kind = 'complaint'`, [req.params.id]);
  if (!msg) return res.status(404).json({ message: 'That reply isn’t marked as a complaint any more.' });
  await tx(async (db) => {
    await db.query(`UPDATE messages SET kind = 'reply' WHERE id = $1`, [msg.id]);
    const lead = msg.lead_id ? (await db.query('SELECT id, email FROM leads WHERE id = $1', [msg.lead_id])).rows[0] : null;
    const addresses = [...new Set([msg.from_email, lead?.email].filter(Boolean).map((e) => String(e).trim().toLowerCase()))];
    for (const address of addresses) {
      // eslint-disable-next-line no-await-in-loop
      await db.query(`DELETE FROM suppressions WHERE email = $1 AND reason = 'complained'`, [address]);
      // eslint-disable-next-line no-await-in-loop
      await db.query(
        `UPDATE campaign_leads SET status = 'replied', error = NULL
         WHERE LOWER(email) = $1 AND status = 'unsubscribed' AND error = 'Complained in a reply'`,
        [address],
      );
    }
    if (lead) {
      await db.query(
        `UPDATE leads SET status = 'replied', updated_at = NOW()
         WHERE id = $1 AND status = 'unsubscribed' AND NOT EXISTS (SELECT 1 FROM suppressions WHERE email = LOWER(TRIM($2)))`,
        [lead.id, lead.email || ''],
      );
    }
  });
  res.json(await report(req));
});

export default r;
