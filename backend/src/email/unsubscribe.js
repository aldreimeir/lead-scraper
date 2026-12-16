// One-click unsubscribe (RFC 8058) + the page behind the List-Unsubscribe link.
import { makeToken, readToken, randomId } from '../crypto.js';
import { query, tx } from '../db.js';
import { addSuppression } from './suppress.js';
import { htmlEscape } from '../utils/text.js';

const YEARS_3 = 3 * 365 * 86400;

// Unsubscribe links are signed with a key of their own, made once and kept in the database, so a new
// SESSION_SECRET never breaks the links in emails already sent. Links made before this key existed
// were signed with SESSION_SECRET and keep working as long as it stays the same.
let linkKey = null;
export async function loadLinkKey() {
  if (linkKey) return linkKey;
  await query(
    `INSERT INTO settings (key, value, updated_at) VALUES ('state:unsubscribe_key', $1::jsonb, NOW())
     ON CONFLICT (key) DO NOTHING`,
    [JSON.stringify({ key: randomId(32), created_at: new Date().toISOString() })],
  );
  const { rows } = await query(`SELECT value FROM settings WHERE key = 'state:unsubscribe_key'`);
  linkKey = rows[0]?.value?.key || null;
  return linkKey;
}

export function unsubscribeToken(email, campaignLeadId = null) {
  // Before the key is loaded (just after a start), SESSION_SECRET signs, as it used to.
  return makeToken({ e: String(email).toLowerCase(), cl: campaignLeadId }, 'unsub', YEARS_3, { key: linkKey || undefined });
}

export function unsubscribeUrl(baseUrl, email, campaignLeadId) {
  if (!baseUrl || !/^https:\/\//.test(baseUrl)) return null; // one-click links must be public https
  return `${baseUrl}/u/${unsubscribeToken(email, campaignLeadId)}`;
}

/** Who a link unsubscribes, or null. Links signed with SESSION_SECRET (from before the key) count too. */
export function readUnsubscribeToken(token) {
  const body = (linkKey && readToken(token, 'unsub', { key: linkKey })) || readToken(token, 'unsub');
  return body?.e ? { email: body.e, campaignLeadId: body.cl || null } : null;
}

/** Suppresses the address and stops every sequence it's in. Idempotent. */
export async function unsubscribeEmail(email, { source = 'link' } = {}) {
  const e = String(email).toLowerCase();
  await tx(async (db) => {
    await addSuppression({ email: e, reason: 'unsubscribed', source }, db);
    await db.query(
      `UPDATE campaign_leads SET status = 'unsubscribed', error = NULL
       WHERE LOWER(email) = $1 AND status IN ('pending', 'in_progress', 'failed')`,
      [e],
    );
    await db.query(`UPDATE leads SET status = 'unsubscribed', updated_at = NOW() WHERE LOWER(email) = $1`, [e]);
  });
}

function maskEmail(email) {
  const [local, domain] = String(email).split('@');
  if (!domain) return email;
  return `${local.slice(0, 2)}${'•'.repeat(Math.max(1, local.length - 2))}@${domain}`;
}

export function unsubscribePage({ email, state, token, senderName = 'Human Studios' }) {
  const title = state === 'done' ? 'You’re unsubscribed' : (state === 'invalid' ? 'Link expired' : 'Unsubscribe');
  const body = state === 'done'
    ? `<p>${htmlEscape(maskEmail(email))} won’t receive any more emails from ${htmlEscape(senderName)}.</p>`
    : state === 'invalid'
      ? `<p>This unsubscribe link isn’t valid any more. Reply to any of our emails with “unsubscribe” and we’ll remove you straight away.</p>`
      : `<p>Stop emails from ${htmlEscape(senderName)} to ${htmlEscape(maskEmail(email))}?</p>
         <form method="post" action="/u/${htmlEscape(token)}"><button type="submit">Unsubscribe</button></form>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${title}</title>
<style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;background:#f5f2ec;color:#1f1f1f}
main{max-width:440px;margin:12vh auto;background:#fff;padding:40px 36px;text-align:center}h1{font-family:Georgia,serif;font-weight:400;font-size:24px;margin:0 0 16px}
p{line-height:1.6;color:#444}button{margin-top:12px;background:#1a1a1a;color:#fff;border:0;padding:12px 26px;font-size:15px;cursor:pointer}
small{display:block;margin-top:28px;letter-spacing:3px;font-size:11px;color:#999}</style></head>
<body><main><h1>${title}</h1>${body}<small>${htmlEscape(senderName.toUpperCase())}</small></main></body></html>`;
}
