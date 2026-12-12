// A small in-process stand-in for Google's OAuth token endpoint, the Gmail API and the Postmaster
// Tools API, so the connect → send → reply → bounce flow can be tested without a real mailbox.
import http from 'node:http';

function parseRaw(raw) {
  const text = Buffer.from(raw, 'base64url').toString('utf8');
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
    sent: [], // parsed outgoing messages
    revoked: [],
    tokenCalls: [],
    failNextSend: null, // { status, reason, message }
    accounts: { 'at-good': 'hello@humanstudios.co', 'at-refreshed': 'hello@humanstudios.co', 'at-wrong': 'someone.else@gmail.com' },
    nextId: 1,
    // Postmaster Tools: the domains the signed-in account can see, its daily numbers
    // ([{ metric: 'spam', date: 'YYYY-MM-DD', value }]) and its compliance verdicts.
    postmaster: { domains: ['humanstudios.co'], stats: [], compliance: null, disabled: false, queries: [] },
  };
  const idToken = (email) => `e30.${Buffer.from(JSON.stringify({ email, email_verified: true })).toString('base64url')}.sig`;
  const POSTMASTER = 'https://www.googleapis.com/auth/postmaster.traffic.readonly';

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
    const m = { id, threadId: threadId || `thr${id}`, labelIds, headers, text, historyId: state.historyId };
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

    const m = url.pathname.match(/^\/gmail\/v1\/users\/me\/(.*)$/);
    if (!m) return json(res, 404, { error: { message: 'not found' } });
    const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
    const email = state.accounts[token];
    if (!email) return json(res, 401, { error: { code: 401, message: 'Invalid Credentials', status: 'UNAUTHENTICATED' } });
    const path = m[1];

    if (path === 'profile') return json(res, 200, { emailAddress: email, historyId: String(state.historyId), messagesTotal: state.messages.size });
    if (path === 'settings/sendAs') return json(res, 200, { sendAs: [{ sendAsEmail: email, displayName: 'Human Studios', isPrimary: true, isDefault: true }] });

    if (path === 'messages/send' && req.method === 'POST') {
      if (state.failNextSend) {
        const f = state.failNextSend;
        state.failNextSend = null;
        return json(res, f.status, { error: { code: f.status, message: f.message, errors: [{ reason: f.reason }] } });
      }
      const { raw, threadId } = JSON.parse(body || '{}');
      const parsed = parseRaw(raw);
      // Gmail replaces the Message-ID on API sends; the app must read the real one back.
      const headers = parsed.headers.filter((h) => h.name.toLowerCase() !== 'message-id');
      const gmailMessageId = `<CAGmail${state.nextId}x@mail.gmail.com>`;
      headers.push({ name: 'Message-ID', value: gmailMessageId });
      const msg = addMessage({ threadId, labelIds: ['SENT'], headers, text: parsed.body });
      state.sent.push({ ...parsed, id: msg.id, threadId: msg.threadId, gmailMessageId });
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
      const inbox = [...state.messages.values()].filter((x) => x.labelIds.includes('INBOX'));
      return json(res, 200, { messages: inbox.map((x) => ({ id: x.id, threadId: x.threadId })), resultSizeEstimate: inbox.length });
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
