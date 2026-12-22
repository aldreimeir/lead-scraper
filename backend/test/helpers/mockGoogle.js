// A small in-process stand-in for Google's OAuth token endpoint, the Gmail API, the Postmaster
// Tools API and the Calendar API, so the connect → send → reply → bounce flow and the booking page
// can be tested without a real mailbox or calendar.
import http from 'node:http';

function parseRaw(raw) {
  return parseEmail(Buffer.from(raw, 'base64url').toString('utf8'));
}

function parseEmail(text) {
  const split = text.indexOf('\r\n\r\n');
  const head = text.slice(0, split).replace(/\r\n[ \t]+/g, ' ');
  const headers = head.split('\r\n').map((line) => {
    const i = line.indexOf(':');
    return { name: line.slice(0, i), value: line.slice(i + 1).trim() };
  });
  return { headers, body: text.slice(split + 4), source: text };
}

export async function startMockGoogle({ clientId = 'test-client.apps.googleusercontent.com', clientSecret = 'test-secret-123456' } = {}) {
  const state = {
    clientId,
    clientSecret,
    historyId: 1000,
    expireHistory: false,
    messages: new Map(), // id -> { id, threadId, labelIds, headers, text, historyId }
    sent: [], // parsed outgoing messages, with `via`: 'json' (messages/send) or 'upload' (the upload address)
    revoked: [],
    tokenCalls: [],
    failNextSend: null, // { status, reason, message }
    dropNextSend: false, // take the next email, then drop the connection before answering (a lost answer)
    sendDelayMs: 0, // wait this long before answering a send
    accounts: { 'at-good': 'hello@humanstudios.co', 'at-refreshed': 'hello@humanstudios.co', 'at-wrong': 'someone.else@gmail.com' },
    nextId: 1,
    // Postmaster Tools: the domains the signed-in account can see, its daily numbers
    // ([{ metric: 'spam', date: 'YYYY-MM-DD', value }]) and its compliance verdicts.
    postmaster: { domains: ['humanstudios.co'], stats: [], compliance: null, disabled: false, queries: [] },
    // Google Calendar: busy times besides the events, the events made through the API (id -> event,
    // with deleted ones kept as status 'cancelled'), every call made, and other calendars it can read.
    calendar: { busy: [], events: new Map(), calls: [], disabled: false, readable: [], nextId: 1, loseNextInsert: false, failNextGet: false },
  };
  const idToken = (email) => `e30.${Buffer.from(JSON.stringify({ email, email_verified: true })).toString('base64url')}.sig`;
  const POSTMASTER = 'https://www.googleapis.com/auth/postmaster.traffic.readonly';
  const CALENDAR = 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy';

  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const readBody = (req) => new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => resolve(data));
  });

  function addMessage({ threadId, labelIds, headers, text }) {
    const id = `msg${state.nextId++}`;
    state.historyId += 1;
    const m = { id, threadId: threadId || `thr${id}`, labelIds, headers, text, historyId: state.historyId, internalDate: Date.now() };
    state.messages.set(id, m);
    return m;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const body = await readBody(req);

    if (url.pathname === '/token' && req.method === 'POST') {
      const p = new URLSearchParams(body);
      state.tokenCalls.push(Object.fromEntries(p));
      if (p.get('client_id') !== state.clientId || p.get('client_secret') !== state.clientSecret) return json(res, 401, { error: 'invalid_client' });
      if (p.get('grant_type') === 'authorization_code') {
        const code = p.get('code');
        if (code === 'wrong-account') return json(res, 200, { access_token: 'at-wrong', refresh_token: 'rt-wrong', expires_in: 3599, scope: 'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly' });
        if (code === 'no-send-scope') return json(res, 200, { access_token: 'at-good', refresh_token: 'rt-good', expires_in: 3599, scope: 'https://www.googleapis.com/auth/gmail.readonly' });
        if (code === 'pm-code') return json(res, 200, { access_token: 'at-pm', refresh_token: 'rt-pm', expires_in: 3599, scope: `openid ${POSTMASTER} https://www.googleapis.com/auth/userinfo.email`, id_token: idToken('hello@humanstudios.co') });
        if (code === 'pm-no-scope') return json(res, 200, { access_token: 'at-pm', refresh_token: 'rt-pm', expires_in: 3599, scope: 'openid https://www.googleapis.com/auth/userinfo.email', id_token: idToken('hello@humanstudios.co') });
        if (code === 'cal-code') return json(res, 200, { access_token: 'at-cal', refresh_token: 'rt-cal', expires_in: 3599, scope: `openid ${CALENDAR} https://www.googleapis.com/auth/userinfo.email`, id_token: idToken('studio@humanstudios.co') });
        if (code === 'cal-no-scope') return json(res, 200, { access_token: 'at-cal', refresh_token: 'rt-cal', expires_in: 3599, scope: 'openid https://www.googleapis.com/auth/calendar.freebusy', id_token: idToken('studio@humanstudios.co') });
        if (code !== 'good-code') return json(res, 400, { error: 'invalid_grant', error_description: 'Bad Request' });
        return json(res, 200, { access_token: 'at-good', refresh_token: 'rt-good', expires_in: 3599, scope: 'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly' });
      }
      if (p.get('grant_type') === 'refresh_token') {
        if (p.get('refresh_token') === 'rt-revoked') return json(res, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
        return json(res, 200, { access_token: 'at-refreshed', expires_in: 3599 });
      }
      return json(res, 400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname === '/revoke') {
      state.revoked.push(url.searchParams.get('token'));
      return json(res, 200, {});
    }

    const pm = url.pathname.match(/^\/v2\/domains\/([^/:]+)(\/domainStats:query|\/complianceStatus)$/);
    if (pm) {
      const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
      if (!['at-pm', 'at-refreshed'].includes(token)) return json(res, 401, { error: { code: 401, status: 'UNAUTHENTICATED', message: 'Invalid Credentials' } });
      if (state.postmaster.disabled) {
        return json(res, 403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Gmail Postmaster Tools API has not been used in project 1 before or it is disabled.', details: [{ reason: 'SERVICE_DISABLED' }] } });
      }
      const domain = decodeURIComponent(pm[1]);
      if (!state.postmaster.domains.includes(domain)) return json(res, 403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'The caller does not have permission' } });
      if (pm[2] === '/complianceStatus') return json(res, 200, state.postmaster.compliance || {});
      const q = JSON.parse(body || '{}');
      state.postmaster.queries.push(q);
      const names = (q.metricDefinitions || []).map((d) => d.name);
      const part = (s) => { const [year, month, day] = s.split('-').map(Number); return { year, month, day }; };
      const domainStats = state.postmaster.stats.filter((s) => names.includes(s.metric))
        .map((s) => ({ name: `domains/${domain}/domainStats/x`, metric: s.metric, date: part(s.date), value: { doubleValue: s.value } }));
      return json(res, 200, { domainStats });
    }

    const cal = url.pathname.match(/^\/calendar\/v3\/(.*)$/);
    if (cal) {
      const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
      const c = state.calendar;
      const call = { method: req.method, path: cal[1], query: Object.fromEntries(url.searchParams), body: body ? JSON.parse(body) : null };
      c.calls.push(call);
      if (!['at-cal', 'at-refreshed'].includes(token)) return json(res, 401, { error: { code: 401, status: 'UNAUTHENTICATED', message: 'Invalid Credentials' } });
      if (c.disabled) {
        return json(res, 403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Google Calendar API has not been used in project 1 before or it is disabled.', errors: [{ reason: 'accessNotConfigured' }] } });
      }
      if (cal[1] === 'freeBusy' && req.method === 'POST') {
        const q = call.body;
        const lo = new Date(q.timeMin).getTime();
        const hi = new Date(q.timeMax).getTime();
        // Like Google: at most 90 days in one question.
        if (hi - lo > 90 * 86400000) {
          return json(res, 400, { error: { code: 400, message: 'The requested time range is too long.', errors: [{ domain: 'calendar', reason: 'timeRangeTooLong' }] } });
        }
        const inRange = (x) => new Date(x.end).getTime() > lo && new Date(x.start).getTime() < hi;
        const events = [...c.events.values()].filter((e) => e.status !== 'cancelled')
          .map((e) => ({ start: e.start.dateTime, end: e.end.dateTime }));
        const calendars = {};
        for (const { id } of q.items) {
          if (id === 'primary') calendars[id] = { busy: [...c.busy, ...events].filter(inRange) };
          else if (c.readable.includes(id)) calendars[id] = { busy: [] };
          else calendars[id] = { errors: [{ domain: 'global', reason: 'notFound' }], busy: [] };
        }
        return json(res, 200, { kind: 'calendar#freeBusy', timeMin: q.timeMin, timeMax: q.timeMax, calendars });
      }
      const ev = cal[1].match(/^calendars\/([^/]+)\/events(?:\/([^/]+))?$/);
      if (ev) {
        const id = ev[2] ? decodeURIComponent(ev[2]) : null;
        if (!id && req.method === 'POST') {
          // Like Google: an id the app chooses is 5-1024 of 0-9 and a-v, and can't be used twice (not even
          // after the event was deleted).
          const n = c.nextId++;
          const eid = call.body.id ?? `evt${n}`;
          if (!/^[0-9a-v]{5,1024}$/.test(eid)) {
            return json(res, 400, { error: { code: 400, message: 'Invalid resource id value.', errors: [{ domain: 'global', reason: 'invalid' }] } });
          }
          if (c.events.has(eid)) {
            return json(res, 409, { error: { code: 409, message: 'The requested identifier already exists.', errors: [{ domain: 'global', reason: 'duplicate' }] } });
          }
          const meet = call.body.conferenceData?.createRequest && url.searchParams.get('conferenceDataVersion') === '1';
          const event = {
            ...call.body,
            id: eid,
            status: 'confirmed',
            created: new Date().toISOString(),
            htmlLink: `https://calendar.example.test/event?eid=${eid}`,
            attendees: (call.body.attendees || []).map((a) => ({ ...a, responseStatus: 'needsAction' })),
            ...(meet ? { hangoutLink: `https://meet.example.test/evt${n}`, conferenceData: { entryPoints: [{ entryPointType: 'video', uri: `https://meet.example.test/evt${n}` }] } } : {}),
          };
          c.events.set(eid, event);
          // The event is added (and the invitation sent), but the answer is lost on the way back.
          if (c.loseNextInsert) {
            c.loseNextInsert = false;
            return res.destroy();
          }
          return json(res, 200, event);
        }
        const event = id ? c.events.get(id) : null;
        if (req.method === 'GET' && c.failNextGet) {
          c.failNextGet = false;
          return json(res, 503, { error: { code: 503, message: 'The service is currently unavailable.', errors: [{ reason: 'backendError' }] } });
        }
        if (!event) return json(res, 404, { error: { code: 404, message: 'Not Found', errors: [{ reason: 'notFound' }] } });
        if (req.method === 'GET') return json(res, 200, event);
        if (event.status === 'cancelled') return json(res, 410, { error: { code: 410, message: 'Resource has been deleted', errors: [{ reason: 'deleted' }] } });
        if (req.method === 'PATCH') {
          Object.assign(event, call.body);
          return json(res, 200, event);
        }
        if (req.method === 'DELETE') {
          event.status = 'cancelled';
          res.writeHead(204);
          return res.end();
        }
      }
      return json(res, 404, { error: { code: 404, message: `Unknown calendar path ${cal[1]}` } });
    }

    // The Gmail API, and its upload address (/upload/gmail/v1/...) for sending an email as the email itself.
    const m = url.pathname.match(/^\/(upload\/)?gmail\/v1\/users\/me\/(.*)$/);
    if (!m) return json(res, 404, { error: { message: 'not found' } });
    const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
    const email = state.accounts[token];
    if (!email) return json(res, 401, { error: { code: 401, message: 'Invalid Credentials', status: 'UNAUTHENTICATED' } });
    const upload = Boolean(m[1]);
    const path = m[2];
    if (upload && path !== 'messages/send') return json(res, 404, { error: { code: 404, message: `Unknown upload path ${path}` } });

    if (path === 'profile') return json(res, 200, { emailAddress: email, historyId: String(state.historyId), messagesTotal: state.messages.size });
    if (path === 'settings/sendAs') return json(res, 200, { sendAs: [{ sendAsEmail: email, displayName: 'Human Studios', isPrimary: true, isDefault: true }] });

    if (path === 'messages/send' && req.method === 'POST') {
      if (state.failNextSend) {
        const f = state.failNextSend;
        state.failNextSend = null;
        return json(res, f.status, { error: { code: f.status, message: f.message, errors: [{ reason: f.reason }] } });
      }
      let parsed;
      let threadId;
      if (upload) {
        // Like Google: uploadType=multipart takes multipart/related, the metadata (JSON) first, then the email.
        const type = String(req.headers['content-type'] || '');
        const boundary = /^multipart\/related;\s*boundary=([^;\s]+)$/.exec(type)?.[1];
        if (url.searchParams.get('uploadType') !== 'multipart' || !boundary) {
          return json(res, 400, { error: { code: 400, message: 'Bad upload', errors: [{ reason: 'badRequest' }] } });
        }
        const parts = body.split(`--${boundary}`).slice(1, -1).map((p) => {
          const i = p.indexOf('\r\n\r\n');
          return { head: p.slice(0, i).trim(), body: p.slice(i + 4).replace(/\r\n$/, '') };
        });
        if (parts.length !== 2 || !/^Content-Type: application\/json/i.test(parts[0].head) || !/^Content-Type: message\/rfc822$/i.test(parts[1].head)) {
          return json(res, 400, { error: { code: 400, message: 'Bad upload parts', errors: [{ reason: 'badRequest' }] } });
        }
        ({ threadId } = JSON.parse(parts[0].body || '{}'));
        parsed = parseEmail(parts[1].body);
      } else {
        // Like Google: a JSON request has a size limit; bigger emails go to the upload address.
        if (Buffer.byteLength(body) > 5 * 1024 * 1024) {
          return json(res, 413, { error: { code: 413, message: 'Request payload size exceeds the limit: 5242880 bytes.', errors: [{ reason: 'uploadTooLarge' }] } });
        }
        let raw;
        ({ raw, threadId } = JSON.parse(body || '{}'));
        parsed = parseRaw(raw);
      }
      // Gmail replaces the Message-ID on API sends; the app must read the real one back.
      const headers = parsed.headers.filter((h) => h.name.toLowerCase() !== 'message-id');
      const gmailMessageId = `<CAGmail${state.nextId}x@mail.gmail.com>`;
      headers.push({ name: 'Message-ID', value: gmailMessageId });
      const msg = addMessage({ threadId, labelIds: ['SENT'], headers, text: parsed.body });
      state.sent.push({ ...parsed, id: msg.id, threadId: msg.threadId, gmailMessageId, via: upload ? 'upload' : 'json', askedThread: threadId || null });
      if (state.dropNextSend) {
        // Gmail has the email, but the answer never reaches the app.
        state.dropNextSend = false;
        req.socket.destroy();
        return undefined;
      }
      if (state.sendDelayMs) await new Promise((resolve) => setTimeout(resolve, state.sendDelayMs));
      return json(res, 200, { id: msg.id, threadId: msg.threadId, labelIds: ['SENT'] });
    }

    const mm = path.match(/^messages\/([^/?]+)$/);
    if (mm && req.method === 'GET') {
      const msg = state.messages.get(mm[1]);
      if (!msg) return json(res, 404, { error: { code: 404, message: 'Requested entity was not found.' } });
      const format = url.searchParams.get('format') || 'full';
      const payload = { mimeType: 'text/plain', headers: msg.headers };
      if (format === 'full') payload.body = { size: msg.text.length, data: Buffer.from(msg.text).toString('base64url') };
      return json(res, 200, { id: msg.id, threadId: msg.threadId, labelIds: msg.labelIds, snippet: msg.text.slice(0, 100), historyId: String(msg.historyId), payload });
    }

    if (path === 'history') {
      const start = Number(url.searchParams.get('startHistoryId'));
      if (state.expireHistory) return json(res, 404, { error: { code: 404, message: 'Requested entity was not found.' } });
      const added = [...state.messages.values()].filter((x) => x.historyId > start);
      return json(res, 200, {
        history: added.map((x) => ({ id: String(x.historyId), messagesAdded: [{ message: { id: x.id, threadId: x.threadId, labelIds: x.labelIds } }] })),
        historyId: String(state.historyId),
      });
    }
    if (path === 'messages') {
      // Search, as far as the app uses it: "in:sent to:someone@x.com after:<unix seconds>".
      const q = url.searchParams.get('q') || '';
      state.searches = [...(state.searches || []), q];
      const label = /\bin:sent\b/i.test(q) ? 'SENT' : 'INBOX';
      const to = q.match(/\bto:(\S+)/i)?.[1]?.toLowerCase();
      const after = Number(q.match(/\bafter:(\d+)/i)?.[1] || 0) * 1000;
      const hits = [...state.messages.values()]
        .filter((x) => x.labelIds.includes(label) && x.internalDate >= after)
        .filter((x) => !to || String(x.headers.find((h) => h.name.toLowerCase() === 'to')?.value || '').toLowerCase().includes(to));
      if (label === 'SENT') hits.reverse(); // newest first, as Gmail lists them
      return json(res, 200, { messages: hits.map((x) => ({ id: x.id, threadId: x.threadId })), resultSizeEstimate: hits.length });
    }
    return json(res, 404, { error: { code: 404, message: `Unknown path ${path}` } });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  return {
    base,
    state,
    /** Simulates an incoming email landing in the inbox. */
    receive({ from, to = 'hello@humanstudios.co', subject, text, threadId, headers = [] }) {
      return addMessage({
        threadId,
        labelIds: ['INBOX', 'UNREAD'],
        headers: [
          { name: 'From', value: from },
          { name: 'To', value: to },
          { name: 'Subject', value: subject },
          { name: 'Date', value: new Date().toUTCString() },
          { name: 'Message-ID', value: `<in${state.nextId}@example.com>` },
          ...headers,
        ],
        text,
      });
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
