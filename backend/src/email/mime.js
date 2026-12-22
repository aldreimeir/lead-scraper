// Builds RFC 5322 messages. Plain text = one text/plain part, exactly what a person typing in
// Gmail produces: no HTML, no images, no tracking pixel, no X-Mailer. Files chosen for an email
// (attachments.js) make it multipart/mixed: the text first, then each file as an attachment (never
// shown inside the text, which would make it an HTML email).
import MailComposer from 'nodemailer/lib/mail-composer';
import { randomId } from '../crypto.js';

export function makeMessageId(domain) {
  return `<${randomId(18)}@${domain}>`;
}

/**
 * opts: { from: {name, address}, to, subject, text, html?, replyTo?, inReplyTo?, references?,
 *         messageId?, listUnsubscribe?: { url?, mailto? }, attachments?: [{ filename, content_type, content }] }
 * Returns a Buffer.
 */
export async function buildMime(opts) {
  const headers = {};
  if (opts.listUnsubscribe && (opts.listUnsubscribe.url || opts.listUnsubscribe.mailto)) {
    const parts = [];
    if (opts.listUnsubscribe.url) parts.push(`<${opts.listUnsubscribe.url}>`);
    if (opts.listUnsubscribe.mailto) parts.push(`<mailto:${opts.listUnsubscribe.mailto}?subject=unsubscribe>`);
    headers['List-Unsubscribe'] = parts.join(', ');
    // RFC 8058 one-click: only valid with an https URL.
    if (opts.listUnsubscribe.url?.startsWith('https://')) headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  const mail = new MailComposer({
    from: opts.from,
    to: opts.to,
    subject: opts.subject,
    text: opts.text,
    ...(opts.html ? { html: opts.html } : {}),
    ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
    ...(opts.inReplyTo ? { inReplyTo: opts.inReplyTo } : {}),
    ...(opts.references ? { references: opts.references } : {}),
    messageId: opts.messageId || makeMessageId(String(opts.from?.address || 'localhost').split('@')[1]),
    headers,
    ...(opts.attachments?.length ? {
      attachments: opts.attachments.map((f) => ({
        filename: f.filename, content: f.content, contentType: f.content_type, contentDisposition: 'attachment',
      })),
    } : {}),
    textEncoding: 'quoted-printable',
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return mail.compile().build();
}
