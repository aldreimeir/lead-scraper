import { config } from './config.js';
import { makeToken, readToken, safeEqual } from './crypto.js';

export const SESSION_COOKIE = 'hs_session';
const SESSION_TTL = 30 * 24 * 3600;

// Tiny in-memory brute-force guard: 8 attempts per 10 minutes per IP.
const attempts = new Map();
function tooManyAttempts(ip) {
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  attempts.set(ip, list);
  return list.length >= 8;
}
function recordAttempt(ip) {
  if (attempts.size > 5000) { // forget stale IPs so the map can't grow without bound
    const now = Date.now();
    for (const [k, v] of attempts) if (!v.some((t) => now - t < 10 * 60 * 1000)) attempts.delete(k);
  }
  const list = attempts.get(ip) || [];
  list.push(Date.now());
  attempts.set(ip, list);
}

export function authConfigured() {
  return Boolean(config.auth.password);
}

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd,
    maxAge: SESSION_TTL * 1000,
    path: '/',
  };
}

export function currentUser(req) {
  const session = readToken(req.cookies?.[SESSION_COOKIE], 'session');
  return session?.u || null;
}

export function login(req, res) {
  if (!authConfigured()) {
    return res.status(503).json({ error: 'auth_not_configured', message: 'Set AUTH_PASSWORD on the server first.' });
  }
  const ip = req.ip || 'unknown';
  if (tooManyAttempts(ip)) {
    return res.status(429).json({ error: 'too_many_attempts', message: 'Too many attempts. Try again in a few minutes.' });
  }
  const { username = '', password = '' } = req.body || {};
  const ok = safeEqual(String(username).trim().toLowerCase(), config.auth.user.toLowerCase())
    && safeEqual(String(password), config.auth.password);
  if (!ok) {
    recordAttempt(ip);
    return res.status(401).json({ error: 'invalid_credentials', message: 'Wrong username or password.' });
  }
  attempts.delete(ip);
  res.cookie(SESSION_COOKIE, makeToken({ u: config.auth.user }, 'session', SESSION_TTL), cookieOptions());
  return res.json({ user: config.auth.user });
}

export function logout(_req, res) {
  res.clearCookie(SESSION_COOKIE, { ...cookieOptions(), maxAge: undefined });
  res.json({ ok: true });
}

export function requireAuth(req, res, next) {
  if (!authConfigured()) {
    return res.status(503).json({ error: 'auth_not_configured', message: 'Set AUTH_PASSWORD (and SESSION_SECRET) on the server.' });
  }
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  req.user = user;
  return next();
}
