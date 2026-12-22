// The sending loop. One email at a time, inside Sydney business hours (not on NSW public holidays or
// over the Christmas break), under daily/hourly caps with a warm-up ramp, spaced out naturally, and
// re-checked against suppressions and the reputation guards (guards.js) and spam-rate brakes
// (reputation.js) at send time.
import { config } from '../config.js';
import { pool, query, one, tx } from '../db.js';
import {
  getSettings, updateSettings, getState, setState, onSenderDomain,
} from '../settings.js';
import { GmailError } from './gmail.js';
import { getMailbox, deliver, inboxFresh, markMailAccount, findSentCopy } from './mailbox.js';
import { buildMime, makeMessageId } from './mime.js';
import { renderStep } from './compose.js';
import { lintEmail } from './lint.js';
import {
  windowInfo, effectiveDailyCap, nextGapSeconds, followUpTime, zonedParts, zonedTimeToUtc, sendingHistory, rampLimit, DAILY_CEILING,
} from './policy.js';
import {
  bounceGuard, complaintGuard, domainAuth, blocklistGuard, alertPaused,
} from './guards.js';
import { noteCareful } from '../alerts.js';
import { carefulMode, googleSpamGuard, complaintReplyGuard } from './reputation.js';
import { unsubscribeUrl, loadLinkKey } from './unsubscribe.js';
import { isSuppressed, addSuppression } from './suppress.js';
import { domainAcceptsMail } from './verify.js';
import { chooseVariant, stepWithVariant } from './variants.js';
import { loadAttachmentFiles, sentSnapshot } from './attachments.js';

export const LOCK_KEY = 72_401; // pg advisory lock: only one sender loop even if two app instances run
const OUT_KINDS = "('campaign', 'direct')";

/** Keeps people's email addresses out of the server's logs: "sarah@label.com" becomes "…@label.com". */
export function hideAddresses(text) {
  return String(text ?? '').replace(/[^\s@<>"'(),;:]+@(?=[^\s@<>"'(),;:]+\.)/g, '…@');
}

function todayStart(tz, now = new Date()) {
  const p = zonedParts(now, tz);
  return zonedTimeToUtc(p.year, p.month, p.day, 0, 0, tz);
}

/**
 * Today's count, the last hour's, and the mailbox's sending history: the days in the current warm-up
 * run (a break of 2 weeks or more starts a new one) and the busiest day of the last 2 weeks.
 */
export async function sendStats(settings, now = new Date()) {
  const tz = settings.sending.timezone;
  const start = todayStart(tz, now);
  const [row, days, careful] = await Promise.all([
    one(
      `SELECT
         COUNT(*) FILTER (WHERE created_at >= $1) AS sent_today,
         COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '1 hour') AS sent_last_hour
       FROM messages WHERE direction = 'out' AND kind IN ${OUT_KINDS}`,
      [start],
    ),
    query(
      `SELECT to_char((created_at AT TIME ZONE $2)::date, 'YYYY-MM-DD') AS date, COUNT(*)::int AS n
       FROM messages WHERE direction = 'out' AND kind IN ${OUT_KINDS} AND created_at < $1 AND created_at > $1::timestamptz - INTERVAL '400 days'
       GROUP BY 1`,
      [start, tz],
    ),
    carefulMode(settings, now),
  ]);
  const history = sendingHistory(days.rows, zonedParts(now, tz).dateKey);
  return {
    sentToday: Number(row.sent_today),
    sentLastHour: Number(row.sent_last_hour),
    warmDays: history.warmDays,
    sendingDays: history.warmDays, // older name for the same thing
    recentPeak: history.recentPeak,
    warmupRestarted: history.restarted,
    lastSentDate: history.lastSentDate,
    todayStart: start,
    // Careful mode (reputation.js): half the day's limit, follow-ups wait, personal first emails only.
    careful: { on: careful.on, reasons: careful.reasons },
  };
}

// In careful mode only first emails that carry the lead's own personal line, and no files, go out (the
// step, or one of its A/B variants that's switched on).
const PERSONAL_FIRST_EMAIL = `cl.next_step = 1 AND COALESCE(TRIM(l.personal_line), '') <> ''
  AND EXISTS (SELECT 1 FROM campaign_steps s WHERE s.campaign_id = cl.campaign_id AND s.step_order = 1
    AND ((STRPOS(LOWER(s.subject || ' ' || s.body_text || ' ' || s.body_html), 'personal_line') > 0 AND CARDINALITY(s.attachment_ids) = 0)
      OR EXISTS (SELECT 1 FROM step_variants v WHERE v.step_id = s.id AND v.active AND v.removed_at IS NULL
        AND STRPOS(LOWER(v.subject || ' ' || v.body_text), 'personal_line') > 0 AND CARDINALITY(v.attachment_ids) = 0)))`;

// What careful mode lets through: personal first emails without files, and one-off emails written by hand
// for a single lead (a lead's "Send now" that had to wait: campaigns with origin 'direct').
const CAREFUL_OK = `(c.origin = 'direct' OR (${PERSONAL_FIRST_EMAIL}))`;

// The sender's to send: not paused by hand, and not waiting on a cadence task done by hand (a call,
// a LinkedIn or Instagram message).
export const SENDABLE = `cl.paused_at IS NULL AND NOT EXISTS (SELECT 1 FROM campaign_steps ts
  WHERE ts.campaign_id = cl.campaign_id AND ts.step_order = cl.next_step AND ts.kind <> 'email')`;

export async function senderStatus() {
  const settings = await getSettings({ fresh: true });
  const mailbox = await getMailbox();
  const stats = await sendStats(settings);
  const win = windowInfo(new Date(), settings.sending);
  const cap = effectiveDailyCap(settings.sending, stats);
  const s = settings.sending;
  // Which limit decides today's number: the daily limit, the warm-up ramp, or the busiest recent day.
  const configured = Math.min(DAILY_CEILING, Number(s.daily_cap) || 0);
  const warmCap = s.warmup_enabled ? Number(s.warmup_start_cap) + Number(s.warmup_increment) * stats.warmDays : Infinity;
  const ramp = rampLimit(s, stats.recentPeak);
  const usual = effectiveDailyCap(s, { ...stats, careful: null });
  const capReason = cap < usual ? 'careful' : (usual >= configured ? 'limit' : (warmCap <= ramp ? 'warmup' : 'ramp'));
  // In careful mode: how many due emails are waiting for it to lift.
  const held = stats.careful.on ? await one(
    `SELECT COUNT(*) FILTER (WHERE cl.next_step > 1)::int AS follow_ups,
            COUNT(*) FILTER (WHERE NOT ${CAREFUL_OK} AND cl.next_step = 1)::int AS first_emails
     FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id LEFT JOIN leads l ON l.id = cl.lead_id
     WHERE c.status = 'active' AND cl.status IN ('pending', 'in_progress') AND cl.next_send_at <= NOW() AND ${SENDABLE}`,
  ) : null;
  const [auth, blocklist] = await Promise.all([getState('sender:domain_auth'), getState('sender:blocklist')]);
  const due = await one(
    `SELECT COUNT(*) AS n FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id
     WHERE c.status = 'active' AND cl.status IN ('pending', 'in_progress') AND cl.next_send_at <= NOW() AND ${SENDABLE}`,
  );
  const nextAfter = await getState('sender:next_send_after');
  const blockedUntil = await getState('sender:blocked_until');
  return {
    paused: Boolean(settings.sending.paused),
    pausedReason: settings.sending.auto_paused_reason || null,
    connected: Boolean(mailbox.kind) && mailbox.connected,
    connection: mailbox.kind,
    email: mailbox.email,
    inboxCheckedAt: mailbox.lastSyncAt || null,
    followUpsHeld: Boolean(mailbox.kind) && !inboxFresh(mailbox),
    windowOpen: win.open,
    nextWindowOpen: win.nextOpen,
    dayOff: win.dayOff,
    sentToday: stats.sentToday,
    dailyCap: cap,
    usualDailyCap: usual,
    configuredDailyCap: configured,
    dailyCapReason: capReason,
    recentPeak: stats.recentPeak,
    warmupDay: stats.warmDays + 1,
    warmupEnabled: s.warmup_enabled,
    warmupRestarted: Boolean(s.warmup_enabled && stats.warmupRestarted && warmCap < configured),
    sentLastHour: stats.sentLastHour,
    hourlyCap: settings.sending.hourly_cap,
    dueNow: Number(due.n),
    nextSendAfter: nextAfter && new Date(nextAfter) > new Date() ? nextAfter : null,
    blockedUntil: blockedUntil && new Date(blockedUntil) > new Date() ? blockedUntil : null,
    // Set by the sender's own checks (guards.js) when it has something to send.
    authHold: auth?.domain === config.sender.domain ? auth.hold || null : null,
    blocklist: blocklist?.domain === config.sender.domain
      ? { status: blocklist.status, detail: blocklist.detail, checkedAt: blocklist.checkedAt, via: blocklist.via } : null,
    careful: stats.careful.on
      ? { on: true, reasons: stats.careful.reasons, heldFollowUps: held.follow_ups, heldFirstEmails: held.first_emails }
      : { on: false, reasons: [] },
  };
}

/**
 * Whether a one-off email (a lead's "Send now") may go straight away under the paced sender's rules:
 * Gmail's own limit, sending hours and days off, today's and this hour's limits, and the limit per
 * company a day. Returns null when it may, or { reason, notBefore } when it has to wait in the queue.
 */
export async function sendNowBlocker(settings, to, now = new Date()) {
  const s = settings.sending;
  const tz = s.timezone;
  // The next sending day's opening (after today's limit, or the company's, is used up).
  const nextDay = () => {
    const p = zonedParts(now, tz);
    const midnight = zonedTimeToUtc(p.year, p.month, p.day + 1, 0, 0, tz);
    const w = windowInfo(midnight, s);
    return w.open ? midnight : w.nextOpen;
  };
  const blockedUntil = await getState('sender:blocked_until');
  if (blockedUntil && new Date(blockedUntil) > now) {
    return { reason: 'Gmail’s daily sending limit for this mailbox has been reached', notBefore: new Date(blockedUntil) };
  }
  const win = windowInfo(now, s);
  if (!win.open) {
    return { reason: win.dayOff ? `No emails go out today (${win.dayOff})` : 'It’s outside sending hours', notBefore: win.nextOpen };
  }
  const stats = await sendStats(settings, now);
  const cap = effectiveDailyCap(s, stats);
  if (stats.sentToday >= cap) return { reason: `Today’s limit of ${cap} email${cap === 1 ? '' : 's'} has been reached`, notBefore: nextDay() };
  if (stats.sentLastHour >= s.hourly_cap) return { reason: `This hour’s limit of ${s.hourly_cap} emails has been reached`, notBefore: null };
  const domain = String(to).split('@')[1]?.toLowerCase() || '';
  const domainCap = s.per_domain_daily_cap || 2;
  const { n } = await one(
    `SELECT COUNT(*)::int AS n FROM messages WHERE direction = 'out' AND kind IN ${OUT_KINDS} AND created_at >= $1
       AND LOWER(SPLIT_PART(to_email, '@', 2)) = $2`,
    [stats.todayStart, domain],
  );
  if (n >= domainCap) {
    return { reason: `${n} emails have already gone to @${domain} today (the limit is ${domainCap} a day for each company)`, notBefore: nextDay() };
  }
  return null;
}

/**
 * Runs fn while holding the sender's lock, so no other email goes out at the same moment (on this
 * server or another). Waits up to waitMs for an email being sent to finish; returns { locked: false }
 * if it's still going, otherwise { locked: true, value }.
 */
export async function withSenderLock(fn, { waitMs = 5000 } = {}) {
  const client = await pool.connect();
  let locked = false;
  try {
    const until = Date.now() + waitMs;
    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      locked = (await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY])).rows[0].ok;
      if (locked || Date.now() >= until) break;
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => { setTimeout(resolve, 200); });
    }
    if (!locked) return { locked: false };
    return { locked: true, value: await fn() };
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    client.release();
  }
}

/** After an email sent by hand, the paced sender waits as it would after one of its own. */
export async function spaceNextSend(settings, now = new Date()) {
  const stats = await sendStats(settings, now);
  const cap = effectiveDailyCap(settings.sending, stats);
  const win = windowInfo(now, settings.sending);
  const gap = nextGapSeconds(settings.sending, { remainingToday: Math.max(1, cap - stats.sentToday), minutesLeft: win.minutesLeft });
  const next = new Date(now.getTime() + gap * 1000);
  const current = await getState('sender:next_send_after');
  if (!current || new Date(current) < next) await setState('sender:next_send_after', next.toISOString());
}

async function setItem(id, fields) {
  const keys = Object.keys(fields);
  await query(`UPDATE campaign_leads SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => fields[k])]);
}

export function senderIdentity(settings, mailbox) {
  return {
    name: (settings.sender.from_name || mailbox?.displayName || mailbox?.display_name || 'Human Studios').trim(),
    firstName: settings.sender.first_name || null,
    email: mailbox?.email || config.sender.expectedEmail,
  };
}

/**
 * Renders one email for a lead and runs the content checks (lint.js) on it as it would go out, with the
 * files it carries (attachments.js: { filename, size, content_type }).
 */
export function renderAndCheck({ step, lead, campaign, settings, mailbox, to, previous, campaignLeadId, careful = false, attachments = [] }) {
  const sender = senderIdentity(settings, mailbox);
  const unsub = (settings.compliance.list_unsubscribe_header || campaign.format === 'html' || step.builder)
    ? unsubscribeUrl(config.unsubscribeBaseUrl, to, campaignLeadId) : null;
  const rendered = renderStep({ step, lead, campaign, settings, sender, previous, unsubscribeUrl: unsub, careful });
  const lint = lintEmail({
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    format: rendered.html ? 'html' : 'plain',
    isFollowUp: step.step_order > 1,
    missingTags: rendered.missing,
    identity: { domain: config.sender.domain, signature: settings.sender.signature },
    booking: rendered.booking?.url,
    attachments,
  });
  return { sender, unsub, rendered, lint, errors: lint.issues.filter((i) => i.level === 'error') };
}

/**
 * Renders + sends one email from hello@ and returns { gmailId, threadId, rfcId, rendered, attachments }, with
 * the files the step names (step.attachment_ids) attached. Used by the campaign loop, one-off sends and test sends.
 */
export async function composeAndSend({ step, lead, campaign, settings, mailbox, to, previous, campaignLeadId, kind = 'campaign', threadId, inReplyTo, references, subjectPrefix = '', careful = false, messageId: plannedId, beforeDeliver }) {
  const box = mailbox || await getMailbox();
  await loadLinkKey().catch(() => null); // unsubscribe links are signed with their own key once it's loaded
  // The files go with it, or it doesn't go (a file deleted from the library stops it: contentError).
  const files = await loadAttachmentFiles(step.attachment_ids || []);
  const {
    sender, unsub, rendered, lint, errors,
  } = renderAndCheck({ step, lead, campaign, settings, mailbox: box, to, previous, campaignLeadId, careful, attachments: files });
  if (errors.length && kind !== 'test') {
    const err = new Error(errors.map((e) => e.message).join(' '));
    err.contentError = true;
    throw err;
  }
  const messageId = plannedId || makeMessageId(sender.email.split('@')[1]);
  const subject = `${subjectPrefix}${rendered.subject}`;
  const raw = await buildMime({
    from: { name: sender.name, address: sender.email },
    to,
    subject,
    text: rendered.text,
    html: rendered.html,
    // Only ever an address on the sending domain (settings refuse any other).
    replyTo: settings.sender.reply_to && onSenderDomain(settings.sender.reply_to) ? settings.sender.reply_to : undefined,
    inReplyTo,
    references,
    messageId,
    listUnsubscribe: settings.compliance.list_unsubscribe_header ? { url: unsub, mailto: sender.email } : null,
    attachments: files,
  });
  const attachments = sentSnapshot(files);
  if (beforeDeliver) await beforeDeliver({ messageId, subject, text: rendered.text, attachments });
  const sent = await deliver(raw, { threadId, from: sender.email, to, mailbox: box });
  const rfcId = sent.messageId || messageId;
  // Gmail API sends report Gmail's thread; SMTP sends are threaded by Message-ID, so that's the key.
  return { gmailId: sent.id, threadId: sent.threadId || null, threadKey: sent.threadId || rfcId, rfcId, rendered, lint, attachments };
}

/** True when the error shows the email didn't go: Gmail or the mail server answered and refused it. */
function definitelyNotSent(err) {
  if (err.outcomeUnknown || err.checkingSent) return false;
  return Boolean(err.reconnect || err.dailyLimit || err.contentError
    || (err.status >= 400 && err.status < 500) || (Number(err.responseCode) >= 400));
}

async function handleSendError(item, err, settings, mailbox) {
  // An email that may have gone keeps its record, so the next try looks in Sent before sending again.
  if (item.send_attempt && definitelyNotSent(err)) {
    await setItem(item.id, { send_attempt: null });
    item.send_attempt = null;
  }
  if (err.reconnect) {
    if (mailbox?.kind === 'gmail_api') {
      await query(`UPDATE gmail_account SET status = 'error', last_error = $1 WHERE id = 1`, [err.message]);
    } else {
      await markMailAccount({ status: 'error', last_error: err.message });
    }
    const reason = mailbox?.kind === 'gmail_api'
      ? 'Paused automatically: Gmail access stopped working. Reconnect hello@humanstudios.co in Outreach → Settings, then resume.'
      : 'Paused automatically: Google stopped accepting hello@’s app password. Save a new one in Outreach → Settings, then resume.';
    await updateSettings({ sending: { paused: true, auto_paused_reason: reason } });
    await alertPaused(reason); // recorded in Settings → Alerts; it can't be emailed while the mailbox is out
    // Nothing went out: this lead goes first once the mailbox is reconnected and sending resumes.
    await setItem(item.id, { next_send_at: new Date(), error: null });
    return;
  }
  if (err.dailyLimit || (err instanceof GmailError && /daily|limit exceeded|quota/i.test(`${err.code} ${err.message}`) && err.status !== 429)) {
    const tomorrow = new Date(Date.now() + 20 * 3600 * 1000);
    await setState('sender:blocked_until', tomorrow.toISOString());
    console.warn('[sender] Gmail daily sending limit reached; holding until', tomorrow.toISOString());
    return;
  }
  const attempts = (item.attempts || 0) + 1;
  if (err.retryable && attempts < 4) {
    await setItem(item.id, { attempts, error: err.message, next_send_at: new Date(Date.now() + 15 * 60000 * attempts) });
    return;
  }
  await setItem(item.id, { status: 'failed', attempts, error: err.message });
}

async function pickNext(settings, stats, { holdFollowUps = false, careful = false } = {}) {
  const { rows } = await query(
    `SELECT cl.*, c.name AS campaign_name, c.format, c.stop_on_reply, c.quote_previous, c.branding, c.daily_limit, c.origin
     FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id LEFT JOIN leads l ON l.id = cl.lead_id
     WHERE c.status = 'active' AND cl.status IN ('pending', 'in_progress') AND cl.next_send_at <= NOW() AND ${SENDABLE}
       ${careful ? `AND ${CAREFUL_OK}` : ''}
     ORDER BY (c.origin = 'direct') DESC, (cl.next_step > 1) DESC, cl.next_send_at ASC, cl.id ASC
     LIMIT 200`,
  );
  if (!rows.length) return null;
  const perCampaign = new Map((await query(
    `SELECT campaign_id, COUNT(*) AS n FROM messages WHERE direction = 'out' AND kind = 'campaign' AND created_at >= $1 GROUP BY campaign_id`,
    [stats.todayStart],
  )).rows.map((r) => [r.campaign_id, Number(r.n)]));
  const perDomain = new Map((await query(
    `SELECT LOWER(SPLIT_PART(to_email, '@', 2)) AS d, COUNT(*) AS n FROM messages
     WHERE direction = 'out' AND kind IN ${OUT_KINDS} AND created_at >= $1 GROUP BY 1`,
    [stats.todayStart],
  )).rows.map((r) => [r.d, Number(r.n)]));
  const domainCap = settings.sending.per_domain_daily_cap || 2;
  return rows.find((r) => {
    // Never follow up on a stale inbox: they might have replied and we haven't read it yet.
    if (holdFollowUps && r.next_step > 1) return false;
    if (r.daily_limit && (perCampaign.get(r.campaign_id) || 0) >= r.daily_limit) return false;
    const d = String(r.email).split('@')[1]?.toLowerCase();
    return (perDomain.get(d) || 0) < domainCap;
  }) || null;
}

async function processItem(item, settings, mailbox, { careful = false } = {}) {
  const lead = await one('SELECT * FROM leads WHERE id = $1', [item.lead_id]);
  if (!lead) return setItem(item.id, { status: 'skipped', error: 'Lead was deleted' });
  if (lead.status === 'unsubscribed') return setItem(item.id, { status: 'unsubscribed' });
  if (lead.status === 'bounced') return setItem(item.id, { status: 'bounced' });
  // A call booked on the booking page (src/booking/) after they were added stops the sequence, like a reply.
  if (lead.booked_at && new Date(lead.booked_at) >= new Date(item.added_at)) return setItem(item.id, { status: 'replied', error: 'Booked a call' });
  // A one-off written by hand (origin 'direct') stops only for a reply that came after it was written.
  if (item.stop_on_reply && lead.replied_at
    && (item.origin !== 'direct' || new Date(lead.replied_at) >= new Date(item.added_at))) return setItem(item.id, { status: 'replied' });
  if (await isSuppressed(item.email)) return setItem(item.id, { status: 'unsubscribed', error: 'On the suppression list' });
  if (lead.no_solicit) return setItem(item.id, { status: 'skipped', error: 'Their website asks for no unsolicited email (Spam Act)' });

  const step = await one('SELECT * FROM campaign_steps WHERE campaign_id = $1 AND step_order = $2', [item.campaign_id, item.next_step]);
  if (!step) return setItem(item.id, { status: 'completed' });
  if (step.kind && step.kind !== 'email') return null; // a task done by hand: it waits for the person doing it

  if (item.next_step === 1) {
    // Two leads can share an address (brands of one group): a first email doesn't go where another email
    // went in the last 30 days. A one-off written by hand for this lead (origin 'direct') still goes.
    if (item.origin !== 'direct') {
      const earlier = await one(
        `SELECT 1 AS x FROM messages WHERE direction = 'out' AND kind IN ${OUT_KINDS} AND created_at > NOW() - INTERVAL '30 days'
           AND LOWER(to_email) = LOWER($1) AND campaign_lead_id IS DISTINCT FROM $2 LIMIT 1`,
        [item.email, item.id],
      );
      if (earlier) return setItem(item.id, { status: 'skipped', error: 'This address was already emailed in the last 30 days' });
    }
    const mx = await domainAcceptsMail(String(item.email).split('@')[1]);
    if (mx.ok === false) {
      await query(`UPDATE leads SET email_status = 'no_mx', updated_at = NOW() WHERE id = $1`, [lead.id]);
      await addSuppression({ email: item.email, reason: 'invalid_domain', source: 'mx_check' });
      return setItem(item.id, { status: 'skipped', error: `Email domain can't receive mail (${mx.detail})` });
    }
  }

  // A later email replies in the same thread, quoting the last one, unless it starts a new thread.
  const newThread = item.next_step > 1 && Boolean(step.new_thread);
  const isFollowUp = item.next_step > 1 && item.thread_id && !newThread;
  const previous = item.next_step > 1 && !newThread ? { text: item.last_body_text, sentAt: item.last_sent_at, subject: item.first_subject } : null;
  const references = [item.first_rfc_message_id, item.last_rfc_message_id].filter(Boolean);
  const campaign = { format: item.format, quote_previous: item.quote_previous, branding: item.branding };
  // An earlier try may have gone without the app hearing back (Gmail's answer got lost, or the server
  // stopped mid-send). Look in Sent first: if it's there, record it instead of sending it again.
  const attempt = item.send_attempt;
  if (attempt?.message_id) {
    let copy;
    try {
      copy = await findSentCopy({ to: item.email, since: attempt.started_at, subject: attempt.subject, messageId: attempt.message_id, mailbox });
    } catch (err) {
      err.checkingSent = true;
      await handleSendError(item, err, settings, mailbox);
      throw err;
    }
    if (copy) {
      const rfcId = copy.messageId || attempt.message_id;
      const found = {
        gmailId: copy.id || null, threadId: copy.threadId || null, threadKey: copy.threadId || rfcId, rfcId,
        rendered: { subject: attempt.subject, text: attempt.text || '' }, attachments: attempt.attachments || [],
      };
      await recordSent(item, step, lead, mailbox, found, { variantId: attempt.variant_id || null, newThread, settings });
      console.log(`[sender] step ${step.step_order} of “${item.campaign_name}” (lead ${lead.id}) had already gone: found in Sent, recorded without sending again`);
      return found;
    }
  }

  // A cadence email with A/B variants: this person gets the variant sent least so far.
  const variant = await chooseVariant(step, { careful });
  const toSend = stepWithVariant(step, variant);

  let sent;
  try {
    sent = await composeAndSend({
      step: toSend, lead, campaign, settings, mailbox, to: item.email, previous, campaignLeadId: item.id, careful,
      threadId: isFollowUp ? item.thread_id : undefined,
      inReplyTo: isFollowUp ? item.last_rfc_message_id : undefined,
      references: isFollowUp && references.length ? [...new Set(references)] : undefined,
      // The same Message-ID on every try, so a copy that went can always be found.
      messageId: attempt?.message_id || undefined,
      // Note what's about to go before handing it to Gmail, and hold this lead for 30 minutes: if the
      // answer never comes (or the server stops mid-send), the next try finds it in Sent instead of
      // sending it twice.
      beforeDeliver: async ({ messageId, subject, text, attachments }) => {
        item.send_attempt = {
          started_at: new Date().toISOString(), message_id: messageId, subject, text: text.slice(0, 20000), variant_id: variant?.id || null, attachments,
        };
        await setItem(item.id, { next_send_at: new Date(Date.now() + 30 * 60000), send_attempt: JSON.stringify(item.send_attempt) });
      },
    });
  } catch (err) {
    if (err.contentError) return setItem(item.id, { status: 'failed', error: err.message, send_attempt: null });
    await handleSendError(item, err, settings, mailbox);
    throw err;
  }

  await recordSent(item, step, lead, mailbox, sent, { variantId: variant?.id || null, newThread, settings });
  console.log(`[sender] sent step ${step.step_order} of “${item.campaign_name}” (lead ${lead.id})`);
  return sent;
}

/** Records an email that went: the message, the person's next step, and the lead as contacted. */
async function recordSent(item, step, lead, mailbox, sent, { variantId = null, newThread = false, settings }) {
  const now = new Date();
  await tx(async (db) => {
    await db.query(
      `INSERT INTO messages (campaign_id, campaign_lead_id, lead_id, step_order, direction, kind, to_email, from_email, subject,
         snippet, gmail_message_id, gmail_thread_id, rfc_message_id, variant_id, body_text, step_id, attachments)
       VALUES ($1, $2, $3, $4, 'out', 'campaign', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [item.campaign_id, item.id, lead.id, step.step_order, item.email, mailbox.email, sent.rendered.subject,
        sent.rendered.text.slice(0, 300), sent.gmailId, sent.threadId, sent.rfcId, variantId, sent.rendered.text.slice(0, 20000), step.id,
        sent.attachments?.length ? JSON.stringify(sent.attachments) : null],
    );
    const next = (await db.query(
      'SELECT step_order, delay_days FROM campaign_steps WHERE campaign_id = $1 AND step_order > $2 ORDER BY step_order LIMIT 1',
      [item.campaign_id, step.step_order],
    )).rows[0];
    // An email that starts a new thread becomes the thread later emails reply in.
    await db.query(
      `UPDATE campaign_leads SET
         status = $2, next_step = $3, next_send_at = $4, attempts = 0, error = NULL, send_attempt = NULL,
         thread_id = CASE WHEN $10 THEN $5 ELSE COALESCE(thread_id, $5) END,
         first_rfc_message_id = CASE WHEN $10 THEN $6 ELSE COALESCE(first_rfc_message_id, $6) END,
         last_rfc_message_id = $6, first_subject = CASE WHEN $10 THEN $7 ELSE COALESCE(first_subject, $7) END,
         last_body_text = $8, last_sent_at = $9, last_step_at = $9
       WHERE id = $1`,
      [item.id, next ? 'in_progress' : 'completed', next ? next.step_order : step.step_order + 1,
        next ? followUpTime(now, next.delay_days, settings.sending) : now, sent.threadKey, sent.rfcId,
        sent.rendered.subject, sent.rendered.text, now, newThread],
    );
    await db.query(
      `UPDATE leads SET status = CASE WHEN status = 'new' THEN 'contacted' ELSE status END, last_contacted_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [lead.id],
    );
  });
}

async function completeFinishedCampaigns() {
  // A cadence stays open for more people; a one-off send is done once everyone has had their emails.
  await query(
    `UPDATE campaigns SET status = 'completed', completed_at = NOW(), updated_at = NOW()
     WHERE status = 'active' AND origin <> 'cadence' AND NOT EXISTS (
       SELECT 1 FROM campaign_leads cl WHERE cl.campaign_id = campaigns.id AND cl.status IN ('pending', 'in_progress'))
     AND EXISTS (SELECT 1 FROM campaign_leads cl WHERE cl.campaign_id = campaigns.id)`,
  );
}

let busy = false;

/** One tick: sends at most one email. Returns a short reason for logging/tests. */
export async function senderTick({ now = new Date() } = {}) {
  if (busy) return 'busy';
  busy = true;
  const client = await pool.connect().catch(() => null);
  if (!client) { busy = false; return 'no_db'; }
  let locked = false;
  try {
    locked = (await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY])).rows[0].ok;
    if (!locked) return 'locked';
    await completeFinishedCampaigns();
    const settings = await getSettings({ fresh: true });
    if (settings.sending.paused) return 'paused';
    const mailbox = await getMailbox();
    if (!mailbox.kind || !mailbox.connected) return 'not_connected';
    const blockedUntil = await getState('sender:blocked_until');
    if (blockedUntil && new Date(blockedUntil) > now) return 'gmail_limit';
    const win = windowInfo(now, settings.sending);
    if (!win.open) return 'outside_window';
    const nextAfter = await getState('sender:next_send_after');
    if (nextAfter && new Date(nextAfter) > now) return 'spacing';
    const stats = await sendStats(settings, now);
    await noteCareful(stats.careful, { now }); // emails the owner when careful mode switches on
    const cap = effectiveDailyCap(settings.sending, stats);
    if (stats.sentToday >= cap) return 'daily_cap';
    if (stats.sentLastHour >= settings.sending.hourly_cap) return 'hourly_cap';
    if (await bounceGuard(settings, now)) return 'bounce_pause';
    if (await complaintGuard(settings, now)) return 'complaint_pause';
    if (await complaintReplyGuard(now)) return 'complaint_reply_pause';
    if (await googleSpamGuard(now)) return 'spam_rate_pause';

    // Careful mode: follow-ups wait, and first emails go only where the email carries a personal line.
    const careful = Boolean(stats.careful?.on);
    const item = await pickNext(settings, stats, { holdFollowUps: careful || !inboxFresh(mailbox, now), careful });
    if (!item) return 'idle';
    // DNS checks, only when an email is about to go (each is cached for hours).
    if ((await domainAuth({ settings, now })).hold) return 'auth_hold';
    if (await blocklistGuard(now)) return 'blocklist_pause';
    let outcome;
    try {
      outcome = (await processItem(item, settings, mailbox, { careful })) ? 'sent' : 'skipped';
    } catch (err) {
      outcome = 'send_failed';
      console.error(`[sender] lead ${item.lead_id}: ${hideAddresses(err.message)}`);
    }
    // Space the next email out across the rest of today's window (a skipped lead sent nothing,
    // so the next one can go straight away; a failed attempt still waits).
    if (outcome !== 'skipped') {
      const gap = nextGapSeconds(settings.sending, { remainingToday: Math.max(1, cap - stats.sentToday - 1), minutesLeft: win.minutesLeft });
      await setState('sender:next_send_after', new Date(Date.now() + gap * 1000).toISOString());
    }
    return outcome;
  } catch (err) {
    console.error('[sender] tick failed:', err.message);
    return 'error';
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    client.release();
    busy = false;
  }
}

let timer = null;
let firstTick = null;
let inflight = null; // the tick in progress, so a stopping server can let an email finish going out
function tickNow() {
  if (inflight) return;
  inflight = senderTick().catch(() => {}).finally(() => { inflight = null; });
}
export function startSender({ firstTickMs = 5000 } = {}) {
  timer = setInterval(tickNow, config.workers.senderTickMs);
  firstTick = setTimeout(tickNow, firstTickMs);
}
/** Stops sending; resolves once an email being sent right now has gone and been recorded (or after waitMs). */
export async function stopSender({ waitMs = 15000 } = {}) {
  clearInterval(timer);
  clearTimeout(firstTick);
  if (!inflight) return;
  let t;
  await Promise.race([inflight, new Promise((resolve) => { t = setTimeout(resolve, waitMs); })]);
  clearTimeout(t);
}
