import { config } from './config.js';
import { makeToken, readToken, safeEqual, sign } from './crypto.js';
import { getState, setState } from './settings.js';
import { recentHits, recordHit, clearHits } from './utils/ratelimit.js';

export const SESSION_COOKIE = 'hs_session';
const SESSION_TTL = 30 * 24 * 3600;

// A sign-in lasts 30 days unless one of these ends it sooner, on every device at once:
// - "Sign out everywhere" (Settings → Display & sign-in): sign-ins from before it no longer count;
// - a new AUTH_PASSWORD or AUTH_USER: each sign-in carries a mark of the password it was made with.
// SESSION_SECRET never needs changing for this (unsubscribe links have their own key).
const passwordMark = () => sign(`${config.auth.user}\n${config.auth.password}`, 'session-password').slice(0, 22);

let validFrom = { value: 0, at: 0 };
async function signInsValidFrom() {
  // Read at most every few seconds; another server picks up "Sign out everywhere" within that time.
  if (Date.now() - validFrom.at < 5000) return validFrom.value;
  const state = await getState('sessions', null);
  validFrom = { value: Number(state?.valid_from) || 0, at: Date.now() };
  return validFrom.value;
}

// Brute-force guard: 8 wrong tries per 10 minutes per IP address. Counted in the database
// (src/utils/ratelimit.js), so a restart or a second server doesn't start the count again.
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_WRONG = 8;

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

export async function currentUser(req) {
  const session = readToken(req.cookies?.[SESSION_COOKIE], 'session');
  if (!session?.u || session.u !== config.auth.user) return null;
  if (typeof session.pw !== 'string' || !safeEqual(session.pw, passwordMark())) return null;
  if (!Number.isFinite(session.iat) || session.iat < await signInsValidFrom()) return null;
  return session.u;
}

export async function login(req, res) {
  if (!authConfigured()) {
    return res.status(503).json({ error: 'auth_not_configured', message: 'Set AUTH_PASSWORD on the server first.' });
  }
  const ip = req.ip || 'unknown';
  if (await recentHits('login', ip, LOGIN_WINDOW_MS) >= LOGIN_MAX_WRONG) {
    return res.status(429).json({ error: 'too_many_attempts', message: 'Too many attempts. Try again in a few minutes.' });
  }
  const { username = '', password = '' } = req.body || {};
  // Both are always compared, so the time taken doesn't tell whether the username was right.
  const userOk = safeEqual(String(username).trim().toLowerCase(), config.auth.user.toLowerCase());
  const passwordOk = safeEqual(String(password), config.auth.password);
  if (!(userOk && passwordOk)) {
    await recordHit('login', ip);
    return res.status(401).json({ error: 'invalid_credentials', message: 'Wrong username or password.' });
  }
  await clearHits('login', ip);
  res.cookie(SESSION_COOKIE, makeToken({ u: config.auth.user, pw: passwordMark(), iat: Date.now() }, 'session', SESSION_TTL), cookieOptions());
  return res.json({ user: config.auth.user });
}

export function logout(_req, res) {
  res.clearCookie(SESSION_COOKIE, { ...cookieOptions(), maxAge: undefined });
  res.json({ ok: true });
}

/** Ends every sign-in, on every device, this one included. */
export async function logoutEverywhere(_req, res) {
  const now = Date.now();
  await setState('sessions', { valid_from: now });
  validFrom = { value: now, at: Date.now() };
  res.clearCookie(SESSION_COOKIE, { ...cookieOptions(), maxAge: undefined });
  res.json({ ok: true });
}

export async function requireAuth(req, res, next) {
  if (!authConfigured()) {
    return res.status(503).json({ error: 'auth_not_configured', message: 'Set AUTH_PASSWORD (and SESSION_SECRET) on the server.' });
  }
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  req.user = user;
  return next();
}
