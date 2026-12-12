// Can this server open a connection to the mail server at all? Hosts like Railway block outgoing
// email ports (SMTP) below their paid tiers; then an app password can never work, and Outreach →
// Settings says so up front and recommends "Sign in with Google" (the Gmail API, over HTTPS).
// Only opens a TCP connection and closes it: nothing is sent, no password is used.
import net from 'node:net';
import { config } from '../config.js';
import { CONNECT_TEXT } from './connect-errors.js';

const CACHE_MS = 10 * 60 * 1000;
const PROBE_TIMEOUT_MS = 6000;
const cache = new Map(); // `${host}:${ports}` -> { at, promise }

const REASONS = { ECONNREFUSED: 'refused', ENETUNREACH: 'unreachable', EHOSTUNREACH: 'unreachable', ETIMEDOUT: 'timeout', EACCES: 'denied', EPERM: 'denied', ENOTFOUND: 'dns', EAI_AGAIN: 'dns' };

/** Opens a TCP connection to host:port and closes it. Resolves { port, ok, reason }. */
export function probePort(host, port, timeoutMs = PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let done = false;
    const socket = net.connect({ host, port });
    const finish = (ok, reason = null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve({ port, ok, reason });
    };
    const timer = setTimeout(() => finish(false, 'timeout'), timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('error', (err) => finish(false, REASONS[err.code] || 'unreachable'));
  });
}

/**
 * { host, ports: [{ port, ok, reason }], reachable, reason, reasonText, railway, checked_at }.
 * Cached for ten minutes; `fresh` checks again.
 */
export function smtpReachability({ host, ports, fresh = false, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const key = `${host}:${ports.join(',')}`;
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.promise;
  const promise = Promise.all(ports.map((p) => probePort(host, p, timeoutMs))).then((results) => {
    const reachable = results.some((r) => r.ok);
    const reason = reachable ? null : results[0]?.reason || 'unreachable';
    return {
      host,
      ports: results,
      reachable,
      reason,
      reasonText: reason === 'dns' ? `the server couldn’t look up ${host}` : (reason ? CONNECT_TEXT[reason] : null),
      railway: config.platform.railway,
      checked_at: new Date().toISOString(),
    };
  });
  cache.set(key, { at: Date.now(), promise });
  return promise;
}
