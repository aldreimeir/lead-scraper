// hello@humanstudios.co's mailbox. Two ways in:
//  - an app password, the way RawLeads connects email (the default): SMTP (smtp.gmail.com) sends and
//    IMAP (imap.gmail.com) reads replies, bounces and opt-outs. Two minutes to set up, no Google Cloud.
//  - "Sign in with Google" (Gmail API), kept for Workspaces where app passwords are switched off.
// The sender and the inbox sync only ever talk to this module.
import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { query, one } from '../db.js';
import { encrypt, decrypt } from '../crypto.js';
import { getState, setState } from '../settings.js';
import { getAccount as getGmailAccount, sendRaw as gmailSendRaw, findSentCopy as gmailFindSentCopy } from './gmail.js';
import { verifyImapLogin, findSentMessage } from './imap.js';
import { isLoopback } from './mailbox-hosts.js';
import { connectFailure, CONNECT_TEXT } from './connect-errors.js';

export { isLoopback, connectFailure };

// Provider presets, as in the RawLeads email setup. hello@ is on Google Workspace, so Gmail is the one.
export const PROVIDERS = {
  gmail: { smtp_host: 'smtp.gmail.com', smtp_port: 587, smtp_secure: false, imap_host: 'imap.gmail.com', imap_port: 993 },
};

export class MailError extends Error {
  constructor(message, { code, responseCode, retryable = false, reconnect = false, dailyLimit = false, blocked = null, outcomeUnknown = false } = {}) {
    super(message);
    this.code = code;
    this.responseCode = responseCode;
    this.retryable = retryable; // try again later (network, 4xx)
    this.reconnect = reconnect; // the app password stopped working: someone has to save a new one
    this.dailyLimit = dailyLimit; // Google's daily sending limit: hold until tomorrow
    this.blocked = blocked; // the mail server couldn't be reached at all: 'timeout', 'refused', ...
    // The connection dropped with no answer, so the email may have gone: look in Sent before resending.
    this.outcomeUnknown = outcomeUnknown;
  }
}

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;


export async function getMailAccount() {
  return one('SELECT * FROM mail_account WHERE id = 1');
}

/** What the Outreach → Settings form sees (RawLeads field names). Never includes the password. */
export function publicMailAccount(row, settings) {
  const fromName = settings?.sender?.from_name || '';
  const fromEmail = row?.from_email || row?.username || config.sender.expectedEmail;
  return {
    configured: Boolean(row?.username && row?.password_enc),
    provider: row?.provider || 'gmail',
    smtp_host: row?.smtp_host || PROVIDERS.gmail.smtp_host,
    smtp_port: row?.smtp_port || PROVIDERS.gmail.smtp_port,
    smtp_secure: row?.smtp_secure ? 1 : 0,
    smtp_user: row?.username || '',
    smtp_from_name: fromName,
    smtp_from_email: fromEmail,
    from_name: fromName,
    from_email: fromEmail,
    status: row?.status || 'disconnected',
    last_error: row?.last_error || null,
    imap_error: row?.imap_error || null,
    verified_at: row?.verified_at || null,
    last_sync_at: row?.last_sync_at || null,
    expected_email: config.sender.expectedEmail,
  };
}

/**
 * Checks the Outreach → Settings form. Returns { values, error }.
 * `existing` supplies the stored password when the field is left blank (RawLeads behaviour).
 */
export function readMailForm(body = {}, existing = null) {
  const preset = PROVIDERS[body.provider] || PROVIDERS.gmail;
  const host = String(body.smtp_host ?? body.host ?? preset.smtp_host).trim().toLowerCase();
  const port = Number(body.smtp_port ?? body.port ?? preset.smtp_port);
  const secureRaw = body.smtp_secure ?? body.secure;
  const secure = secureRaw === undefined ? port === 465 : (String(secureRaw) === '1' || secureRaw === true || secureRaw === 1);
  const username = String(body.smtp_user ?? body.user ?? '').trim().toLowerCase();
  const fromEmail = String(body.smtp_from_email ?? body.from_email ?? username ?? '').trim().toLowerCase() || username;
  // Google shows app passwords in four groups ("abcd efgh ijkl mnop"); the spaces aren't part of it.
  const typed = String(body.smtp_pass ?? body.pass ?? '').replace(/\s+/g, '');
  const expected = config.sender.expectedEmail;

  if (!host || !HOST_RE.test(host)) return { error: 'Enter the SMTP host, e.g. smtp.gmail.com.' };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: 'Enter the SMTP port: 587 for STARTTLS or 465 for SSL / TLS.' };
  if (!EMAIL_RE.test(username)) return { error: `Enter the full email address, ${expected}.` };
  if (username !== expected || fromEmail !== expected) {
    return { error: `Emails can only go out from ${expected}. Use it as both the Gmail address and the From email.` };
  }
  if (!typed && !existing?.password_enc) return { error: 'Paste the 16-character app password. It’s needed the first time.' };

  const imapHost = String(body.imap_host || (host === PROVIDERS.gmail.smtp_host ? PROVIDERS.gmail.imap_host : host)).trim().toLowerCase();
  const imapPort = Number(body.imap_port || PROVIDERS.gmail.imap_port);
  if (!HOST_RE.test(imapHost) || !Number.isInteger(imapPort) || imapPort < 1 || imapPort > 65535) return { error: 'The IMAP server address isn’t valid.' };
  return {
    values: {
      provider: 'gmail',
      smtp_host: host,
      smtp_port: port,
      smtp_secure: secure,
      imap_host: imapHost,
      imap_port: imapPort,
      username,
      from_email: fromEmail,
      password: typed || decrypt(existing.password_enc),
      passwordChanged: Boolean(typed),
    },
  };
}

export function smtpOptions(acct, pass) {
  const local = isLoopback(acct.smtp_host);
  return {
    host: acct.smtp_host,
    port: acct.smtp_port,
    secure: Boolean(acct.smtp_secure),
    // Never send the password in clear text: STARTTLS is required unless the server is this machine.
    requireTLS: !acct.smtp_secure && !local,
    ignoreTLS: local && !acct.smtp_secure,
    auth: { user: acct.username, pass },
    connectionTimeout: 15000,
    greetingTimeout: 12000,
    socketTimeout: 45000,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

/** Turns a nodemailer error into plain words and flags the sender understands. */
export function mailErrorFrom(err) {
  if (err instanceof MailError) return err;
  const code = err?.code;
  const rc = Number(err?.responseCode) || null;
  const raw = String(err?.response || err?.message || 'Unknown error');
  const text = raw.replace(/\s+/g, ' ').slice(0, 300);
  if (rc === 534 || /5\.7\.9|application-specific password/i.test(raw)) {
    return new MailError('Google wants an app password here, not the normal password. Create one at myaccount.google.com/apppasswords and paste it in.', { code, responseCode: rc, reconnect: true });
  }
  if (code === 'EAUTH' || rc === 535 || /username and password not accepted|invalid credentials|authentication failed/i.test(raw)) {
    return new MailError('Google didn’t accept the app password. Check the address, or create a new app password and save it again.', { code, responseCode: rc, reconnect: true });
  }
  if (/5\.4\.5|daily (user )?sending (quota|limit)|sending limit exceeded/i.test(raw)) {
    return new MailError('Google’s daily sending limit for this mailbox is reached. Sending resumes tomorrow.', { code, responseCode: rc, dailyLimit: true });
  }
  const blocked = connectFailure(err);
  if (blocked) {
    return new MailError(`Couldn’t connect to the mail server: ${text}. This server may be blocking outgoing email ports.`, { code, retryable: true, blocked });
  }
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EPROTOCOL', 'ETLS'].includes(code) || (rc && rc >= 400 && rc < 500)) {
    return new MailError(`Couldn’t reach the mail server: ${text}`, { code, responseCode: rc, retryable: true });
  }
  return new MailError(text, { code, responseCode: rc });
}

export async function verifySmtp(acct, pass) {
  const transport = nodemailer.createTransport(smtpOptions(acct, pass));
  try {
    await transport.verify();
    return { ok: true };
  } catch (err) {
    const e = mailErrorFrom(err);
    return { ok: false, error: e.message, blocked: e.blocked || null };
  } finally {
    transport.close();
  }
}

/** Checks sending (SMTP) and reading (IMAP) with these details. Nothing is saved. */
export async function checkMailLogin(acct, pass) {
  const [smtp, imap] = await Promise.all([verifySmtp(acct, pass), verifyImapLogin(acct, pass)]);
  return { smtp, imap };
}

/**
 * What to tell the person when the check failed. When the sending server couldn't be reached at
 * all, says so (the password was never checked), uses the IMAP result to tell them whether the
 * password itself is right, and points to "Sign in with Google", which sends over HTTPS.
 */
export function explainFailedCheck(check, acct, { railway = config.platform.railway } = {}) {
  const { smtp, imap } = check;
  if (smtp.ok || !smtp.blocked) return smtp.error;
  const smtpAt = `${acct.smtp_host}, port ${acct.smtp_port}`;
  const why = CONNECT_TEXT[smtp.blocked] || CONNECT_TEXT.timeout;
  const parts = [];
  if (imap.ok) {
    parts.push('Your app password is right: Gmail accepted it for reading the inbox.');
    parts.push(`But this server can’t connect to Gmail’s sending server (${smtpAt}): ${why}, so emails can’t go out this way.`);
  } else if (imap.blocked) {
    parts.push(`This server can’t connect to Gmail’s mail servers (${smtpAt}, and ${acct.imap_host}, port ${acct.imap_port}): ${why}. Google never saw the password.`);
  } else {
    parts.push(`This server can’t connect to Gmail’s sending server (${smtpAt}): ${why}, so emails can’t go out this way.`);
  }
  parts.push(railway
    ? 'Railway blocks outgoing email ports on its Free, Trial and Hobby plans. Use “Sign in with Google” instead: it sends through the Gmail API over HTTPS, which Railway allows. Or upgrade Railway to the Pro plan and redeploy: Pro allows email ports.'
    : `The network this app runs on is blocking outgoing email (SMTP) connections. Use “Sign in with Google” instead: it sends through the Gmail API over HTTPS. Or ask your host to allow outgoing connections to port ${acct.smtp_port}.`);
  if (!imap.ok && !imap.blocked) {
    parts.push(imap.authFailed
      ? 'Separately, Google didn’t accept this app password for reading the inbox, so check it too.'
      : `Reading the inbox failed too: ${imap.error}`);
  }
  return parts.join(' ');
}

export async function saveMailAccount(values, check) {
  const enc = encrypt(values.password);
  const status = check ? (check.smtp.ok ? 'connected' : 'error') : 'connected';
  await query(
    `INSERT INTO mail_account (id, provider, smtp_host, smtp_port, smtp_secure, imap_host, imap_port, username, password_enc, from_email,
       status, last_error, imap_error, verified_at, updated_at)
     VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())
     ON CONFLICT (id) DO UPDATE SET provider = $1, smtp_host = $2, smtp_port = $3, smtp_secure = $4, imap_host = $5, imap_port = $6,
       username = $7, password_enc = $8, from_email = $9, status = $10, last_error = $11, imap_error = $12,
       verified_at = COALESCE($13, mail_account.verified_at), updated_at = NOW(),
       imap_uidvalidity = CASE WHEN mail_account.username IS DISTINCT FROM $7 OR mail_account.imap_host IS DISTINCT FROM $5 THEN NULL ELSE mail_account.imap_uidvalidity END,
       imap_last_uid = CASE WHEN mail_account.username IS DISTINCT FROM $7 OR mail_account.imap_host IS DISTINCT FROM $5 THEN NULL ELSE mail_account.imap_last_uid END`,
    [values.provider, values.smtp_host, values.smtp_port, values.smtp_secure, values.imap_host, values.imap_port, values.username, enc,
      values.from_email, status, check && !check.smtp.ok ? check.smtp.error : null, check && !check.imap.ok ? check.imap.error : null,
      check?.smtp.ok ? new Date() : null],
  );
  // The most recently connected way in is the one that sends.
  await setState('mail_transport', 'smtp');
  return getMailAccount();
}

export async function disconnectMailAccount() {
  await query(`UPDATE mail_account SET password_enc = NULL, status = 'disconnected', last_error = NULL, imap_error = NULL, updated_at = NOW() WHERE id = 1`);
  if (await getState('mail_transport') === 'smtp') await setState('mail_transport', null);
}

export async function markMailAccount(fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  await query(`UPDATE mail_account SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')}, updated_at = NOW() WHERE id = 1`, keys.map((k) => fields[k]));
}

/**
 * The mailbox that sends right now, whichever way it was connected.
 * { kind: 'smtp'|'gmail_api'|null, connected, email, displayName, status, lastError, lastSyncAt, syncError }
 */
export async function getMailbox() {
  const [smtp, gmail, preferred] = await Promise.all([getMailAccount(), getGmailAccount(), getState('mail_transport')]);
  const smtpSet = Boolean(smtp?.password_enc) && smtp.status !== 'disconnected';
  const gmailSet = Boolean(gmail?.refresh_token_enc) && gmail.status !== 'disconnected';
  let kind = null;
  if (preferred === 'gmail_api' && gmailSet) kind = 'gmail_api';
  else if (smtpSet) kind = 'smtp';
  else if (gmailSet) kind = 'gmail_api';
  if (kind === 'smtp') {
    return {
      kind,
      connected: smtp.status === 'connected',
      email: smtp.from_email || smtp.username,
      displayName: null,
      status: smtp.status,
      lastError: smtp.last_error,
      syncError: smtp.imap_error,
      lastSyncAt: smtp.last_sync_at,
      account: smtp,
    };
  }
  if (kind === 'gmail_api') {
    return {
      kind,
      connected: gmail.status === 'connected',
      email: gmail.email,
      displayName: gmail.display_name,
      status: gmail.status,
      lastError: gmail.last_error,
      syncError: null,
      lastSyncAt: gmail.last_sync_at,
      account: gmail,
    };
  }
  return { kind: null, connected: false, email: config.sender.expectedEmail, displayName: null, status: 'disconnected', lastError: null, syncError: null, lastSyncAt: null, account: null };
}

async function smtpSend(raw, { from, to }) {
  const acct = await getMailAccount();
  const pass = acct?.password_enc ? decrypt(acct.password_enc) : null;
  if (!pass) throw new MailError('Email isn’t connected. Open Outreach → Settings and save hello@’s app password.', { reconnect: true });
  const transport = nodemailer.createTransport(smtpOptions(acct, pass));
  try {
    const info = await transport.sendMail({ envelope: { from, to: [to] }, raw });
    if (info.rejected?.length) throw new MailError(`The mail server refused ${info.rejected.join(', ')}.`, { responseCode: 550 });
    // With a raw message nodemailer reports an invented Message-ID, not the one in the email, so the
    // caller keeps the Message-ID it wrote into the message itself.
    return { id: null, threadId: null, messageId: null };
  } catch (err) {
    const e = mailErrorFrom(err);
    // The server never answered (it didn't refuse): the email may have gone before the line dropped.
    if (!e.responseCode && ['ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'ECONNRESET'].includes(e.code)) e.outcomeUnknown = true;
    throw e;
  } finally {
    transport.close();
  }
}

/**
 * Looks in hello@'s Sent mail for an email that may have gone without the app hearing back: sent to `to`
 * since `since`, with this Message-ID (or, through the Gmail API, which gives each email its own
 * Message-ID, this subject). Returns { id, threadId, messageId } when it's there, null when it isn't.
 * Throws when the mailbox can't be asked, or has no Sent folder to look in.
 */
export async function findSentCopy({ to, since, subject, messageId, mailbox } = {}) {
  const box = mailbox || await getMailbox();
  if (box.kind === 'gmail_api') return gmailFindSentCopy({ to, since, subject, messageId });
  if (box.kind === 'smtp') {
    const acct = await getMailAccount();
    const pass = acct?.password_enc ? decrypt(acct.password_enc) : null;
    if (!pass) throw new MailError('Email isn’t connected.', { reconnect: true });
    const found = await findSentMessage(acct, pass, { messageId, since });
    if (found === null) {
      throw new MailError('Couldn’t check whether this email already went: hello@’s Sent folder isn’t shown over IMAP. In Gmail’s settings → Labels, tick “Show in IMAP” for Sent Mail.', { code: 'NO_SENT_FOLDER' });
    }
    return found ? { id: null, threadId: null, messageId } : null;
  }
  throw new MailError('Email isn’t connected.', { reconnect: true });
}

/**
 * Sends one finished RFC 5322 message through whichever way the mailbox is connected.
 * Returns { id, threadId, messageId }; id/threadId are Gmail's when sent through the Gmail API.
 */
export async function deliver(raw, { threadId, from, to, mailbox } = {}) {
  const box = mailbox || await getMailbox();
  if (box.kind === 'gmail_api') return gmailSendRaw(raw, { threadId: threadId && !String(threadId).startsWith('<') ? threadId : undefined });
  if (box.kind === 'smtp') return smtpSend(raw, { from: from || box.email, to });
  throw new MailError('Email isn’t connected. Open Outreach → Settings and connect hello@humanstudios.co.', { reconnect: true });
}

/** True when the inbox was read recently enough to trust "no reply yet" before a follow-up goes out. */
export function inboxFresh(mailbox, now = new Date(), maxAgeMs = 3 * 3600 * 1000) {
  if (!mailbox?.lastSyncAt) return false;
  return now - new Date(mailbox.lastSyncAt) < maxAgeMs;
}

