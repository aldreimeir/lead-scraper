import crypto from 'node:crypto';
import { config } from './config.js';

// Production refuses to start without SESSION_SECRET (see index.js). In local development a random
// per-process secret is used instead, so sessions simply reset on restart. Never a fixed fallback:
// a secret that's visible in the source would let anyone forge a login.
const DEV_SECRET = crypto.randomBytes(32).toString('hex');
let warned = false;
function baseSecret() {
  if (config.sessionSecret) return config.sessionSecret;
  if (!warned) {
    console.warn('[security] SESSION_SECRET is not set: using a temporary random secret (sessions and links reset on restart).');
    warned = true;
  }
  return DEV_SECRET;
}

export function hmac(data, purpose = 'sig') {
  return crypto.createHmac('sha256', `${purpose}:${baseSecret()}`).update(String(data)).digest();
}

export function sign(data, purpose) {
  return hmac(data, purpose).toString('base64url');
}

// Compares hashes of the two, which are always the same length, so the time taken gives away neither
// the content nor the length of a secret such as the password.
export function safeEqual(a, b) {
  const ah = crypto.createHash('sha256').update(String(a)).digest();
  const bh = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ah, bh);
}

// ---- Signed, expiring tokens (sessions, OAuth state) -----------------------

// `key` signs with a key of its own instead of one made from SESSION_SECRET (unsubscribe links).
const signWith = (b64, purpose, key) => (key ? crypto.createHmac('sha256', key).update(b64).digest('base64url') : sign(b64, purpose));

export function makeToken(payload, purpose, ttlSeconds, { key } = {}) {
  const body = { ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds };
  const b64 = Buffer.from(JSON.stringify(body)).toString('base64url');
  return `${b64}.${signWith(b64, purpose, key)}`;
}

export function readToken(token, purpose, { key } = {}) {
  if (!token || typeof token !== 'string') return null;
  const [b64, sig] = token.split('.');
  if (!b64 || !sig || !safeEqual(sig, signWith(b64, purpose, key))) return null;
  try {
    const body = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (!body.exp || body.exp < Date.now() / 1000) return null;
    return body;
  } catch {
    return null;
  }
}

// ---- Encryption at rest for OAuth refresh tokens and client secrets -------

function encKey() {
  const material = config.encryptionKey || baseSecret();
  return crypto.createHash('sha256').update(`enc:${material}`).digest();
}

export function encrypt(plain) {
  if (plain == null || plain === '') return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${ct.toString('base64url')}`;
}

export function decrypt(blob) {
  if (!blob) return null;
  const [v, iv, tag, ct] = String(blob).split('.');
  if (v !== 'v1' || !iv || !tag || !ct) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null; // wrong key (SESSION_SECRET changed) or tampered
  }
}

export const randomId = (bytes = 16) => crypto.randomBytes(bytes).toString('base64url');
