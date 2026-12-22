// Gmail API connector for hello@humanstudios.co (Google Workspace).
// OAuth 2.0 (offline access) → encrypted refresh token in Postgres → users.messages.send.
import { config } from '../config.js';
import { query, one } from '../db.js';
import { encrypt, decrypt, randomId } from '../crypto.js';
import { getState, setState } from '../settings.js';
import { sleep } from '../utils/pool.js';

export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send', // send as hello@humanstudios.co
  'https://www.googleapis.com/auth/gmail.readonly', // detect replies, bounces and unsubscribe requests
];

export class GmailError extends Error {
  constructor(message, { status, code, retryable = false, reconnect = false, outcomeUnknown = false } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.reconnect = reconnect; // the user must reconnect (token revoked / expired / scopes missing)
    // A send Gmail may have taken without the answer arriving: look in Sent before sending it again.
    this.outcomeUnknown = outcomeUnknown;
  }
}

// ---------------------------------------------------------------------------
// OAuth client (from env vars, or pasted into the in-app walkthrough)
// ---------------------------------------------------------------------------

export async function getOAuthClient() {
  if (config.google.clientId && config.google.clientSecret) {
    return { clientId: config.google.clientId, clientSecret: config.google.clientSecret, source: 'env' };
  }
  const saved = await getState('google_oauth_client');
  if (saved?.client_id && saved?.client_secret_enc) {
    const secret = decrypt(saved.client_secret_enc);
    if (secret) return { clientId: saved.client_id, clientSecret: secret, source: 'app' };
  }
  return null;
}

export async function saveOAuthClient(clientId, clientSecret) {
  const id = String(clientId || '').trim();
  const secret = String(clientSecret || '').trim();
  if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(id)) {
    throw new GmailError('That doesn’t look like an OAuth Client ID. It ends in “.apps.googleusercontent.com”.', { status: 400 });
  }
  if (secret.length < 10) throw new GmailError('Paste the Client secret shown next to the Client ID.', { status: 400 });
  await setState('google_oauth_client', { client_id: id, client_secret_enc: encrypt(secret), saved_at: new Date().toISOString() });
}

export async function clearOAuthClient() {
  await setState('google_oauth_client', null);
}

export function authUrl({ clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GMAIL_SCOPES.join(' '),
    access_type: 'offline', // refresh token, so sending keeps working
    prompt: 'consent', // always return a refresh token, even on reconnect
    include_granted_scopes: 'true',
    login_hint: config.sender.expectedEmail,
    hd: config.sender.domain, // only accounts on humanstudios.co
    state,
  });
  return `${config.google.authUrl}?${params}`;
}

export async function tokenRequest(params) {
  const resp = await fetch(config.google.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(15000),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const reconnect = json.error === 'invalid_grant' || json.error === 'unauthorized_client';
    const hint = json.error === 'redirect_uri_mismatch'
      ? ' — the redirect URI in Google Cloud must match exactly (see step 4 of the walkthrough).'
      : '';
    throw new GmailError(`Google sign-in failed: ${json.error_description || json.error || resp.status}${hint}`, {
      status: resp.status, code: json.error, reconnect,
    });
  }
  return json;
}

export async function exchangeCode(code, redirectUri) {
  const client = await getOAuthClient();
  if (!client) throw new GmailError('Add your Google OAuth Client ID and secret first.', { status: 400 });
  return tokenRequest({
    code, client_id: client.clientId, client_secret: client.clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code',
  });
}

// ---------------------------------------------------------------------------
// Stored account + access tokens
// ---------------------------------------------------------------------------

export async function getAccount() {
  return one('SELECT * FROM gmail_account WHERE id = 1');
}

let memToken = null; // { token, expiresAt }

async function refreshAccessToken(account) {
  const client = await getOAuthClient();
  const refresh = decrypt(account.refresh_token_enc);
  if (!client || !refresh) {
    throw new GmailError('Gmail is not connected. Open Settings → Email and connect hello@humanstudios.co.', { reconnect: true });
  }
  let json;
  try {
    json = await tokenRequest({
      client_id: client.clientId, client_secret: client.clientSecret, refresh_token: refresh, grant_type: 'refresh_token',
    });
  } catch (err) {
    if (err.reconnect) {
      await query(`UPDATE gmail_account SET status = 'error', last_error = $1 WHERE id = 1`, [
        'Google revoked access (password change, removed app or expired consent). Reconnect Gmail.',
      ]);
    }
    throw err;
  }
  const expiresAt = new Date(Date.now() + (json.expires_in - 60) * 1000);
  memToken = { token: json.access_token, expiresAt };
  await query('UPDATE gmail_account SET access_token_enc = $1, access_token_expires_at = $2 WHERE id = 1', [encrypt(json.access_token), expiresAt]);
  return json.access_token;
}

export async function getAccessToken({ force = false } = {}) {
  if (!force && memToken && memToken.expiresAt > new Date()) return memToken.token;
  const account = await getAccount();
  if (!account?.refresh_token_enc) {
    throw new GmailError('Gmail is not connected. Open Settings → Email and connect hello@humanstudios.co.', { reconnect: true });
  }
  if (!force && account.access_token_enc && account.access_token_expires_at && new Date(account.access_token_expires_at) > new Date()) {
    const token = decrypt(account.access_token_enc);
    if (token) {
      memToken = { token, expiresAt: new Date(account.access_token_expires_at) };
      return token;
    }
  }
  return refreshAccessToken(account);
}

/** Authenticated Gmail API call with retry on rate limits / server errors and one token refresh on 401. */
/**
 * One Gmail API call. Network failures, rate limits and Google's own errors are retried a few times,
 * except with `retry: false`: sending an email is never repeated here, because a send whose answer got
 * lost may already have gone (the sender looks in Sent before trying again). `upload` ({ body: Buffer,
 * contentType }) sends to Gmail's upload address instead, for an email too big to go as JSON.
 */
export async function gmailApi(path, { method = 'GET', body, params, accessToken, attempt = 0, retry = true, upload } = {}) {
  const token = accessToken || await getAccessToken();
  const base = `${config.google.gmailApiBase}/${upload ? 'upload/' : ''}gmail/v1/users/me/`;
  const url = `${base}${path}${params ? `?${new URLSearchParams(params)}` : ''}`;
  let resp;
  try {
    resp = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(upload ? { 'Content-Type': upload.contentType } : (body ? { 'Content-Type': 'application/json' } : {})),
      },
      body: upload ? upload.body : (body ? JSON.stringify(body) : undefined),
      // An email with files can take a while to hand over.
      signal: AbortSignal.timeout(upload ? 120000 : 30000),
    });
  } catch (err) {
    if (!retry) {
      throw new GmailError(`Gmail didn’t answer, so it isn’t known whether this went: ${err.message}`, { retryable: true, outcomeUnknown: true });
    }
    if (attempt < 3) {
      await sleep(1000 * 2 ** attempt);
      return gmailApi(path, { method, body, params, accessToken, attempt: attempt + 1, upload });
    }
    throw new GmailError(`Could not reach Gmail: ${err.message}`, { retryable: true });
  }
  if (resp.status === 401 && attempt === 0 && !accessToken) {
    // Gmail turned the request away before doing anything, so repeating it with a fresh token is safe.
    memToken = null;
    await getAccessToken({ force: true });
    return gmailApi(path, { method, body, params, attempt: attempt + 1, retry, upload });
  }
  const json = await resp.json().catch(() => ({}));
  if (resp.ok) return json;

  const reason = json.error?.errors?.[0]?.reason || json.error?.status || '';
  const message = json.error?.message || `Gmail API error ${resp.status}`;
  const rateLimited = resp.status === 429 || /rateLimitExceeded|userRateLimitExceeded/.test(reason);
  if (retry && (rateLimited || resp.status >= 500) && attempt < 3) {
    await sleep(2000 * 2 ** attempt + Math.random() * 1000);
    return gmailApi(path, { method, body, params, accessToken, attempt: attempt + 1, upload });
  }
  throw new GmailError(message, {
    status: resp.status,
    code: reason,
    retryable: rateLimited || resp.status >= 500,
    reconnect: resp.status === 401 || (resp.status === 403 && /insufficient|scope|permission/i.test(message)),
    // Google's own failure can come after the email was handed on; a refusal (4xx) means it didn't go.
    outcomeUnknown: !retry && resp.status >= 500,
  });
}

// ---------------------------------------------------------------------------
// Account operations
// ---------------------------------------------------------------------------

export async function getProfile(accessToken) {
  return gmailApi('profile', { accessToken });
}

export async function getSendAs(accessToken) {
  const json = await gmailApi('settings/sendAs', { accessToken });
  return json.sendAs || [];
}

/** Called by the OAuth callback. Refuses any mailbox other than SENDER_EMAIL. */
export async function completeConnection(tokens) {
  if (!tokens.refresh_token) {
    throw new GmailError('Google did not return a refresh token. Click Connect again (the app always asks for consent so this should not repeat).', { status: 400 });
  }
  const profile = await getProfile(tokens.access_token);
  const email = String(profile.emailAddress || '').toLowerCase();
  if (email !== config.sender.expectedEmail) {
    // Revoke what we were given so a wrong account isn't left authorised.
    await fetch(`${config.google.revokeUrl}?token=${encodeURIComponent(tokens.refresh_token)}`, { method: 'POST', signal: AbortSignal.timeout(8000) }).catch(() => {});
    throw new GmailError(`You signed in as ${email || 'an unknown account'}. Sign in as ${config.sender.expectedEmail} — campaigns must be sent from that address.`, { status: 400, code: 'wrong_account' });
  }
  let displayName = null;
  try {
    const sendAs = await getSendAs(tokens.access_token);
    displayName = (sendAs.find((s) => s.isPrimary) || sendAs[0])?.displayName || null;
  } catch { /* optional */ }
  const expiresAt = new Date(Date.now() + ((tokens.expires_in || 3600) - 60) * 1000);
  await query(
    `INSERT INTO gmail_account (id, email, display_name, refresh_token_enc, access_token_enc, access_token_expires_at, scopes,
       history_id, connected_at, status, last_error)
     VALUES (1, $1, $2, $3, $4, $5, $6, $7, NOW(), 'connected', NULL)
     ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name,
       refresh_token_enc = EXCLUDED.refresh_token_enc, access_token_enc = EXCLUDED.access_token_enc,
       access_token_expires_at = EXCLUDED.access_token_expires_at, scopes = EXCLUDED.scopes,
       history_id = COALESCE(gmail_account.history_id, EXCLUDED.history_id), connected_at = NOW(),
       status = 'connected', last_error = NULL`,
    [email, displayName, encrypt(tokens.refresh_token), encrypt(tokens.access_token), expiresAt, tokens.scope || GMAIL_SCOPES.join(' '), String(profile.historyId || '')],
  );
  memToken = { token: tokens.access_token, expiresAt };
  return { email, displayName };
}

export async function disconnect() {
  const account = await getAccount();
  const refresh = account && decrypt(account.refresh_token_enc);
  if (refresh) {
    await fetch(`${config.google.revokeUrl}?token=${encodeURIComponent(refresh)}`, { method: 'POST', signal: AbortSignal.timeout(10000) }).catch(() => {});
  }
  memToken = null;
  await query(`UPDATE gmail_account SET refresh_token_enc = NULL, access_token_enc = NULL, access_token_expires_at = NULL,
    status = 'disconnected', last_error = NULL WHERE id = 1`);
}

export async function connectionStatus() {
  const [account, client] = await Promise.all([getAccount(), getOAuthClient()]);
  return {
    expectedEmail: config.sender.expectedEmail,
    clientConfigured: Boolean(client),
    clientSource: client?.source || null,
    connected: Boolean(account?.refresh_token_enc) && account?.status === 'connected',
    status: account?.refresh_token_enc ? account.status : 'disconnected',
    email: account?.email || null,
    displayName: account?.display_name || null,
    connectedAt: account?.connected_at || null,
    lastSyncAt: account?.last_sync_at || null,
    lastError: account?.last_error || null,
  };
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

// Gmail takes a request of up to 5 MB as JSON, where the email grows by a third (base64): anything bigger,
// an email with files, goes to the upload address as the email itself (up to 35 MB).
export const JSON_SEND_MAX = 3 * 1024 * 1024;

/** The body of a multipart upload of an email: its metadata (the thread), then the email as message/rfc822. */
export function uploadBody(raw, { threadId } = {}) {
  const email = Buffer.from(raw);
  let boundary;
  do boundary = `hs_upload_${randomId(12)}`; while (email.includes(boundary));
  const meta = JSON.stringify(threadId ? { threadId } : {});
  return {
    contentType: `multipart/related; boundary=${boundary}`,
    body: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: message/rfc822\r\n\r\n`),
      email,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  };
}

/** Sends an RFC 2822 message (Buffer). Returns { id, threadId, messageId } with Gmail's real Message-ID. */
export async function sendRaw(raw, { threadId } = {}) {
  const sent = raw.length > JSON_SEND_MAX
    ? await gmailApi('messages/send', { method: 'POST', params: { uploadType: 'multipart' }, upload: uploadBody(raw, { threadId }), retry: false })
    : await gmailApi('messages/send', {
      method: 'POST',
      body: { raw: Buffer.from(raw).toString('base64url'), ...(threadId ? { threadId } : {}) },
      retry: false,
    });
  let messageId = null;
  try {
    const meta = await gmailApi(`messages/${sent.id}`, { params: { format: 'metadata', metadataHeaders: 'Message-ID' } });
    messageId = (meta.payload?.headers || []).find((h) => h.name.toLowerCase() === 'message-id')?.value || null;
  } catch { /* the stored local Message-ID is used instead */ }
  return { id: sent.id, threadId: sent.threadId, messageId };
}

const squash = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Looks in Sent for an email to `to` sent since `since` (a few minutes' slack for clocks) with this
 * Message-ID or, as Gmail gives API sends its own Message-ID, this subject. Returns
 * { id, threadId, messageId } or null. Throws a GmailError when Gmail can't be asked.
 */
export async function findSentCopy({ to, since, subject, messageId }) {
  const after = Math.floor((new Date(since).getTime() - 5 * 60000) / 1000);
  const list = await gmailApi('messages', { params: { q: `in:sent to:${to} after:${after}`, maxResults: '10' } });
  for (const { id } of list.messages || []) {
    const meta = await gmailApi(`messages/${id}`, {
      params: [['format', 'metadata'], ['metadataHeaders', 'Message-ID'], ['metadataHeaders', 'Subject'], ['metadataHeaders', 'To']],
    });
    const headers = meta.payload?.headers || [];
    const value = (name) => headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';
    if (!squash(value('To')).includes(squash(to))) continue;
    const sameId = messageId && squash(value('Message-ID')) === squash(messageId);
    const sameSubject = subject && squash(value('Subject')) === squash(subject);
    if (sameId || sameSubject) return { id: meta.id || id, threadId: meta.threadId || null, messageId: value('Message-ID') || null };
  }
  return null;
}

export async function getMessageMeta(id) {
  const params = new URLSearchParams({ format: 'metadata' });
  for (const h of ['From', 'To', 'Subject', 'Date', 'Message-ID', 'In-Reply-To', 'References', 'Auto-Submitted', 'X-Autoreply', 'X-Autorespond', 'Precedence', 'X-Failed-Recipients', 'Content-Type', 'Return-Path']) {
    params.append('metadataHeaders', h);
  }
  return gmailApi(`messages/${id}?${params}`);
}

export async function getMessageFull(id) {
  return gmailApi(`messages/${id}`, { params: { format: 'full' } });
}

export async function listHistory(startHistoryId, pageToken) {
  return gmailApi('history', {
    params: { startHistoryId, historyTypes: 'messageAdded', ...(pageToken ? { pageToken } : {}), maxResults: '200' },
  });
}

export async function listMessages(q, pageToken) {
  return gmailApi('messages', { params: { q, maxResults: '100', ...(pageToken ? { pageToken } : {}) } });
}
