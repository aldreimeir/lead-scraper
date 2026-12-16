// Reads hello@'s inbox over IMAP (imap.gmail.com) with the app password: new messages since the last
// check, parsed into the same shape the Gmail API path produces, so one classifier handles both.
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { isLoopback } from './mailbox-hosts.js';
import { connectFailure } from './connect-errors.js';

let clientFactory = (options) => new ImapFlow(options);

/** Tests swap in a fake mailbox; everything else uses imapflow. */
export function setImapClientFactory(fn) {
  clientFactory = fn || ((options) => new ImapFlow(options));
}

export function imapOptions(acct, pass, extra = {}) {
  const port = Number(acct.imap_port) || 993;
  const local = isLoopback(acct.imap_host);
  return {
    host: acct.imap_host,
    port,
    secure: port === 993,
    doSTARTTLS: port !== 993 && !local ? true : undefined,
    auth: { user: acct.username, pass },
    logger: false,
    connectionTimeout: 15000,
    greetingTimeout: 12000,
    socketTimeout: 60000,
    disableAutoIdle: true,
    ...extra,
  };
}

export function imapErrorText(err) {
  const raw = String(err?.responseText || err?.response || err?.message || 'Unknown error');
  if (err?.authenticationFailed || /AUTHENTICATIONFAILED|Invalid credentials|authentication failed|LOGIN failed/i.test(raw)) {
    return 'Google didn’t accept the app password for reading the inbox.';
  }
  if (/IMAP access is disabled|IMAP is disabled|Web login required/i.test(raw)) {
    return 'IMAP is switched off for this mailbox. A Google Workspace admin can turn it on: admin.google.com → Apps → Google Workspace → Gmail → End user access → POP and IMAP access.';
  }
  return `Couldn’t read the inbox: ${raw.replace(/\s+/g, ' ').slice(0, 200)}`;
}

export async function verifyImapLogin(acct, pass) {
  const client = clientFactory(imapOptions(acct, pass, { verifyOnly: true }));
  try {
    await client.connect();
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: imapErrorText(err),
      blocked: connectFailure(err),
      authFailed: Boolean(err?.authenticationFailed || /AUTHENTICATIONFAILED|Invalid credentials|authentication failed|LOGIN failed/i.test(String(err?.responseText || err?.response || err?.message || ''))),
    };
  } finally {
    try { client.close?.(); } catch { /* already closed */ }
  }
}

const headerValue = (line) => {
  const i = line.indexOf(':');
  return i < 0 ? '' : line.slice(i + 1).replace(/\r?\n[ \t]+/g, ' ').trim();
};

/** Our own Message-IDs quoted anywhere in a message (bounces attach the original's headers). */
export function ownMessageIds(source, domain) {
  if (!domain) return [];
  const re = new RegExp(`<[^<>\\s]{6,200}@${domain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}>`, 'gi');
  return [...new Set(String(source || '').match(re) || [])];
}

/**
 * Parses a raw message into what inbox processing needs:
 * { key, threadId, rfcIds, from, fromEmail, subject, text, snippet, headers: [{name, value}], date }
 */
export async function normalizeMessage(source, { uid, emailId, threadId, senderDomain } = {}) {
  const parsed = await simpleParser(source, { skipImageLinks: true, skipTextToHtml: true, skipTextLinks: true, maxHtmlLengthToParse: 500000 });
  const headers = (parsed.headerLines || []).map((h) => ({ name: h.key, value: headerValue(h.line) }));
  const refs = [].concat(parsed.references || []).flatMap((r) => String(r).split(/\s+/)).filter(Boolean);
  const inReplyTo = parsed.inReplyTo ? String(parsed.inReplyTo).split(/\s+/).filter(Boolean) : [];
  const text = String(parsed.text || '').replace(/\r\n/g, '\n');
  const fromValue = parsed.from?.value?.[0] || {};
  const key = emailId ? `gm:${BigInt(emailId).toString(16)}` : parsed.messageId ? `mid:${parsed.messageId}` : `uid:${uid}`;
  return {
    key,
    threadId: null, // Gmail thread ids from IMAP aren't the API's; replies are matched by Message-ID instead
    imapThreadId: threadId || null,
    rfcIds: [...new Set([...inReplyTo, ...refs, ...ownMessageIds(source, senderDomain)])],
    messageId: parsed.messageId || null,
    from: parsed.from?.text || '',
    fromEmail: String(fromValue.address || '').toLowerCase(),
    subject: parsed.subject || '',
    text,
    snippet: text.replace(/\s+/g, ' ').trim().slice(0, 300),
    headers,
    date: parsed.date || null,
  };
}

/**
 * New INBOX messages since `state.lastUid` (UIDs only grow while UIDVALIDITY stays the same).
 * First run, or after the mailbox was reset, starts from now and looks back `lookbackDays`.
 * Returns { messages: [{ uid, source, emailId, threadId }], uidValidity, lastUid }.
 */
export async function fetchNewMessages(acct, pass, state = {}, { lookbackDays = 3, max = 150, maxBytes = 400000 } = {}) {
  const client = clientFactory(imapOptions(acct, pass));
  await client.connect();
  const out = [];
  let uidValidity = state.uidValidity || null;
  let lastUid = state.lastUid != null ? Number(state.lastUid) : null;
  try {
    const lock = await client.getMailboxLock('INBOX', { readOnly: true });
    try {
      const box = client.mailbox || {};
      const validity = box.uidValidity != null ? String(box.uidValidity) : null;
      const uidNext = Number(box.uidNext || 1);
      let uids;
      if (lastUid == null || validity !== uidValidity) {
        // Start from "now", but don't miss replies that arrived just before the connection.
        const since = new Date(Date.now() - lookbackDays * 86400000);
        uids = (await client.search({ since }, { uid: true })) || [];
        lastUid = uidNext - 1;
        uidValidity = validity;
      } else {
        uids = uidNext - 1 > lastUid ? (await client.search({ uid: `${lastUid + 1}:*` }, { uid: true })) || [] : [];
        uids = uids.filter((u) => u > lastUid);
      }
      uids = [...new Set(uids.map(Number))].sort((a, b) => a - b).slice(-max);
      if (uids.length) {
        for await (const msg of client.fetch(uids.join(','), { uid: true, source: { maxLength: maxBytes }, threadId: true }, { uid: true })) {
          out.push({ uid: Number(msg.uid), source: msg.source, emailId: msg.emailId, threadId: msg.threadId });
        }
        lastUid = Math.max(lastUid, ...uids);
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => client.close?.());
  }
  out.sort((a, b) => a.uid - b.uid);
  return { messages: out, uidValidity, lastUid };
}

/**
 * Looks in Sent (or All Mail) for the email with this Message-ID, sent since `since`. Gmail keeps the
 * Message-ID of mail sent over SMTP and files a copy in Sent. Returns true or false; returns null when
 * the mailbox shows no Sent or All Mail folder over IMAP, so there's nowhere to look. Throws when the
 * mailbox can't be reached.
 */
export async function findSentMessage(acct, pass, { messageId, since } = {}) {
  const client = clientFactory(imapOptions(acct, pass));
  await client.connect();
  try {
    const boxes = (await client.list()) || [];
    const folder = boxes.find((b) => b.specialUse === '\\Sent') || boxes.find((b) => b.specialUse === '\\All');
    if (!folder) return null;
    const lock = await client.getMailboxLock(folder.path, { readOnly: true });
    try {
      const day = since ? new Date(new Date(since).getTime() - 86400000) : undefined;
      const uids = (await client.search({ header: { 'message-id': messageId }, ...(day ? { since: day } : {}) }, { uid: true })) || [];
      return uids.length > 0;
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => client.close?.());
  }
}
