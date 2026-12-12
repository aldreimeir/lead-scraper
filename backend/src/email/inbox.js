// Watches hello@'s inbox for replies, bounces, out-of-office and unsubscribe requests on outreach
// threads, and updates sequences + suppressions. Reads it over IMAP when hello@ is connected with an
// app password (the RawLeads way), or through the Gmail history API after "Sign in with Google".
import { config } from '../config.js';
import { query, one, tx } from '../db.js';
import { decrypt } from '../crypto.js';
import {
  getProfile, listHistory, listMessages, getMessageFull, GmailError,
} from './gmail.js';
import { classifyIncoming, ownReplyText, plainTextFromPayload, header } from './classify.js';
import { addSuppression } from './suppress.js';
import { unsubscribeEmail } from './unsubscribe.js';
import { getSettings } from '../settings.js';
import { getMailbox, markMailAccount } from './mailbox.js';
import { fetchNewMessages, normalizeMessage, imapErrorText } from './imap.js';

const addrOf = (v) => (String(v || '').match(/<([^>]+)>/)?.[1] || String(v || '').trim()).toLowerCase();

async function findCampaignLead({ threadId, rfcIds, fromEmail, failedRecipients, bodyText }) {
  if (threadId) {
    const byThread = await one(
      `SELECT cl.*, c.stop_on_reply FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id WHERE cl.thread_id = $1 ORDER BY cl.id DESC LIMIT 1`,
      [threadId],
    );
    if (byThread) return byThread;
  }
  if (rfcIds?.length) {
    // A reply names the email it answers (In-Reply-To / References); a bounce quotes its headers.
    const byRef = await one(
      `SELECT cl.*, c.stop_on_reply FROM messages m
       JOIN campaign_leads cl ON cl.id = m.campaign_lead_id JOIN campaigns c ON c.id = cl.campaign_id
       WHERE m.direction = 'out' AND m.rfc_message_id = ANY($1) ORDER BY m.id DESC LIMIT 1`,
      [rfcIds],
    );
    if (byRef) return byRef;
    const byKey = await one(
      `SELECT cl.*, c.stop_on_reply FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id
       WHERE cl.thread_id = ANY($1) OR cl.first_rfc_message_id = ANY($1) OR cl.last_rfc_message_id = ANY($1) ORDER BY cl.id DESC LIMIT 1`,
      [rfcIds],
    );
    if (byKey) return byKey;
  }
  const candidates = [...new Set([...(failedRecipients || []), fromEmail].filter(Boolean))];
  // Bounces from other mail servers arrive as new threads: look for a recently emailed address in the body.
  for (const m of String(bodyText || '').matchAll(/[\w.+'-]+@[\w-]+(\.[\w-]+)+/g)) candidates.push(m[0].toLowerCase());
  for (const email of candidates) {
    // eslint-disable-next-line no-await-in-loop
    const row = await one(
      `SELECT cl.*, c.stop_on_reply FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id
       WHERE LOWER(cl.email) = $1 AND cl.last_sent_at > NOW() - INTERVAL '60 days' ORDER BY cl.last_sent_at DESC LIMIT 1`,
      [email],
    );
    if (row) return row;
  }
  return null;
}

async function findLeadByEmail(email) {
  return one('SELECT * FROM leads WHERE LOWER(email) = $1 LIMIT 1', [email]);
}

const refsOf = (headers) => ['In-Reply-To', 'References']
  .flatMap((h) => String(header(headers, h) || '').match(/<[^<>\s]+>/g) || []);

/** Process one new inbox message (Gmail API). Returns the classification, or null if it isn't about outreach. */
export async function processIncoming(gmailId, ownEmail) {
  const exists = await one('SELECT id FROM messages WHERE gmail_message_id = $1', [gmailId]);
  if (exists) return null;
  const msg = await getMessageFull(gmailId);
  const labels = msg.labelIds || [];
  if (!labels.includes('INBOX') || labels.includes('SENT') || labels.includes('DRAFT')) return null;
  const headers = msg.payload?.headers || [];
  const from = header(headers, 'From');
  return processMessage({
    key: gmailId,
    threadId: msg.threadId,
    rfcIds: refsOf(headers),
    from,
    fromEmail: addrOf(from),
    subject: header(headers, 'Subject'),
    text: plainTextFromPayload(msg.payload) || msg.snippet || '',
    snippet: msg.snippet || '',
    headers,
  }, ownEmail);
}

/**
 * Classifies one inbound message and updates the lead, its sequence and the do-not-contact list.
 * msg: { key, threadId, rfcIds, from, fromEmail, subject, text, snippet, headers: [{name, value}] }
 */
export async function processMessage(msg, ownEmail) {
  if (await one('SELECT id FROM messages WHERE gmail_message_id = $1', [msg.key])) return null;
  const fromEmail = msg.fromEmail || addrOf(msg.from);
  if (fromEmail && fromEmail === String(ownEmail || '').toLowerCase()) return null;
  const { from, subject, headers } = msg;
  const body = msg.text || msg.snippet || '';
  const settings = await getSettings();
  const result = classifyIncoming({ from, subject, text: body, headers, ignore: [settings.compliance?.opt_out_text, settings.sender?.signature] });

  const cl = await findCampaignLead({
    threadId: msg.threadId, rfcIds: msg.rfcIds, fromEmail, failedRecipients: result.failedRecipients,
    bodyText: ['bounce', 'soft_bounce'].includes(result.kind) ? body : '',
  });
  const lead = cl ? await one('SELECT * FROM leads WHERE id = $1', [cl.lead_id]) : await findLeadByEmail(fromEmail);
  if (!cl && !lead) return null; // ordinary mail: not ours to read or store

  const own = ownReplyText(body);
  const snippet = (['reply', 'negative', 'unsubscribe', 'complaint'].includes(result.kind) ? own : (msg.snippet || body)).replace(/\s+/g, ' ').slice(0, 400);
  const recipient = (cl?.email || lead?.email || '').toLowerCase();

  await tx(async (db) => {
    await db.query(
      `INSERT INTO messages (campaign_id, campaign_lead_id, lead_id, step_order, direction, kind, to_email, from_email, subject,
         snippet, gmail_message_id, gmail_thread_id, handled)
       VALUES ($1, $2, $3, NULL, 'in', $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (gmail_message_id) WHERE gmail_message_id IS NOT NULL DO NOTHING`,
      [cl?.campaign_id || null, cl?.id || null, lead?.id || null, result.kind, ownEmail, fromEmail, subject, snippet, msg.key,
        msg.threadId || null, ['bounce', 'soft_bounce', 'auto_reply'].includes(result.kind)],
    );

    if (result.kind === 'bounce' && recipient) {
      if (cl) await db.query(`UPDATE campaign_leads SET status = 'bounced', error = $2 WHERE id = $1`, [cl.id, snippet.slice(0, 200)]);
      if (lead) await db.query(`UPDATE leads SET status = 'bounced', email_status = 'bounced', updated_at = NOW() WHERE id = $1`, [lead.id]);
      await addSuppression({ email: recipient, reason: 'bounced', source: 'inbox' }, db);
    } else if (result.kind === 'soft_bounce' && recipient) {
      // "Mailbox full", "try again later": the next email waits a few days. A second one within a month
      // means the mailbox isn't taking mail, so that address isn't emailed again (repeated deferrals
      // count against the sender much like bounces).
      const { rows: [{ n }] } = await db.query(
        `SELECT COUNT(*)::int AS n FROM messages m
         LEFT JOIN campaign_leads c ON c.id = m.campaign_lead_id LEFT JOIN leads l ON l.id = m.lead_id
         WHERE m.direction = 'in' AND m.kind = 'soft_bounce' AND m.created_at > NOW() - INTERVAL '30 days'
           AND (LOWER(c.email) = $1 OR LOWER(l.email) = $1)`,
        [recipient],
      );
      if (n >= 2) {
        await db.query(
          `UPDATE campaign_leads SET status = 'bounced', error = 'Bounced twice in a month (mailbox full or not taking mail)'
           WHERE LOWER(email) = $1 AND status IN ('pending', 'in_progress')`,
          [recipient],
        );
        if (lead) await db.query(`UPDATE leads SET email_status = 'bounced', updated_at = NOW() WHERE id = $1`, [lead.id]);
        await addSuppression({ email: recipient, reason: 'soft_bounced', source: 'inbox' }, db);
      } else if (cl && cl.status === 'in_progress') {
        await db.query(`UPDATE campaign_leads SET next_send_at = GREATEST(next_send_at, NOW() + INTERVAL '4 days') WHERE id = $1`, [cl.id]);
      }
    } else if (result.kind === 'auto_reply') {
      // Out of office: give them a few more days before the next follow-up.
      if (cl && cl.status === 'in_progress') {
        await db.query(`UPDATE campaign_leads SET next_send_at = GREATEST(next_send_at, NOW() + INTERVAL '4 days') WHERE id = $1`, [cl.id]);
      }
    } else if (result.kind === 'complaint') {
      // "This is spam", "how did you get my email": never emailed again (like an opt-out), every
      // sequence to them stops, and the complaint brakes count it (email/reputation.js).
      if (lead) {
        await db.query(`UPDATE leads SET status = 'unsubscribed', replied_at = COALESCE(replied_at, NOW()), updated_at = NOW() WHERE id = $1`, [lead.id]);
      }
      for (const address of new Set([recipient, String(fromEmail || '').toLowerCase()].filter((a) => a.includes('@')))) {
        // eslint-disable-next-line no-await-in-loop
        await db.query(
          `UPDATE campaign_leads SET status = 'unsubscribed', error = 'Complained in a reply'
           WHERE LOWER(email) = $1 AND status IN ('pending', 'in_progress', 'failed')`,
          [address],
        );
        // eslint-disable-next-line no-await-in-loop
        await addSuppression({ email: address, reason: 'complained', source: 'reply' }, db);
      }
    } else if (['reply', 'negative', 'unsubscribe'].includes(result.kind)) {
      if (lead) {
        await db.query(
          `UPDATE leads SET status = CASE WHEN status IN ('unsubscribed', 'bounced') THEN status ELSE 'replied' END,
             replied_at = COALESCE(replied_at, NOW()), updated_at = NOW() WHERE id = $1`,
          [lead.id],
        );
      }
      // Any reply stops that lead's sequences (when the campaign says so — on by default).
      await db.query(
        `UPDATE campaign_leads SET status = 'replied'
         WHERE lead_id = $1 AND status IN ('pending', 'in_progress')
           AND campaign_id IN (SELECT id FROM campaigns WHERE stop_on_reply)`,
        [lead?.id || cl.lead_id],
      );
      if (result.kind === 'negative' && recipient) await addSuppression({ email: recipient, reason: 'not_interested', source: 'reply' }, db);
    }
  });
  if (result.kind === 'unsubscribe' && recipient) await unsubscribeEmail(recipient, { source: 'reply' });
  return result.kind;
}

let running = null;

async function syncGmailApi(mailbox) {
  const account = mailbox.account;
  let ids = [];
  let newHistoryId = null;
  if (!account.history_id) {
    const profile = await getProfile();
    await query('UPDATE gmail_account SET history_id = $1, last_sync_at = NOW() WHERE id = 1', [String(profile.historyId)]);
    return { processed: 0, initialised: true };
  }
  try {
    let pageToken;
    do {
      // eslint-disable-next-line no-await-in-loop
      const h = await listHistory(account.history_id, pageToken);
      for (const rec of h.history || []) for (const ma of rec.messagesAdded || []) ids.push(ma.message);
      newHistoryId = h.historyId || newHistoryId;
      pageToken = h.nextPageToken;
    } while (pageToken);
  } catch (err) {
    if (!(err instanceof GmailError) || err.status !== 404) throw err;
    // History expired (inbox not checked for a week+): fall back to a recent search.
    const r = await listMessages('in:inbox newer_than:7d');
    ids = (r.messages || []).map((m) => ({ id: m.id, labelIds: ['INBOX'] }));
    newHistoryId = String((await getProfile()).historyId);
  }
  const seen = new Set();
  const counts = {};
  for (const m of ids) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    if (m.labelIds && !m.labelIds.includes('INBOX')) continue;
    try {
      // eslint-disable-next-line no-await-in-loop
      const kind = await processIncoming(m.id, mailbox.email);
      if (kind) counts[kind] = (counts[kind] || 0) + 1;
    } catch (err) {
      if (err instanceof GmailError && err.status === 404) continue; // deleted before we read it
      throw err;
    }
  }
  await query('UPDATE gmail_account SET history_id = COALESCE($1, history_id), last_sync_at = NOW(), last_error = NULL WHERE id = 1', [newHistoryId]);
  return { processed: seen.size, counts };
}

async function syncImap(mailbox) {
  const acct = mailbox.account;
  const pass = decrypt(acct.password_enc);
  let res;
  try {
    res = await fetchNewMessages(acct, pass, { uidValidity: acct.imap_uidvalidity, lastUid: acct.imap_last_uid });
  } catch (err) {
    await markMailAccount({ imap_error: imapErrorText(err) });
    throw err;
  }
  const counts = {};
  for (const m of res.messages) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const msg = await normalizeMessage(m.source, { uid: m.uid, emailId: m.emailId, threadId: m.threadId, senderDomain: config.sender.domain });
      // eslint-disable-next-line no-await-in-loop
      const kind = await processMessage(msg, mailbox.email);
      if (kind) counts[kind] = (counts[kind] || 0) + 1;
    } catch (err) {
      console.error(`[inbox] message ${m.uid} skipped: ${err.message}`);
    }
  }
  await markMailAccount({ imap_uidvalidity: res.uidValidity, imap_last_uid: res.lastUid, last_sync_at: new Date(), imap_error: null });
  return { processed: res.messages.length, counts };
}

async function runSync() {
  let mailbox = null;
  try {
    mailbox = await getMailbox();
    if (!mailbox.kind || !mailbox.connected) return { skipped: 'not_connected' };
    const result = mailbox.kind === 'smtp' ? await syncImap(mailbox) : await syncGmailApi(mailbox);
    if (result.counts && Object.keys(result.counts).length) console.log('[inbox] processed', JSON.stringify(result.counts));
    return result;
  } catch (err) {
    console.error('[inbox] sync failed:', err.message);
    if (mailbox?.kind === 'gmail_api' && err instanceof GmailError && err.reconnect) {
      await query(`UPDATE gmail_account SET status = 'error', last_error = $1 WHERE id = 1`, [err.message]).catch(() => {});
    }
    return { error: mailbox?.kind === 'smtp' ? imapErrorText(err) : err.message };
  }
}

/** Reads new mail. A call made while a sync is running shares that run instead of starting another. */
export function syncInbox() {
  if (!running) running = runSync().finally(() => { running = null; });
  return running;
}

let timer = null;
export function startInboxSync() {
  timer = setInterval(() => { syncInbox().catch(() => {}); }, config.workers.inboxSyncMs);
  setTimeout(() => syncInbox().catch(() => {}), 8000);
}
export function stopInboxSync() { clearInterval(timer); }
