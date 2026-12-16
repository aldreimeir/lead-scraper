// Thin fetch wrapper. The app and API share an origin, so the session cookie just works.
export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

// How long a request may take before the dashboard gives up and says so, so a button never spins forever.
export const TIMEOUT_MS = 30 * 1000;
// For requests that can rightly take longer: sending a test email or a lead's email, checking a mail
// login, reading Google (Calendar, Postmaster Tools), DNS checks, importing a file and changes to many leads.
export const SLOW = { timeout: 2 * 60 * 1000 };

const howLong = (ms) => {
  if (ms >= 60000 && ms % 60000 === 0) return `${ms / 60000} minute${ms === 60000 ? '' : 's'}`;
  const s = Math.max(1, Math.round(ms / 1000));
  return `${s} second${s === 1 ? '' : 's'}`;
};

// A request that changes something may still finish on the server after the dashboard stops waiting,
// so it says to check before trying again (a second click could send an email twice).
function tooSlow(method, ms) {
  const said = `The server didn’t answer within ${howLong(ms)}.`;
  return new ApiError(method === 'GET'
    ? `${said} Check your connection and try again.`
    : `${said} It may still finish, so refresh the page to check before you try again.`, 0, { timedOut: true });
}

export async function api(path, { method = 'GET', body, form, timeout = TIMEOUT_MS } = {}) {
  const stop = new AbortController();
  const timer = timeout > 0 && timeout < 2 ** 31 ? setTimeout(() => stop.abort(), timeout) : null;
  try {
    let res;
    try {
      res = await fetch(`/api${path}`, {
        method,
        credentials: 'same-origin',
        headers: body !== undefined && !form ? { 'Content-Type': 'application/json' } : undefined,
        body: form || (body !== undefined ? JSON.stringify(body) : undefined),
        signal: stop.signal,
      });
    } catch {
      if (stop.signal.aborted) throw tooSlow(method, timeout);
      throw new ApiError('Can’t reach the server. Check your connection and try again.', 0);
    }
    if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event('hs:unauthorized'));
    const type = res.headers.get('content-type') || '';
    const json = type.includes('application/json');
    let data;
    try {
      data = json ? await res.json() : await res.text();
    } catch {
      // The time ran out while the answer was arriving, the connection dropped, or the JSON was broken.
      if (stop.signal.aborted) throw tooSlow(method, timeout);
      if (!json) throw new ApiError('Can’t reach the server. Check your connection and try again.', 0);
      data = {};
    }
    if (!res.ok) {
      const message = (data && data.message) || (res.status >= 500 ? 'Something went wrong on the server.' : `Request failed (${res.status})`);
      throw new ApiError(message, res.status, data);
    }
    return data;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// `opts` takes { timeout } (in milliseconds), e.g. SLOW for a request that can take a while.
export const get = (path, opts) => api(path, opts);
export const post = (path, body = {}, opts) => api(path, { ...opts, method: 'POST', body });
export const put = (path, body = {}, opts) => api(path, { ...opts, method: 'PUT', body });
export const patch = (path, body = {}, opts) => api(path, { ...opts, method: 'PATCH', body });
export const del = (path, opts) => api(path, { ...opts, method: 'DELETE' });

export function qs(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) continue;
    p.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}
