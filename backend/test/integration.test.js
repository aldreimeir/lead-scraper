// End-to-end: login → connect Gmail (OAuth) → campaign → send → follow-up in thread →
// reply / bounce / unsubscribe handling. Uses a real Postgres and a mock Google server.
// Runs only when TEST_DATABASE_URL points at a throwaway database (its name must contain "test").
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMockGoogle } from './helpers/mockGoogle.js';
import { startMockS3 } from './helpers/mockS3.js';

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB || !/test/i.test(DB) ? 'set TEST_DATABASE_URL to a throwaway Postgres database (name containing "test")' : false;

let mock;
let s3;
let server;
let base;
let mods;
const jar = new Map();

function cookieHeader() {
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}
function storeCookies(res) {
  for (const c of res.headers.getSetCookie?.() || []) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    const name = pair.slice(0, i);
    const value = pair.slice(i + 1);
    if (!value || /Expires=Thu, 01 Jan 1970/i.test(c)) jar.delete(name); else jar.set(name, value);
  }
}
async function api(method, path, body, { raw = false, headers = {} } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    redirect: 'manual',
    headers: { Cookie: cookieHeader(), ...(body && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? (raw ? body : JSON.stringify(body)) : undefined,
  });
  storeCookies(res);
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data, headers: res.headers };
}
const header = (msg, name) => msg.headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;

before(async () => {
  if (skip) return;
  mock = await startMockGoogle();
  s3 = await startMockS3();
  Object.assign(process.env, {
    OVERTURE_BASE: s3.base,
    DATABASE_URL: DB,
    AUTH_USER: 'studio',
    AUTH_PASSWORD: 'correct horse battery',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    ENCRYPTION_KEY: 'test-encryption-key-0123456789abcdef',
    PUBLIC_BASE_URL: 'https://outreach.example.test',
    SENDER_EMAIL: 'hello@humanstudios.co',
    DISABLE_WORKERS: 'true',
    GMAIL_API_BASE: mock.base,
    GOOGLE_TOKEN_URL: `${mock.base}/token`,
    GOOGLE_REVOKE_URL: `${mock.base}/revoke`,
    POSTMASTER_API_BASE: mock.base,
    CALENDAR_API_BASE: mock.base,
    GOOGLE_CLIENT_ID: '',
    GOOGLE_CLIENT_SECRET: '',
  });
  const db = await import('../src/db.js');
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const { migrate } = await import('../src/migrate.js');
  await migrate();
  const { createApp } = await import('../src/index.js');
  mods = {
    db,
    sender: await import('../src/email/sender.js'),
    inbox: await import('../src/email/inbox.js'),
    settings: await import('../src/settings.js'),
    guards: await import('../src/email/guards.js'),
    bookings: await import('../src/booking/bookings.js'),
  };
  // The sender checks humanstudios.co's real DNS (SPF, DKIM, Spamhaus) before sending. Start from a
  // recent passing check so the tests don't depend on the live records; the guard test sets others.
  await passingDnsChecks();
  // The nightly search is on by default, and starts whenever the job runner starts between 1:30am and 7am
  // Sydney time. It's off for these tests, so they don't depend on the time they run; its own test turns it on.
  await mods.settings.updateSettings({ nightly: { enabled: false } });
  // Alert emails to the owner (src/alerts.js) go out through the same stand-in mailbox. They're off here, so
  // the tests that count emails count the ones to leads; the alerts test turns them on.
  await mods.settings.updateSettings({ alerts: { enabled: false } });
  const app = createApp();
  server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (skip) return;
  server?.close();
  await mock?.close();
  await s3?.close();
  await mods?.db.pool.end();
});

async function passingDnsChecks() {
  const checkedAt = new Date().toISOString();
  await mods.settings.setState('sender:domain_auth', { domain: 'humanstudios.co', checkedAt, hold: null, spf: 'pass', dkim: 'pass' });
  await mods.settings.setState('sender:blocklist', { domain: 'humanstudios.co', checkedAt, status: 'clear', detail: 'not listed', via: 'public' });
}

async function tick() {
  // Each tick sends at most one email, then spaces out the next. Clear spacing for the test.
  await mods.settings.setState('sender:next_send_after', null);
  return mods.sender.senderTick();
}

test('auth protects the API', { skip }, async () => {
  assert.equal((await api('GET', '/api/leads')).status, 401);
  assert.equal((await api('POST', '/api/auth/login', { username: 'studio', password: 'nope' })).status, 401);
  const ok = await api('POST', '/api/auth/login', { username: 'Studio', password: 'correct horse battery' });
  assert.equal(ok.status, 200);
  assert.ok(jar.get('hs_session'));
  assert.equal((await api('GET', '/api/auth/me')).data.user, 'studio');
  assert.equal((await api('GET', '/api/leads/abc')).status, 404);
});

test('a sign-in can be ended everywhere, and ends when the password changes', { skip }, async () => {
  const { config } = await import('../src/config.js');
  const as = (cookie) => ({ headers: { Cookie: `hs_session=${cookie}` } });
  const signIn = async (password = 'correct horse battery') => {
    const r = await api('POST', '/api/auth/login', { username: 'studio', password });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return jar.get('hs_session');
  };
  // Two devices, say a laptop and a phone.
  const laptop = await signIn();
  await new Promise((r) => { setTimeout(r, 5); });
  const phone = await signIn();
  assert.notEqual(laptop, phone);
  assert.equal((await api('GET', '/api/leads', null, as(laptop))).status, 200);
  assert.equal((await api('GET', '/api/leads', null, as(phone))).status, 200);

  // "Sign out everywhere" from the phone ends both, the phone's own included.
  assert.equal((await api('POST', '/api/auth/logout-everywhere', {}, as(phone))).status, 200);
  assert.equal((await api('GET', '/api/leads', null, as(laptop))).status, 401);
  assert.equal((await api('GET', '/api/leads', null, as(phone))).status, 401);
  assert.equal((await api('GET', '/api/auth/me', null, as(laptop))).data.user, null);
  assert.equal((await api('POST', '/api/auth/logout-everywhere', {}, as(laptop))).status, 401, 'an ended sign-in can’t end others');
  await new Promise((r) => { setTimeout(r, 5); });
  const again = await signIn();
  assert.equal((await api('GET', '/api/leads', null, as(again))).status, 200, 'signing in again works straight away');

  // A new AUTH_PASSWORD ends every sign-in made with the old one.
  const oldPassword = config.auth.password;
  config.auth.password = 'a new password for the studio';
  try {
    assert.equal((await api('GET', '/api/leads', null, as(again))).status, 401);
    assert.equal((await api('POST', '/api/auth/login', { username: 'studio', password: oldPassword })).status, 401);
    const fresh = await signIn('a new password for the studio');
    assert.equal((await api('GET', '/api/leads', null, as(fresh))).status, 200);
  } finally {
    config.auth.password = oldPassword;
  }
  // A sign-in from before this version (no password mark) doesn't count either.
  const { makeToken } = await import('../src/crypto.js');
  assert.equal((await api('GET', '/api/leads', null, as(makeToken({ u: 'studio' }, 'session', 3600)))).status, 401);
  await signIn(); // the rest of the tests carry on signed in
  assert.equal((await api('GET', '/api/leads')).status, 200);
});

test('sign-in and booking limits hold across servers (a restart or a deploy starts no new count)', { skip }, async () => {
  // A second server on the same database, as during a deploy or after a restart.
  const { spawn } = await import('node:child_process');
  const app = new URL('../src/index.js', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `const { createApp } = await import(${JSON.stringify(app)}); const s = createApp().listen(0, '127.0.0.1', () => console.log('PORT ' + s.address().port));`],
  { env: process.env, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const port = await new Promise((resolve, reject) => {
      child.stdout.on('data', (d) => { const m = /PORT (\d+)/.exec(String(d)); if (m) resolve(Number(m[1])); });
      child.on('exit', (code) => reject(new Error(`second server stopped (${code})`)));
    });
    const other = `http://127.0.0.1:${port}`;
    const viaOther = (method, path, body, headers = {}) => fetch(`${other}${path}`, {
      method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined,
    });
    const ip = (n) => ({ 'X-Forwarded-For': `198.51.100.${n}` });

    // Eight wrong passwords on this server: the next try is refused on the other one too.
    for (let i = 0; i < 8; i += 1) {
      assert.equal((await api('POST', '/api/auth/login', { username: 'studio', password: `guess-${i}` }, { headers: ip(7) })).status, 401);
    }
    assert.equal((await viaOther('POST', '/api/auth/login', { username: 'studio', password: 'guess-8' }, ip(7))).status, 429);
    assert.equal((await viaOther('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' }, ip(7))).status, 429,
      'even the right password waits until the ten minutes are up');
    assert.equal((await viaOther('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' }, ip(8))).status, 200,
      'other visitors are not held up');
    const kept = await mods.db.query('SELECT key FROM rate_hits');
    assert.ok(kept.rows.length >= 8 && kept.rows.every((r) => !r.key.includes('198.51.100')), 'visitors are kept as a hash, not their address');

    // Six tries at booking from one visitor on this server: the seventh is refused on the other one.
    const site = { Origin: 'https://www.humanstudios.co' };
    for (let i = 0; i < 6; i += 1) {
      const r = await api('POST', '/api/public/booking', { start: 'not-a-time' }, { headers: { ...site, ...ip(9) } });
      assert.notEqual(r.status, 429, `try ${i + 1}`);
    }
    assert.equal((await viaOther('POST', '/api/public/booking', { start: 'not-a-time' }, { ...site, ...ip(9) })).status, 429);
  } finally {
    child.kill('SIGTERM');
  }
});

test('unsubscribe links keep working when SESSION_SECRET changes', { skip }, async () => {
  const { config } = await import('../src/config.js');
  const { makeToken } = await import('../src/crypto.js');
  const unsub = await import('../src/email/unsubscribe.js');
  await unsub.loadLinkKey();
  const key = await mods.db.one(`SELECT value FROM settings WHERE key = 'state:unsubscribe_key'`);
  assert.ok(key.value.key.length >= 40, 'a key of its own, made once');
  assert.equal(await unsub.loadLinkKey(), key.value.key, 'the same key every time');
  const fresh = unsub.unsubscribeUrl('https://outreach.example.test', 'secret-test@brand.example', null).split('/u/')[1];
  // A link from an email sent before this version, signed with SESSION_SECRET.
  const older = makeToken({ e: 'older-test@brand.example', cl: null }, 'unsub', 3600);
  for (const [token, email] of [[fresh, 'secret-test@brand.example'], [older, 'older-test@brand.example']]) {
    const page = await api('GET', `/u/${token}`);
    assert.equal(page.status, 200);
    assert.match(page.data, /Stop emails from/, `${email}: ${page.data.slice(0, 200)}`);
  }
  const oldSecret = config.sessionSecret;
  config.sessionSecret = 'a-brand-new-session-secret-0123456789abcdef';
  try {
    const page = await api('GET', `/u/${fresh}`);
    assert.match(page.data, /Stop emails from/, 'a link signed with its own key still works');
    const done = await api('POST', `/u/${fresh}`, 'List-Unsubscribe=One-Click', { raw: true, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(done.status, 200);
    const { rows } = await mods.db.query(`SELECT reason, source FROM suppressions WHERE email = 'secret-test@brand.example'`);
    assert.deepEqual(rows, [{ reason: 'unsubscribed', source: 'one_click' }], 'the address is suppressed');
  } finally {
    config.sessionSecret = oldSecret;
  }
});

test("the health check says whether the database answers, but not why it doesn't", { skip }, async (t) => {
  assert.deepEqual((await api('GET', '/healthz')).data, { ok: true });
  const query = t.mock.method(mods.db.pool, 'query');
  query.mock.mockImplementationOnce(async () => {
    throw new Error('password authentication failed for user "railway_admin" at postgres.railway.internal:5432');
  });
  const logged = t.mock.method(console, 'error', () => {});
  const down = await api('GET', '/healthz');
  assert.equal(down.status, 503);
  assert.deepEqual(down.data, { ok: false, error: 'database_unavailable' });
  assert.doesNotMatch(JSON.stringify(down.data), /railway|password|5432/);
  assert.ok(logged.mock.calls.some((c) => /railway_admin/.test(c.arguments.join(' '))), 'the reason goes to the server log');
});

test('bad input gets a clear answer, never a server error', { skip }, async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
  const made = { leads: [], campaigns: [], jobs: [] };
  try {
    // Page numbers and sizes that aren't whole numbers in range are read as the nearest sensible one.
    for (const q of ['page=1e400', 'page=1e308', 'page=-3', 'page=abc', 'page=99999999999999999999', 'page_size=12.5', 'page_size=1e400']) {
      const r = await api('GET', `/api/leads?${q}`);
      assert.equal(r.status, 200, `${q}: ${JSON.stringify(r.data)}`);
    }
    for (const path of ['/api/outreach/history?page=99999999999999999999', '/api/outreach/history?campaign=99999999999',
      '/api/outreach/history?campaign=1e400', '/api/admin/people?page=99999999999999999999', '/api/cadences/tasks?cadence=99999999999']) {
      const r = await api('GET', path);
      assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.data)}`);
    }
    // Filters that can't match anything say what's wrong.
    let r = await api('GET', '/api/leads?job=abc');
    assert.deepEqual([r.status, r.data.message], [400, 'That search number isn’t valid.']);
    assert.equal((await api('GET', '/api/leads?job=99999999999')).status, 400);
    assert.equal((await api('GET', '/api/leads/export.csv?job=abc')).status, 400);
    r = await api('GET', '/api/leads?min_score=abc');
    assert.deepEqual([r.status, r.data.message], [400, 'The minimum score must be a number from 0 to 100.']);
    assert.equal((await api('GET', '/api/leads?min_score=40.5')).status, 200);

    // An id no row can have is simply not found.
    for (const path of ['/api/leads/99999999999999999999', '/api/leads/2147483648', '/api/campaigns/99999999999', '/api/cadences/99999999999']) {
      assert.equal((await api('GET', path)).status, 404, path);
    }

    // Lists of ids that aren't a list of ids.
    r = await api('POST', '/api/leads/bulk-delete', { ids: 'abc' });
    assert.deepEqual([r.status, r.data.message], [400, 'No leads selected.']);
    assert.equal((await api('POST', '/api/leads/bulk-delete', { ids: [99999999999] })).status, 400);
    assert.equal((await api('POST', '/api/leads/bulk-tag', { ids: { a: 1 }, add: ['vip'] })).status, 400);

    // Numbers stored on a campaign or a search.
    r = await api('POST', '/api/campaigns', { template: 'brands', name: 'Bad input', daily_limit: '1e400' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    made.campaigns.push(r.data.campaign.id);
    assert.equal(r.data.campaign.daily_limit, null);
    r = await api('POST', `/api/campaigns/${r.data.campaign.id}/preview`, { step_order: 1, lead_id: 'abc' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    // Anything else the database can't take is the request's fault, and said so.
    r = await api('PUT', `/api/campaigns/${made.campaigns[0]}`, { stop_on_reply: 'abc' });
    assert.deepEqual([r.status, r.data.message], [400, 'One of the values sent isn’t valid. Check it and try again.']);
    r = await api('POST', '/api/scrape-jobs', { verticals: ['art'], sources: ['starter'], target_count: '1e400', min_score: 'abc' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    made.jobs.push(r.data.job.id);
    assert.deepEqual([r.data.job.target_count, r.data.job.min_score], [500, 40]);
    await api('POST', `/api/scrape-jobs/${r.data.job.id}/cancel`);

    // Imports: a file that's too big, or not sent as the one CSV file.
    const form = (name, size) => {
      const f = new FormData();
      f.append(name, new Blob(['company,email\n', 'x'.repeat(size)], { type: 'text/csv' }), 'leads.csv');
      return f;
    };
    r = await api('POST', '/api/leads/import', form('file', 6 * 1024 * 1024), { raw: true });
    assert.deepEqual([r.status, r.data.message], [413, 'The file is over 5 MB. Split it into smaller files and import each one.']);
    r = await api('POST', '/api/leads/import', form('upload', 10), { raw: true });
    assert.deepEqual([r.status, r.data.message], [400, 'Upload one CSV file at a time.']);

    assert.deepEqual(errors.mock.calls.map((c) => String(c.arguments[0])).filter((m) => m.startsWith('[api]')), [], 'no server errors');
  } finally {
    await mods.db.query('DELETE FROM campaigns WHERE id = ANY($1)', [made.campaigns]);
    await mods.db.query('DELETE FROM scrape_jobs WHERE id = ANY($1)', [made.jobs]);
  }
});

test('the database has time limits, and a slow or missing database is a clear "try again"', { skip }, async (t) => {
  const show = async (name) => (await mods.db.query(`SHOW ${name}`)).rows[0][name];
  assert.equal(await show('statement_timeout'), '2min');
  assert.equal(await show('idle_in_transaction_session_timeout'), '5min');
  t.mock.method(console, 'error', () => {});
  const query = t.mock.method(mods.db.pool, 'query');
  query.mock.mockImplementationOnce(async () => { throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }); });
  let r = await api('GET', '/api/leads');
  assert.deepEqual([r.status, r.data.message], [503, 'The database took too long to answer. Try again in a moment.']);
  query.mock.mockImplementationOnce(async () => { throw new Error('timeout exceeded when trying to connect'); });
  r = await api('GET', '/api/leads');
  assert.deepEqual([r.status, r.data.message], [503, 'The database isn’t answering right now. Try again in a minute.']);
});

test('Settings warns when the database connection crosses the internet unchecked', { skip }, async () => {
  let r = await api('GET', '/api/settings');
  assert.deepEqual(r.data.meta.database, { kind: 'local', warning: null });
  const { config } = await import('../src/config.js');
  const before = config.databaseUrl;
  try {
    config.databaseUrl = 'postgres://u:p@roundhouse.proxy.rlwy.net:41234/railway';
    r = await api('GET', '/api/settings');
    assert.equal(r.data.meta.database.kind, 'unverified');
    assert.match(r.data.meta.database.warning, /without checking the database’s certificate/);
    assert.doesNotMatch(JSON.stringify(r.data.meta), /u:p@|41234/, 'the address itself isn’t shown');
    config.databaseUrl = 'postgres://u:p@postgres.railway.internal:5432/railway';
    assert.deepEqual((await api('GET', '/api/settings')).data.meta.database, { kind: 'private', warning: null });
  } finally {
    config.databaseUrl = before;
  }
});

test('the leads export is sent in pieces, best leads first, and never held in memory whole', { skip }, async () => {
  const { rows } = await mods.db.query(
    `INSERT INTO leads (company, domain, email, quality_score, notes, created_at)
     SELECT 'Chunktest ' || g, 'chunktest' || g || '.com.au', 'hello@chunktest' || g || '.com.au', g % 97,
       CASE WHEN g = 1234 THEN '=1+2' END,
       CASE WHEN g = 1234 THEN timestamptz '2026-07-01 09:05:00+10' ELSE now() END
     FROM generate_series(1, 2500) g RETURNING id`,
  );
  try {
    const res = await fetch(`${base}/api/leads/export.csv?search=chunktest`, { headers: { Cookie: cookieHeader() } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-length'), null, 'streamed, not built whole first');
    assert.equal(res.headers.get('transfer-encoding'), 'chunked');
    const lines = (await res.text()).trim().split('\n');
    assert.match(lines[0], /^company,email,email_role,/);
    assert.equal(lines.length, 2501, 'every lead, across several pieces');
    const scoreAt = lines[0].split(',').indexOf('quality_score');
    const scores = lines.slice(1).map((l) => Number(l.split(',')[scoreAt]));
    assert.ok(scores.every((v, i) => i === 0 || v <= scores[i - 1]), 'best leads first');
    assert.ok(lines.some((l) => l.includes(",'=1+2,")), 'still safe to open in a spreadsheet');
    // When each lead was added reads as a date and time in Sydney, not milliseconds since 1970.
    const header = lines[0].split(',');
    const addedAt = header.indexOf('created_at');
    assert.ok(addedAt > 0);
    assert.equal(lines.find((l) => l.startsWith('Chunktest 1234,')).split(',')[addedAt], '2026-07-01 09:05');
    assert.ok(lines.slice(1).every((l) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(l.split(',')[addedAt])), 'every row has a readable date');
    // Then the person at each business (blank here: these leads have nobody named yet).
    assert.deepEqual(header.slice(addedAt + 1), ['person_name', 'person_title', 'person_linkedin', 'person_email', 'person_email_check',
      'person_email_seen_on', 'person_source']);
    assert.ok(lines.slice(1).every((l) => l.endsWith(',,,,,,,')));
    // Nothing matches: the header alone, so the file still says what its columns are.
    const none = await api('GET', '/api/leads/export.csv?search=no-such-lead-anywhere');
    assert.equal(none.data, `${lines[0]}\n`);
    assert.equal(mods.db.pool.waitingCount, 0);
  } finally {
    await mods.db.query('DELETE FROM leads WHERE id = ANY($1)', [rows.map((x) => x.id)]);
  }
});

test('the import finds a lead by any of its addresses through indexes, not by reading every lead', { skip }, async () => {
  const { LEAD_BY_EMAIL } = await import('../src/lead-import.js');
  const client = await mods.db.pool.connect();
  try {
    // With table scans priced out, the plan shows which indexes the lookup can use.
    await client.query('BEGIN');
    await client.query('SET LOCAL enable_seqscan = off');
    await client.query('SET LOCAL enable_indexscan = off');
    const { rows } = await client.query(`EXPLAIN (FORMAT JSON) ${LEAD_BY_EMAIL}`, ['ava@brand.example', JSON.stringify([{ email: 'ava@brand.example' }])]);
    const plan = JSON.stringify(rows[0]['QUERY PLAN']);
    assert.match(plan, /"Index Name":"idx_leads_email"/, 'the main address');
    assert.match(plan, /"Index Name":"idx_leads_emails"/, 'the other addresses');
    assert.doesNotMatch(plan, /Seq Scan/);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});

test('Google Places and Brave stop at their monthly limits, set in Settings → Data sources', { skip }, async () => {
  const http = await import('node:http');
  const { config } = await import('../src/config.js');
  const hits = { places: 0, brave: 0 };
  const fake = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/v1/places:searchText')) {
      hits.places += 1;
      return res.end(JSON.stringify({ places: [{ id: `p${hits.places}`, displayName: { text: `Atelier ${hits.places}` }, websiteUri: `https://atelier${hits.places}.example/` }], nextPageToken: 'more' }));
    }
    hits.brave += 1;
    return res.end(JSON.stringify({ web: { results: [{ url: 'https://brand.example/', title: 'Brand', description: '' }] } }));
  });
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const fakeBase = `http://127.0.0.1:${fake.address().port}`;
  const before = { places: config.google.placesBase, placesKey: config.google.placesApiKey, brave: config.sources.braveBase, braveKey: config.sources.braveKey };
  Object.assign(config.google, { placesBase: fakeBase, placesApiKey: 'test-places-key' });
  Object.assign(config.sources, { braveBase: fakeBase, braveKey: 'test-brave-key' });
  try {
    // Defaults: each API's free amount.
    let r = await api('GET', '/api/settings');
    assert.deepEqual([r.data.settings.scraper.places_monthly_limit, r.data.settings.scraper.brave_monthly_limit], [1000, 1000]);
    r = await api('PUT', '/api/settings', { scraper: { places_monthly_limit: 2, brave_monthly_limit: '1.4' } });
    assert.deepEqual([r.data.settings.scraper.places_monthly_limit, r.data.settings.scraper.brave_monthly_limit], [2, 1]);

    const { searchPlaces } = await import('../src/scraper/sources/places.js');
    const { braveWeb } = await import('../src/scraper/sources/search.js');
    const bbox = { south: -34.2, west: 150.5, north: -33.5, east: 151.4 };
    // Three pages wanted, two left this month: the third isn't asked for, and the search is told why.
    const first = await searchPlaces('fashion boutique Sydney', bbox, { maxPages: 3 });
    assert.equal(hits.places, 2);
    assert.equal(first.candidates.length, 2);
    assert.equal(first.blocked, true);
    assert.match(first.error, /^Google Places: this month’s limit of 2 requests is used up/);
    assert.match(first.error, /Settings → Data sources/);
    const again = await searchPlaces('jeweller Sydney', bbox);
    assert.deepEqual([hits.places, again.candidates.length, again.blocked], [2, 0, true]);

    assert.equal((await braveWeb('Sydney fashion label')).results.length, 1);
    const capped = await braveWeb('Sydney jeweller');
    assert.deepEqual([hits.brave, capped.results.length, capped.blocked], [1, 0, true]);
    assert.match(capped.error, /^Brave Search: this month’s limit of 1 requests/);

    // Settings shows this month's use; 0 switches a source off.
    r = await api('GET', '/api/settings');
    assert.deepEqual(r.data.meta.paid_usage, {
      google_places: { used: 2, limit: 2 },
      brave: { used: 1, limit: 1 },
      hunter_search: { used: 0, limit: 25 },
      hunter_verify: { used: 0, limit: 50 },
    });
    await api('PUT', '/api/settings', { scraper: { places_monthly_limit: 5 } });
    assert.equal((await searchPlaces('florist Sydney', bbox, { maxPages: 1 })).candidates.length, 1, 'a higher limit lets it carry on');
    await api('PUT', '/api/settings', { scraper: { places_monthly_limit: 0 } });
    assert.equal((await searchPlaces('florist Sydney', bbox, { maxPages: 1 })).blocked, true);
    assert.equal(hits.places, 3);
  } finally {
    Object.assign(config.google, { placesBase: before.places, placesApiKey: before.placesKey });
    Object.assign(config.sources, { braveBase: before.brave, braveKey: before.braveKey });
    await api('PUT', '/api/settings', { scraper: { places_monthly_limit: 1000, brave_monthly_limit: 1000 } });
    await mods.db.query('DELETE FROM api_usage');
    fake.closeAllConnections();
    await new Promise((resolve) => fake.close(resolve));
  }
});

test('Gmail connect walkthrough: client, OAuth, wrong account refused, connected', { skip }, async () => {
  let s = (await api('GET', '/api/gmail/status')).data;
  assert.equal(s.connected, false);
  assert.equal(s.clientConfigured, false);
  assert.equal(s.redirectUri, 'https://outreach.example.test/api/gmail/oauth/callback');
  assert.equal(s.expectedEmail, 'hello@humanstudios.co');

  assert.equal((await api('POST', '/api/gmail/connect')).status, 400);
  assert.equal((await api('POST', '/api/gmail/client', { client_id: 'not-a-client', client_secret: 'x' })).status, 400);
  assert.equal((await api('POST', '/api/gmail/client', { client_id: mock.state.clientId, client_secret: mock.state.clientSecret })).status, 200);
  s = (await api('GET', '/api/gmail/status')).data;
  assert.equal(s.clientConfigured, true);
  // The secret is stored encrypted, never as plain text, and never exposed through settings.
  const stored = await mods.db.one(`SELECT value FROM settings WHERE key = 'state:google_oauth_client'`);
  assert.ok(!JSON.stringify(stored.value).includes(mock.state.clientSecret));
  const settings = (await api('GET', '/api/settings')).data;
  assert.ok(!JSON.stringify(settings).includes('google_oauth_client'));

  const connectOnce = async (code, stateOverride) => {
    const c = await api('POST', '/api/gmail/connect');
    assert.equal(c.status, 200);
    const url = new URL(c.data.url);
    assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(url.searchParams.get('login_hint'), 'hello@humanstudios.co');
    assert.equal(url.searchParams.get('hd'), 'humanstudios.co');
    assert.equal(url.searchParams.get('access_type'), 'offline');
    assert.match(url.searchParams.get('scope'), /gmail\.send/);
    const state = stateOverride || url.searchParams.get('state');
    const cb = await api('GET', `/api/gmail/oauth/callback?${new URLSearchParams({ state, code })}`);
    assert.equal(cb.status, 302);
    return new URL(cb.headers.get('location'), 'https://x');
  };

  let loc = await connectOnce('good-code', 'forged-state');
  assert.equal(loc.searchParams.get('gmail'), 'error');

  loc = await connectOnce('wrong-account');
  assert.equal(loc.pathname, '/outreach/settings');
  assert.equal(loc.searchParams.get('gmail'), 'error');
  assert.match(loc.searchParams.get('message'), /someone\.else@gmail\.com/);
  assert.ok(mock.state.revoked.includes('rt-wrong'), 'tokens for the wrong account are revoked');

  loc = await connectOnce('no-send-scope');
  assert.equal(loc.searchParams.get('gmail'), 'error');

  loc = await connectOnce('good-code');
  assert.equal(loc.searchParams.get('gmail'), 'connected');
  s = (await api('GET', '/api/gmail/status')).data;
  assert.equal(s.connected, true);
  assert.equal(s.email, 'hello@humanstudios.co');
  const acct = await mods.db.one('SELECT refresh_token_enc FROM gmail_account WHERE id = 1');
  assert.ok(acct.refresh_token_enc && !acct.refresh_token_enc.includes('rt-good'), 'refresh token is encrypted at rest');
});

test('test email is a plain, single-part message from hello@humanstudios.co', { skip }, async () => {
  const r = await api('POST', '/api/gmail/test', {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const msg = mock.state.sent.at(-1);
  assert.match(header(msg, 'From'), /<hello@humanstudios\.co>$/);
  assert.equal(header(msg, 'To'), 'hello@humanstudios.co');
  assert.match(header(msg, 'Content-Type'), /^text\/plain; charset=utf-8/i);
  assert.equal(header(msg, 'X-Mailer'), undefined);
  assert.equal(header(msg, 'Precedence'), undefined);
});

let campaignId;
const leadIds = {};

test('leads + campaign setup: skips leads without email, lints and previews', { skip }, async () => {
  for (const [key, body] of Object.entries({
    a: { company: 'Maison Aurelle', email: 'info@maisonaurelle.com.au', website: 'https://maisonaurelle.com.au', suburb: 'Paddington', vertical: 'fashion' },
    b: { company: 'Oud & Ember', email: 'hello@oudandember.com', website: 'https://oudandember.com', suburb: 'Surry Hills', vertical: 'fragrance' },
    c: { company: 'No Email Label', website: 'https://noemaillabel.com.au' },
    d: { company: 'Studio Quorra', email: 'press@studioquorra.com.au', website: 'https://studioquorra.com.au', vertical: 'beauty' },
  })) {
    const r = await api('POST', '/api/leads', body);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    leadIds[key] = r.data.lead.id;
  }
  // Pretend MX lookups succeed for these made-up domains.
  for (const d of ['maisonaurelle.com.au', 'oudandember.com', 'studioquorra.com.au']) {
    await mods.db.query(`INSERT INTO mx_cache (domain, ok, detail) VALUES ($1, TRUE, 'test') ON CONFLICT (domain) DO UPDATE SET ok = TRUE`, [d]);
  }

  const created = await api('POST', '/api/campaigns', { template: 'brands', name: 'Sydney brands' });
  assert.equal(created.status, 201);
  campaignId = created.data.campaign.id;
  assert.equal(created.data.campaign.format, 'plain', 'plain text is the default');

  const add = await api('POST', `/api/campaigns/${campaignId}/leads`, { lead_ids: [leadIds.a, leadIds.b, leadIds.c] });
  assert.equal(add.data.added, 2);
  assert.equal(add.data.skipped['no email'], 1);

  const preview = await api('POST', `/api/campaigns/${campaignId}/preview`, { step_order: 1, lead_id: leadIds.a });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  assert.match(preview.data.subject, /Maison Aurelle/);
  assert.ok(preview.data.text.includes('unsubscribe'), 'opt-out line is always present');
  assert.notEqual(preview.data.lint.level, 'risky', JSON.stringify(preview.data.lint));
  assert.equal(preview.data.html, null);

  const lint = await api('POST', '/api/lint', { subject: 'FREE!!! Act now', body_text: 'Click here {{first_name}} https://bit.ly/x', step_order: 1 });
  assert.equal(lint.data.level, 'risky');

  // Sending window: always open for the test, holidays and the Christmas break included.
  await api('PUT', '/api/settings', {
    sending: { days: [0, 1, 2, 3, 4, 5, 6], start_time: '00:00', end_time: '23:59', skip_public_holidays: false, quiet_enabled: false },
  });
  const start = await api('POST', `/api/campaigns/${campaignId}/start`);
  assert.equal(start.status, 200, JSON.stringify(start.data));
});

let firstToA;

test('sender: one email per tick, unsubscribe headers, follow-up threads with the real Message-ID', { skip }, async () => {
  const before = mock.state.sent.length;
  assert.equal(await tick(), 'sent');
  assert.equal(await mods.sender.senderTick(), 'spacing', 'the next email waits for the spacing gap');
  assert.equal(await tick(), 'sent');
  assert.equal(mock.state.sent.length, before + 2);

  firstToA = mock.state.sent.slice(before).find((m) => header(m, 'To') === 'info@maisonaurelle.com.au');
  assert.ok(firstToA);
  assert.match(header(firstToA, 'Subject'), /Maison Aurelle/);
  assert.match(header(firstToA, 'Content-Type'), /^text\/plain; charset=utf-8/i);
  assert.match(header(firstToA, 'List-Unsubscribe'), /<https:\/\/outreach\.example\.test\/u\/[^>]+>, <mailto:hello@humanstudios\.co\?subject=unsubscribe>/);
  assert.equal(header(firstToA, 'List-Unsubscribe-Post'), 'List-Unsubscribe=One-Click');
  // The only links in a first plain email: the website in the signature and the booking line, once.
  const bookingUrl = mods.settings.DEFAULT_SETTINGS.sender.booking_url;
  const firstBody = firstToA.body.replace(/=\r\n/g, '');
  assert.equal(firstBody.split(`Book a call: ${bookingUrl}`).length, 2, 'the booking line, once');
  assert.ok(!/https?:\/\//.test(firstBody.split(bookingUrl).join('').replace(/humanstudios\.co/g, '')), 'no other links in the body of a first plain email');

  const cl = await mods.db.one('SELECT * FROM campaign_leads WHERE lead_id = $1', [leadIds.a]);
  assert.equal(cl.status, 'in_progress');
  assert.equal(cl.next_step, 2);
  assert.equal(cl.last_rfc_message_id, firstToA.gmailMessageId, 'stores the Message-ID Gmail actually used');
  assert.ok(new Date(cl.next_send_at) > new Date(Date.now() + 2 * 86400000), 'follow-up waits ~3 days');
  const lead = await mods.db.one('SELECT status FROM leads WHERE id = $1', [leadIds.a]);
  assert.equal(lead.status, 'contacted');

  // Fast-forward to the follow-up.
  await mods.db.query('UPDATE campaign_leads SET next_send_at = NOW() WHERE id = $1', [cl.id]);
  assert.equal(await tick(), 'sent');
  const follow = mock.state.sent.at(-1);
  assert.equal(header(follow, 'To'), 'info@maisonaurelle.com.au');
  assert.equal(header(follow, 'Subject'), `Re: ${header(firstToA, 'Subject')}`);
  assert.equal(header(follow, 'In-Reply-To'), firstToA.gmailMessageId);
  assert.ok(header(follow, 'References').includes(firstToA.gmailMessageId));
  assert.equal(follow.threadId, firstToA.threadId, 'follow-up stays in the same Gmail thread');
  const body = follow.body.replace(/=\r\n/g, '');
  assert.match(body, /wrote:/);
  assert.match(body, /^> /m);
});

test('inbox sync: reply stops the sequence, bounce suppresses, auto-reply delays', { skip }, async () => {
  mods.inbox.syncInbox && await mods.inbox.syncInbox(); // initialise history
  mock.receive({
    from: 'Claire <info@maisonaurelle.com.au>',
    subject: `Re: ${header(firstToA, 'Subject')}`,
    text: 'Hi, thanks - this is timely. Could you send through a few recent projects?\n\nOn Tue, 1 Dec 2026 at 10:02, Human Studios <hello@humanstudios.co> wrote:\n> Hi there',
    threadId: firstToA.threadId,
  });
  const toB = mock.state.sent.find((m) => header(m, 'To') === 'hello@oudandember.com');
  mock.receive({
    from: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>',
    subject: 'Delivery Status Notification (Failure)',
    text: "Address not found\n\nYour message wasn't delivered to hello@oudandember.com because the address couldn't be found, or is unable to receive mail.",
    threadId: toB.threadId,
    headers: [{ name: 'X-Failed-Recipients', value: 'hello@oudandember.com' }],
  });
  mock.receive({ from: 'Someone <friend@example.com>', subject: 'Lunch?', text: 'Lunch on Friday?' });

  const result = await mods.inbox.syncInbox();
  assert.ok(!result.error, result.error);
  assert.equal(result.counts.reply, 1);
  assert.equal(result.counts.bounce, 1);

  const clA = await mods.db.one('SELECT status FROM campaign_leads WHERE lead_id = $1', [leadIds.a]);
  assert.equal(clA.status, 'replied');
  const clB = await mods.db.one('SELECT status FROM campaign_leads WHERE lead_id = $1', [leadIds.b]);
  assert.equal(clB.status, 'bounced');
  const sup = await mods.db.one(`SELECT reason FROM suppressions WHERE email = 'hello@oudandember.com'`);
  assert.ok(sup);
  const personal = await mods.db.one(`SELECT 1 AS x FROM messages WHERE from_email = 'friend@example.com'`);
  assert.equal(personal, null, 'personal mail is never stored');

  const replies = (await api('GET', '/api/replies')).data;
  assert.ok(replies.replies.some((m) => m.kind === 'reply' && m.company === 'Maison Aurelle'));
});

test('one-click unsubscribe (RFC 8058) suppresses the address', { skip }, async () => {
  const url = header(firstToA, 'List-Unsubscribe').match(/<(https:[^>]+)>/)[1];
  const path = new URL(url).pathname;
  const page = await api('GET', path);
  assert.equal(page.status, 200);
  assert.match(page.data, /Unsubscribe/);
  const post = await api('POST', path, 'List-Unsubscribe=One-Click', { raw: true, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert.equal(post.status, 200);
  const sup = await mods.db.one(`SELECT reason, source FROM suppressions WHERE email = 'info@maisonaurelle.com.au'`);
  assert.equal(sup.reason, 'unsubscribed');
  assert.equal(sup.source, 'one_click');
  const bad = await api('GET', '/u/not-a-token');
  assert.match(bad.data, /Link expired/);
  // A suppressed lead can't be added to another campaign.
  const c2 = await api('POST', '/api/campaigns', { template: 'stockists', name: 'Second' });
  const add = await api('POST', `/api/campaigns/${c2.data.campaign.id}/leads`, { lead_ids: [leadIds.a] });
  assert.equal(add.data.added, 0);
});

test('Gmail daily limit holds sending instead of failing the lead', { skip }, async () => {
  await api('POST', `/api/campaigns/${campaignId}/leads`, { lead_ids: [leadIds.d] });
  mock.state.failNextSend = { status: 403, reason: 'dailyLimitExceeded', message: 'Daily user sending limit exceeded.' };
  await tick();
  const cl = await mods.db.one('SELECT status FROM campaign_leads WHERE lead_id = $1', [leadIds.d]);
  assert.equal(cl.status, 'pending');
  assert.equal(await tick(), 'gmail_limit');
  await mods.settings.setState('sender:blocked_until', null);
});

/** Captures what the server logs while `fn` runs. */
async function captureLogs(fn) {
  const lines = [];
  const saved = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(saved)) console[k] = (...args) => { lines.push(args.map(String).join(' ')); };
  try {
    await fn();
  } finally {
    Object.assign(console, saved);
  }
  return lines;
}

/** A new lead with a working mail domain, queued in its own one-step-at-a-time campaign. */
async function queuedLead(company, email) {
  const r = await api('POST', '/api/leads', { company, email, website: `https://${email.split('@')[1]}`, vertical: 'fashion' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  await mods.db.query(`INSERT INTO mx_cache (domain, ok, detail) VALUES ($1, TRUE, 'test') ON CONFLICT (domain) DO UPDATE SET ok = TRUE`, [email.split('@')[1]]);
  const c = await api('POST', '/api/campaigns', { template: 'brands', name: `For ${company}` });
  assert.equal((await api('POST', `/api/campaigns/${c.data.campaign.id}/leads`, { lead_ids: [r.data.lead.id] })).data.added, 1);
  assert.equal((await api('POST', `/api/campaigns/${c.data.campaign.id}/start`)).status, 200);
  return mods.db.one('SELECT * FROM campaign_leads WHERE campaign_id = $1', [c.data.campaign.id]);
}
const itemNow = (id) => mods.db.one('SELECT * FROM campaign_leads WHERE id = $1', [id]);
/** Ends these test-only sequences and forgets their emails, so later tests keep the whole day's limit. */
async function retire(ids) {
  await mods.db.query(`UPDATE campaign_leads SET status = 'completed' WHERE id = ANY($1::int[])`, [ids]);
  await mods.db.query('DELETE FROM messages WHERE campaign_lead_id = ANY($1::int[])', [ids]);
}
const outFor = async (id) => (await mods.db.query(`SELECT * FROM messages WHERE campaign_lead_id = $1 AND direction = 'out'`, [id])).rows;

test('an email whose answer gets lost is never sent twice: the next try finds it in Sent', { skip }, async () => {
  const lines = await captureLogs(async () => {
    // Gmail takes the email, but the answer never arrives.
    const item = await queuedLead('Atelier Lost', 'studio@atelierlost.com.au');
    const before = mock.state.sent.length;
    mock.state.dropNextSend = true;
    assert.equal(await tick(), 'send_failed');
    assert.equal(mock.state.sent.length, before + 1, 'Gmail got it once, and it wasn’t sent again straight away');
    let cl = await itemNow(item.id);
    assert.equal(cl.status, 'pending');
    assert.ok(cl.send_attempt?.message_id, 'what was sent is remembered');
    assert.ok(new Date(cl.next_send_at) > new Date(), 'held before the next try');

    // The next try looks in Sent, finds it there, and records it instead of sending it again.
    await mods.db.query('UPDATE campaign_leads SET next_send_at = NOW() WHERE id = $1', [item.id]);
    assert.equal(await tick(), 'sent');
    assert.equal(mock.state.sent.length, before + 1, 'still one copy');
    assert.ok(mock.state.searches.some((q) => /in:sent/.test(q) && q.includes('to:studio@atelierlost.com.au')));
    cl = await itemNow(item.id);
    assert.equal(cl.status, 'in_progress');
    assert.equal(cl.next_step, 2);
    assert.equal(cl.send_attempt, null);
    const copy = mock.state.sent.at(-1);
    assert.equal(cl.thread_id, copy.threadId, 'the follow-up will go in the same thread');
    assert.equal(cl.last_rfc_message_id, copy.gmailMessageId);
    const out = await outFor(item.id);
    assert.equal(out.length, 1);
    assert.equal(out[0].gmail_message_id, copy.id);
    assert.equal(out[0].subject, header(copy, 'Subject'));

    // Google fails with its own error: the email may or may not have gone. Nothing is resent at once;
    // the next try finds nothing in Sent, so it goes once.
    const item2 = await queuedLead('Gone Parfums', 'hello@goneparfums.com.au');
    const before2 = mock.state.sent.length;
    mock.state.failNextSend = { status: 503, reason: 'backendError', message: 'Backend Error' };
    assert.equal(await tick(), 'send_failed');
    assert.equal(mock.state.sent.length, before2);
    assert.ok((await itemNow(item2.id)).send_attempt?.message_id);
    await mods.db.query('UPDATE campaign_leads SET next_send_at = NOW() WHERE id = $1', [item2.id]);
    assert.equal(await tick(), 'sent');
    assert.equal(mock.state.sent.length, before2 + 1, 'sent once');
    assert.equal((await outFor(item2.id)).length, 1);

    // A refusal (4xx) means it didn't go: the attempt is forgotten and the next try just sends.
    const item3 = await queuedLead('Maison Refused', 'info@maisonrefused.com.au');
    mock.state.failNextSend = { status: 400, reason: 'invalidArgument', message: 'Invalid To header' };
    assert.equal(await tick(), 'send_failed');
    assert.equal((await itemNow(item3.id)).send_attempt, null);
    await retire([item.id, item2.id, item3.id]);
  });
  // People's addresses stay out of the server's logs.
  for (const address of ['studio@atelierlost.com.au', 'hello@goneparfums.com.au', 'info@maisonrefused.com.au']) {
    assert.ok(!lines.some((l) => l.includes(address)), `"${address}" was logged: ${lines.find((l) => l.includes(address))}`);
  }
  assert.ok(lines.some((l) => /found in Sent, recorded without sending again/.test(l)));
});

test('a server that stops between Gmail taking an email and recording it: the next server records it, nobody gets it twice', { skip }, async () => {
  const item = await queuedLead('Studio Crash', 'press@studiocrash.com.au');
  const before = mock.state.sent.length;
  // The database goes away just after Gmail takes the email, as it would if the server died then.
  await mods.db.query(`CREATE OR REPLACE FUNCTION test_lost_write() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'server stopped'; END $$ LANGUAGE plpgsql`);
  await mods.db.query('CREATE TRIGGER test_lost_write BEFORE INSERT ON messages FOR EACH ROW EXECUTE FUNCTION test_lost_write()');
  try {
    assert.equal(await tick(), 'send_failed');
  } finally {
    await mods.db.query('DROP TRIGGER test_lost_write ON messages');
  }
  assert.equal(mock.state.sent.length, before + 1, 'Gmail has it');
  let cl = await itemNow(item.id);
  assert.equal(cl.status, 'pending');
  assert.equal(await tick(), 'idle', 'held for 30 minutes, not resent');
  await mods.db.query('UPDATE campaign_leads SET next_send_at = NOW() WHERE id = $1', [item.id]);
  assert.equal(await tick(), 'sent');
  assert.equal(mock.state.sent.length, before + 1, 'one copy');
  cl = await itemNow(item.id);
  assert.equal(cl.status, 'in_progress');
  assert.equal((await outFor(item.id)).length, 1);
  await retire([item.id]);
});

test('a restart while an email is going out lets it finish and records it once', { skip }, async () => {
  const item = await queuedLead('Maison Restart', 'hello@maisonrestart.com.au');
  const before = mock.state.sent.length;
  mock.state.sendDelayMs = 600;
  await mods.settings.setState('sender:next_send_after', null);
  try {
    mods.sender.startSender({ firstTickMs: 0 });
    for (let i = 0; i < 150 && mock.state.sent.length === before; i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.equal(mock.state.sent.length, before + 1, 'the email reached Gmail');
  } finally {
    // Railway asks the server to stop while Gmail is still answering.
    await mods.sender.stopSender({ waitMs: 5000 });
    mock.state.sendDelayMs = 0;
  }
  const cl = await itemNow(item.id);
  assert.equal(cl.status, 'in_progress', 'recorded before the server stopped');
  assert.equal((await outFor(item.id)).length, 1);
  assert.equal(cl.send_attempt, null);
  await mods.db.query('UPDATE campaign_leads SET next_send_at = NOW() + INTERVAL \'3 days\' WHERE id = $1', [item.id]);
  assert.equal(await tick(), 'idle');
  assert.equal(mock.state.sent.length, before + 1, 'not sent again by the next server');
  await retire([item.id]);
});

test('a lead’s “Send now” keeps to the sending hours and limits, and otherwise goes first from the queue', { skip }, async () => {
  const { zonedParts } = await import('../src/email/policy.js');
  const newLead = async (company, email) => {
    const r = await api('POST', '/api/leads', { company, email, website: `https://${email.split('@')[1]}`, vertical: 'fashion' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    await mods.db.query(`INSERT INTO mx_cache (domain, ok, detail) VALUES ($1, TRUE, 'test') ON CONFLICT (domain) DO UPDATE SET ok = TRUE`, [email.split('@')[1]]);
    return r.data.lead;
  };
  const sendNow = (lead) => api('POST', `/api/leads/${lead.id}/send`, {
    subject: 'A note on your new store', body_text: 'Hi Mia,\n\nI loved the new store on Oxford Street.\n\nBest,',
  });
  const fill = async (emails) => {
    for (const to of emails) {
      // eslint-disable-next-line no-await-in-loop
      await mods.db.query(`INSERT INTO messages (direction, kind, to_email, from_email, subject) VALUES ('out', 'direct', $1, 'hello@humanstudios.co', 'Filler')`, [to]);
    }
  };
  const unfill = () => mods.db.query(`DELETE FROM messages WHERE subject = 'Filler'`);
  const allDays = [0, 1, 2, 3, 4, 5, 6];
  const today = zonedParts(new Date(), 'Australia/Sydney').weekday;
  const items = [];
  try {
    // Outside sending hours (today isn't a sending day) it doesn't go: it waits in the queue.
    const lead = await newLead('Atelier Hours', 'mia@atelierhours.com.au');
    // A reply from before the note was written doesn't hold it back.
    await mods.db.query(`UPDATE leads SET replied_at = NOW() - INTERVAL '2 days' WHERE id = $1`, [lead.id]);
    const ahead = await queuedLead('Queue Ahead', 'hello@queueahead.com.au'); // due already, and queued earlier
    items.push(ahead.id);
    await api('PUT', '/api/settings', { sending: { days: allDays.filter((d) => d !== today) } });
    const before = mock.state.sent.length;
    let r = await sendNow(lead);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.queued, true);
    assert.match(r.data.message, /^It’s outside sending hours, so this email is queued to go first at the next chance \(\w{3} \d{1,2} \w{3}, \d{1,2}:\d{2}[ap]m\)\./);
    assert.equal(mock.state.sent.length, before, 'nothing goes outside sending hours');
    const waiting = await mods.db.one(
      'SELECT cl.*, c.origin, c.name FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id WHERE cl.lead_id = $1',
      [lead.id],
    );
    items.push(waiting.id);
    assert.equal(waiting.origin, 'direct');
    assert.equal(waiting.name, 'Email to Atelier Hours');
    assert.equal(waiting.status, 'pending');

    // When sending opens it goes before everything else waiting.
    await api('PUT', '/api/settings', { sending: { days: allDays } });
    assert.equal(await tick(), 'sent');
    assert.equal(mock.state.sent.length, before + 1);
    const copy = mock.state.sent.at(-1);
    assert.match(header(copy, 'To'), /mia@atelierhours\.com\.au/);
    assert.equal(header(copy, 'Subject'), 'A note on your new store');
    assert.equal((await itemNow(waiting.id)).status, 'completed');
    assert.equal((await itemNow(ahead.id)).status, 'pending', 'the rest of the queue waits its turn');
    assert.equal((await api('POST', `/api/outreach/history/${ahead.id}/cancel`)).status, 200);

    // Today's limit used up: it waits for the next sending day.
    const { status } = (await api('GET', '/api/outreach/queue')).data;
    await fill(Array.from({ length: Math.max(0, status.dailyCap - status.sentToday) }, (_, i) => `filler${i}@fill.test`));
    const lead2 = await newLead('Maison Limit', 'jo@maisonlimit.com.au');
    r = await sendNow(lead2);
    assert.equal(r.data.queued, true);
    assert.match(r.data.message, /^Today’s limit of \d+ emails? has been reached, so this email is queued/);
    await unfill();
    // It can be taken out of the queue in History, like any other queued email.
    const item2 = await mods.db.one('SELECT id FROM campaign_leads WHERE lead_id = $1', [lead2.id]);
    items.push(item2.id);
    const listed = (await api('GET', '/api/outreach/history?search=maisonlimit')).data.sends;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].detail, 'Next in line');
    assert.equal(listed[0].can_cancel, true);
    assert.equal((await api('POST', `/api/outreach/history/${item2.id}/cancel`)).status, 200);

    // The limit per company: a third email to the same company today waits.
    await fill(['ana@samehouse.com.au', 'ben@samehouse.com.au']);
    const lead3 = await newLead('Same House', 'cleo@samehouse.com.au');
    r = await sendNow(lead3);
    assert.equal(r.data.queued, true);
    assert.match(r.data.message, /^2 emails have already gone to @samehouse\.com\.au today \(the limit is 2 a day for each company\)/);
    const item3 = await mods.db.one('SELECT id FROM campaign_leads WHERE lead_id = $1', [lead3.id]);
    items.push(item3.id);
    // The queue keeps to the same limit: it waits while the company has had its two today.
    assert.equal(await tick(), 'idle');
    await unfill();
    assert.equal((await api('POST', `/api/outreach/history/${item3.id}/cancel`)).status, 200);
    assert.equal(mock.state.sent.length, before + 1, 'neither went');

    // Inside the hours and limits it goes at once, after an email already going out has finished.
    const lead4 = await newLead('Studio Now', 'hi@studionow.com.au');
    const holder = await mods.db.pool.connect();
    await holder.query('SELECT pg_advisory_lock($1)', [mods.sender.LOCK_KEY]);
    const release = new Promise((resolve) => {
      setTimeout(() => holder.query('SELECT pg_advisory_unlock($1)', [mods.sender.LOCK_KEY]).finally(() => { holder.release(); resolve(); }), 400);
    });
    await mods.settings.setState('sender:next_send_after', null);
    r = await sendNow(lead4);
    await release;
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.queued, undefined);
    assert.equal(mock.state.sent.length, before + 2);
    const direct = await mods.db.one(`SELECT * FROM messages WHERE lead_id = $1 AND direction = 'out'`, [lead4.id]);
    assert.equal(direct.kind, 'direct');
    assert.ok(new Date(await mods.settings.getState('sender:next_send_after')) > new Date(), 'the paced sender waits after it');

    // Gmail's answer gets lost: nothing is sent again blind. It's held 30 minutes, then found in Sent.
    const lead5 = await newLead('Lost Answer', 'eve@lostanswer.com.au');
    mock.state.dropNextSend = true;
    r = await sendNow(lead5);
    assert.equal(r.data.queued, true);
    assert.match(r.data.message, /^Gmail didn’t answer, so it isn’t known yet whether this went\. In 30 minutes the app looks for it in Sent/);
    assert.equal(mock.state.sent.length, before + 3, 'Gmail has it once');
    const item5 = await mods.db.one('SELECT * FROM campaign_leads WHERE lead_id = $1', [lead5.id]);
    items.push(item5.id);
    assert.ok(item5.send_attempt?.message_id);
    assert.ok(new Date(item5.next_send_at) > new Date(Date.now() + 25 * 60000));
    await mods.db.query('UPDATE campaign_leads SET next_send_at = NOW() WHERE id = $1', [item5.id]);
    assert.equal(await tick(), 'sent');
    assert.equal(mock.state.sent.length, before + 3, 'still one copy');
    assert.equal((await outFor(item5.id)).length, 1);
    assert.equal((await itemNow(item5.id)).status, 'completed');
  } finally {
    await retire(items);
    await unfill();
    await mods.db.query(`DELETE FROM messages WHERE kind = 'direct' AND to_email = 'hi@studionow.com.au'`);
    await api('PUT', '/api/settings', { sending: { days: allDays } });
    mock.state.dropNextSend = false;
  }
});

test('dashboard, lists, export and disconnect', { skip }, async () => {
  const dash = await api('GET', '/api/dashboard');
  assert.equal(dash.status, 200, JSON.stringify(dash.data));
  assert.ok(dash.data.leads.total >= 4);
  assert.equal(dash.data.gmail.connected, true);
  assert.equal((await api('GET', '/api/campaigns')).status, 200);
  assert.equal(dash.data.daily.days.length, 14);
  assert.ok(dash.data.daily.sent.reduce((a, n) => a + n, 0) >= 1, JSON.stringify(dash.data.daily));
  assert.equal(typeof dash.data.leads.ready_unassigned, 'number');
  const jobs = await api('GET', '/api/scrape-jobs');
  assert.equal(jobs.status, 200);
  assert.ok(jobs.data.totals.leads >= 4);
  const leads = await api('GET', '/api/leads?search=aurelle');
  assert.equal(leads.data.rows.length, 1);

  // Tags: bulk add and remove, the tag filter, the tag list and the CSV column.
  const ids = (await api('GET', '/api/leads?limit=100')).data.rows.map((l) => l.id);
  const tagged = await api('POST', '/api/leads/bulk-tag', { ids: ids.slice(0, 2), add: ['  Pitch   March ', 'VIP'] });
  assert.equal(tagged.status, 200, JSON.stringify(tagged.data));
  assert.equal(tagged.data.updated, 2);
  assert.deepEqual(tagged.data.add, ['pitch march', 'vip']);
  assert.equal((await api('GET', '/api/leads?tag=VIP')).data.rows.length, 2);
  await api('POST', '/api/leads/bulk-tag', { ids: ids.slice(0, 1), remove: ['vip'] });
  assert.equal((await api('GET', '/api/leads?tag=vip')).data.rows.length, 1);
  const tags = await api('GET', '/api/leads/tags');
  assert.deepEqual(tags.data.tags.find((t) => t.tag === 'pitch march'), { tag: 'pitch march', n: 2 });
  assert.equal((await api('POST', '/api/leads/bulk-tag', { ids: [], add: ['x'] })).status, 400);
  assert.equal((await api('POST', '/api/leads/bulk-tag', { ids: ids.slice(0, 1) })).status, 400);
  const formula = '=HYPERLINK("https://evil.example","Click here")';
  const { notes: oldNotes } = await mods.db.one('SELECT notes FROM leads WHERE id = $1', [ids[0]]);
  await mods.db.query('UPDATE leads SET notes = $2 WHERE id = $1', [ids[0], formula]);
  const csv = await api('GET', '/api/leads/export.csv');
  await mods.db.query('UPDATE leads SET notes = $2 WHERE id = $1', [ids[0], oldNotes]);
  assert.match(csv.data, /Maison Aurelle/);
  assert.match(csv.data, /pitch march/);
  assert.ok(csv.data.includes(`"'=HYPERLINK(""https://evil.example"",""Click here"")"`), 'a formula is exported as plain text');
  assert.equal((await api('GET', '/api/sending/status')).status, 200);
  const sup = await api('POST', '/api/suppressions', { value: 'blocked-brand.com, someone@else.com, ???' });
  assert.equal(sup.data.added, 2);
  assert.deepEqual(sup.data.invalid, ['???']);

  assert.equal((await api('POST', '/api/gmail/disconnect')).status, 200);
  assert.ok(mock.state.revoked.includes('rt-good'));
  assert.equal((await api('GET', '/api/gmail/status')).data.connected, false);
  assert.equal(await tick(), 'not_connected');
});

// ---------------------------------------------------------------------------
// The RawLeads way in: hello@ connected with a Gmail app password (SMTP sends, IMAP reads replies),
// and the Outreach tab's API on top of the paced sender.
// ---------------------------------------------------------------------------
const APP_PASSWORD = 'abcdefghijklmnop';
let smtp;
let imap;
const unfold = (m, name) => {
  const line = m.parsed.headerLines.find((h) => h.key === name.toLowerCase())?.line || '';
  return line.replace(/\r?\n[ \t]+/g, ' ').replace(/^[^:]+:\s*/, '');
};
const PLAIN = {
  mode: 'plain',
  subject: 'A thought for {{business}}',
  body: 'Hi {{first_name|there}},\n\nI run Human Studios, a creative studio here in Sydney. We shoot campaign imagery and content for fashion and beauty labels, and I had an idea for {{business}} I would love to show you over a coffee.\n\nWould next week suit?\n\n{{sender_first_name|Alex}}',
  follow_up: { enabled: true, delay_days: 3, body: 'Hi {{first_name|there}},\n\nBringing this back to the top of your inbox in case it slipped past.\n\n{{sender_first_name|Alex}}' },
};

test('Outreach → Settings: wrong address refused, a bad app password is never saved, the right one connects', { skip }, async () => {
  const { startMockSmtp, createFakeImap } = await import('./helpers/mockMail.js');
  smtp = await startMockSmtp({ user: 'hello@humanstudios.co', pass: APP_PASSWORD });
  imap = createFakeImap({ user: 'hello@humanstudios.co', pass: APP_PASSWORD });
  (await import('../src/email/imap.js')).setImapClientFactory(imap.factory);

  let s = (await api('GET', '/api/outreach/smtp')).data;
  assert.equal(s.configured, false);
  assert.equal(s.ready, false);
  assert.equal(s.smtp_host, 'smtp.gmail.com', 'Gmail is the preset');
  assert.equal(s.smtp_port, 587);

  const form = {
    smtp_host: '127.0.0.1', smtp_port: smtp.port, smtp_secure: 0, imap_host: '127.0.0.1', imap_port: 993,
    smtp_from_email: 'hello@humanstudios.co', smtp_from_name: 'Alex at Human Studios',
  };
  let r = await api('POST', '/api/outreach/smtp', { ...form, smtp_user: 'someone@gmail.com', smtp_from_email: 'someone@gmail.com', smtp_pass: APP_PASSWORD });
  assert.equal(r.status, 400);
  assert.match(r.data.message, /only go out from hello@humanstudios\.co/);

  r = await api('POST', '/api/outreach/smtp', { ...form, smtp_user: 'hello@humanstudios.co', smtp_pass: 'wrong-password-x' });
  assert.equal(r.status, 400);
  assert.match(r.data.message, /didn’t accept the app password/);
  assert.equal(await mods.db.one('SELECT id FROM mail_account'), null, 'a password Google refuses is never saved');

  // A host that blocks email ports (Railway below Pro): the right password, but nothing answers on
  // the SMTP port. Said plainly, with the IMAP check confirming the password, and nothing saved.
  const net = await import('node:net');
  const closedPort = await new Promise((res) => { const t = net.createServer().listen(0, '127.0.0.1', () => { const p = t.address().port; t.close(() => res(p)); }); });
  r = await api('POST', '/api/outreach/smtp/test', { ...form, smtp_port: closedPort, smtp_user: 'hello@humanstudios.co', smtp_pass: APP_PASSWORD });
  assert.equal(r.status, 400);
  assert.equal(r.data.smtp_blocked, true);
  assert.equal(r.data.password_ok, true);
  assert.match(r.data.message, /^Your app password is right/);
  assert.match(r.data.message, new RegExp(`127\\.0\\.0\\.1, port ${closedPort}\\): the connection was refused`));
  assert.match(r.data.message, /Sign in with Google/);
  r = await api('POST', '/api/outreach/smtp', { ...form, smtp_port: closedPort, smtp_user: 'hello@humanstudios.co', smtp_pass: APP_PASSWORD });
  assert.equal(r.status, 400);
  assert.equal(r.data.smtp_blocked, true);
  assert.equal(await mods.db.one('SELECT id FROM mail_account'), null, 'nothing is saved when sending can’t work');
  // A wrong password through a working port is still just a wrong password.
  r = await api('POST', '/api/outreach/smtp/test', { ...form, smtp_user: 'hello@humanstudios.co', smtp_pass: 'wrong-password-x' });
  assert.equal(r.data.smtp_blocked, false);
  assert.equal(r.data.password_ok, null);

  r = await api('POST', '/api/outreach/smtp', { ...form, smtp_user: 'hello@humanstudios.co', smtp_pass: 'abcd efgh ijkl mnop' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.message, /hello@humanstudios\.co is connected/);
  assert.equal(r.data.ready, true);
  assert.equal(r.data.active, 'smtp');
  assert.equal(r.data.from_name, 'Alex at Human Studios');
  assert.ok(!JSON.stringify(r.data).includes(APP_PASSWORD), 'the password never comes back');
  const row = await mods.db.one('SELECT password_enc, status FROM mail_account WHERE id = 1');
  assert.equal(row.status, 'connected');
  assert.ok(!row.password_enc.includes(APP_PASSWORD), 'stored encrypted');

  r = await api('POST', '/api/outreach/smtp/test', {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('POST', '/api/outreach/smtp/test', { ...form, smtp_user: 'hello@humanstudios.co', smtp_pass: '' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.saved, true, 'a blank password tests the saved one');

  // Saving started an inbox read; the first one only notes where the inbox is up to.
  const first = await mods.inbox.syncInbox();
  assert.ok(!first.error, first.error);
  s = (await api('GET', '/api/outreach/smtp')).data;
  assert.equal(s.configured, true);
  assert.ok(s.last_sync_at, 'inbox was read');
  const status = (await api('GET', '/api/sending/status')).data;
  assert.equal(status.connection, 'smtp');
  assert.equal(status.connected, true);

  // The saved sending server answers, so Settings doesn't warn about blocked ports.
  const reach = (await api('GET', '/api/outreach/smtp/reachability?fresh=1')).data;
  assert.equal(reach.host, '127.0.0.1');
  assert.equal(reach.reachable, true, JSON.stringify(reach));
  assert.deepEqual(reach.ports.map((p) => p.port), [smtp.port]);
});

test('Outreach: starter templates, recipients marked ready or blocked with the reason', { skip }, async () => {
  await api('PUT', '/api/settings', { sending: { warmup_enabled: false, daily_cap: 200, hourly_cap: 100, per_domain_daily_cap: 5 } });
  await api('POST', `/api/campaigns/${campaignId}/pause`);

  let t = await api('GET', '/api/outreach/templates');
  assert.equal(t.status, 200);
  // One starter each for brands, stockists, agencies and distributors, and institutions.
  assert.equal(t.data.length, 4);
  assert.ok(t.data.some((x) => x.name === 'Luxury & lifestyle brands' && /Human Studios/.test(x.body) && x.builder_json === null));
  assert.ok(t.data.some((x) => x.name === 'Agencies & distributors' && /production partner/i.test(x.body)));
  const design = JSON.stringify({ subject: 'For {{business}}', blocks: [{ type: 'text', content: 'Hi {{name}}' }] });
  const created = await api('POST', '/api/outreach/templates', { name: 'Designed', subject: 'For {{business}}', body: '', builder_json: design });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(JSON.parse(created.data.builder_json).blocks[0].content, 'Hi {{name}}');
  assert.equal((await api('POST', '/api/outreach/templates', { name: '', subject: 'x' })).status, 400);
  const upd = await api('PUT', `/api/outreach/templates/${created.data.id}`, { name: 'Designed 2', subject: 'Hello', builder_json: design });
  assert.equal(upd.data.name, 'Designed 2');
  assert.equal((await api('DELETE', `/api/outreach/templates/${created.data.id}`)).status, 200);
  t = await api('GET', '/api/outreach/templates');
  assert.equal(t.data.length, 4, 'starters are added once, not again');

  for (const [key, body] of Object.entries({
    e: { company: 'Label Nine', email: 'sarah@labelnine.com.au', first_name: 'Sarah', website: 'https://labelnine.com.au', suburb: 'Surry Hills', vertical: 'fashion', instagram: 'https://www.instagram.com/labelnine/' },
    f: { company: 'Quiet House', email: 'hello@quiethouse.com.au', website: 'https://quiethouse.com.au', vertical: 'beauty' },
    g: { company: 'Atelier Sol', email: 'studio@ateliersol.com.au', website: 'https://ateliersol.com.au', suburb: 'Paddington', vertical: 'luxury' },
    h: { company: 'Fold Goods', email: 'info@foldgoods.com.au', website: 'https://foldgoods.com.au', vertical: 'fashion' },
  })) {
    const r = await api('POST', '/api/leads', body);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    leadIds[key] = r.data.lead.id;
  }
  await mods.db.query('UPDATE leads SET no_solicit = TRUE WHERE id = $1', [leadIds.f]);
  for (const d of ['labelnine.com.au', 'quiethouse.com.au', 'ateliersol.com.au', 'foldgoods.com.au']) {
    await mods.db.query(`INSERT INTO mx_cache (domain, ok, detail) VALUES ($1, TRUE, 'test') ON CONFLICT (domain) DO UPDATE SET ok = TRUE`, [d]);
  }

  const all = await api('GET', '/api/outreach/recipients?show=all');
  assert.equal(all.status, 200);
  const byId = new Map(all.data.leads.map((l) => [l.id, l]));
  assert.equal(byId.get(leadIds.e).ready, true);
  assert.equal(byId.get(leadIds.e).source, 'manual');
  assert.equal(byId.get(leadIds.e).location, 'Surry Hills');
  assert.equal(byId.get(leadIds.f).blocked, 'Site asks for no cold email');
  assert.equal(byId.get(leadIds.a).blocked, 'Opted out');
  assert.equal(byId.get(leadIds.b).blocked, 'Email bounces');
  assert.equal(byId.get(leadIds.d).blocked, 'Already queued or in a cadence');
  assert.ok(!byId.has(leadIds.c), 'leads without an email aren’t listed');
  const ready = await api('GET', '/api/outreach/recipients');
  assert.ok(ready.data.leads.length >= 3);
  assert.ok(ready.data.leads.every((l) => l.ready));
  const found = await api('GET', '/api/outreach/recipients?search=label%20nine');
  assert.deepEqual(found.data.leads.map((l) => l.id), [leadIds.e]);
  const meta = await api('GET', '/api/outreach/meta');
  assert.equal(meta.data.sender.email, 'hello@humanstudios.co');
  assert.match(meta.data.opt_out, /unsubscribe/);
  assert.ok(meta.data.merge_tags.some((m) => m.key === 'business'));
});

test('Outreach: "Send to N leads" queues; the sender sends over SMTP one at a time, then reads the reply over IMAP', { skip }, async () => {
  let r = await api('POST', '/api/outreach/send', { ...PLAIN, subject: 'Re: quick one', lead_ids: [leadIds.e] });
  assert.equal(r.status, 400);
  assert.match(r.data.message, /Re:/);
  assert.equal((await api('POST', '/api/outreach/send', { ...PLAIN, lead_ids: [] })).status, 400);

  r = await api('POST', '/api/outreach/send', { ...PLAIN, lead_ids: [leadIds.e, leadIds.f, leadIds.a, leadIds.c, leadIds.d, 999999] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.queued, 1);
  const reasons = Object.fromEntries(r.data.skipped.map((x) => [x.reason, x.count]));
  assert.deepEqual(reasons, {
    'Site asks for no cold email': 1, 'Opted out': 1, 'No email': 1, 'Already queued or in a cadence': 1, 'Lead was deleted': 1,
  });
  assert.equal(r.data.follow_up.delay_days, 3);
  assert.ok(r.data.queue.finish?.date, 'says when the queue should be done');
  const camp = await mods.db.one('SELECT * FROM campaigns WHERE id = $1', [r.data.campaign_id]);
  assert.equal(camp.origin, 'outreach');
  assert.equal(camp.status, 'active');
  assert.equal(camp.format, 'plain');
  assert.equal(smtp.state.sent.length, 0, 'queued, not blasted');
  let h = (await api('GET', '/api/outreach/history?status=queued')).data;
  const queuedE = h.sends.find((x) => x.to_email === 'sarah@labelnine.com.au');
  assert.ok(queuedE && queuedE.status === 'queued' && queuedE.can_cancel);
  assert.equal(queuedE.subject, 'A thought for Label Nine', 'History shows the subject the lead will get, not the {{tags}}');

  assert.equal(await tick(), 'sent');
  assert.equal(smtp.state.sent.length, 1);
  const m = smtp.state.sent[0];
  assert.deepEqual(m.envelope, { from: 'hello@humanstudios.co', to: ['sarah@labelnine.com.au'] });
  assert.equal(m.parsed.from.value[0].address, 'hello@humanstudios.co');
  assert.equal(m.parsed.from.value[0].name, 'Alex at Human Studios');
  assert.equal(m.parsed.subject, 'A thought for Label Nine');
  assert.match(m.parsed.text, /^Hi Sarah,/);
  assert.match(m.parsed.text, /reply "unsubscribe"/);
  assert.equal(m.parsed.html, false, 'plain text only');
  assert.match(unfold(m, 'Content-Type'), /^text\/plain; charset=utf-8/i);
  assert.match(unfold(m, 'List-Unsubscribe'), /^<https:\/\/outreach\.example\.test\/u\/[^>]+>, <mailto:hello@humanstudios\.co\?subject=unsubscribe>$/);
  assert.equal(unfold(m, 'List-Unsubscribe-Post'), 'List-Unsubscribe=One-Click');

  const cl = await mods.db.one('SELECT * FROM campaign_leads WHERE campaign_id = $1', [r.data.campaign_id]);
  assert.equal(cl.status, 'in_progress');
  assert.equal(cl.last_rfc_message_id, m.parsed.messageId, 'the stored Message-ID is the one in the email');
  h = (await api('GET', '/api/outreach/history')).data;
  const rowE = h.sends.find((x) => x.id === cl.id);
  assert.equal(rowE.status, 'sent');
  assert.match(rowE.detail, /Follow-up/);

  // Sarah replies: the IMAP read stops her follow-up and marks the lead replied. Personal mail is ignored.
  imap.receive({
    from: 'Sarah <sarah@labelnine.com.au>', subject: 'Re: A thought for Label Nine',
    text: 'Love this. Thursday at 10?\n\nOn Fri, 11 Dec 2026 at 10:00, Alex <hello@humanstudios.co> wrote:\n> Hi Sarah,',
    inReplyTo: m.parsed.messageId, references: m.parsed.messageId,
  });
  imap.receive({ from: 'Friend <friend@example.com>', subject: 'Lunch?', text: 'Lunch Friday?' });
  const res = await mods.inbox.syncInbox();
  assert.ok(!res.error, res.error);
  assert.equal(res.counts.reply, 1);
  assert.equal((await mods.db.one('SELECT status FROM campaign_leads WHERE id = $1', [cl.id])).status, 'replied');
  assert.equal((await mods.db.one('SELECT status FROM leads WHERE id = $1', [leadIds.e])).status, 'replied');
  h = (await api('GET', '/api/outreach/history?status=replied')).data;
  assert.match(h.sends.find((x) => x.id === cl.id).detail, /Thursday at 10/);
  assert.equal(await mods.db.one(`SELECT 1 AS x FROM messages WHERE from_email = 'friend@example.com'`), null);
  assert.deepEqual((await mods.inbox.syncInbox()).counts, {}, 'each message is read once');
});

test('over SMTP too, an email whose answer gets lost is found in Sent instead of going twice', { skip }, async () => {
  smtp.state.onAccepted = (raw) => imap.fileSent(raw); // Gmail files a copy of what it takes in Sent
  try {
    const item = await queuedLead('Label Dropped', 'hello@labeldropped.com.au');
    const before = smtp.state.sent.length;
    smtp.state.dropNext = true;
    assert.equal(await tick(), 'send_failed');
    assert.equal(smtp.state.sent.length, before + 1);
    let cl = await itemNow(item.id);
    assert.ok(cl.send_attempt?.message_id);
    await mods.db.query('UPDATE campaign_leads SET next_send_at = NOW() WHERE id = $1', [item.id]);
    assert.equal(await tick(), 'sent');
    assert.equal(smtp.state.sent.length, before + 1, 'one copy');
    cl = await itemNow(item.id);
    assert.equal(cl.status, 'in_progress');
    assert.equal(cl.last_rfc_message_id, smtp.state.sent.at(-1).parsed.messageId);
    assert.equal((await outFor(item.id)).length, 1);

    // With Sent hidden from IMAP there's nowhere to look, so the email stops with a clear reason
    // rather than risk going twice.
    imap.box.showSent = false;
    const item2 = await queuedLead('Label Hidden', 'hello@labelhidden.com.au');
    smtp.state.dropNext = true;
    assert.equal(await tick(), 'send_failed');
    await mods.db.query('UPDATE campaign_leads SET next_send_at = NOW() WHERE id = $1', [item2.id]);
    assert.equal(await tick(), 'send_failed');
    const cl2 = await itemNow(item2.id);
    assert.equal(cl2.status, 'failed');
    assert.match(cl2.error, /Show in IMAP/);
    assert.equal(smtp.state.sent.length, before + 2, 'not sent a second time');
    await retire([item.id, item2.id]);
  } finally {
    imap.box.showSent = true;
    smtp.state.onAccepted = null;
    smtp.state.dropNext = false;
  }
});

test('two leads that share an email address never both get a first email', { skip }, async () => {
  // Two brands of one group, with the group's address (written differently) on both.
  const make = async (company, website, email) => {
    const r = await api('POST', '/api/leads', { company, email, website, vertical: 'fashion' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return r.data.lead;
  };
  await mods.db.query(`INSERT INTO mx_cache (domain, ok, detail) VALUES ('maisongroup.com.au', TRUE, 'test') ON CONFLICT (domain) DO UPDATE SET ok = TRUE`);
  const a = await make('Maison Group Atelier', 'https://maisongroupatelier.com.au', 'hello@maisongroup.com.au');
  const b = await make('Maison Group Bridal', 'https://maisongroupbridal.com.au', 'Hello@MaisonGroup.com.au');
  const items = [];
  const blockedFor = async (lead) => {
    const list = (await api('GET', `/api/outreach/recipients?show=all&include=${lead.id}`)).data.leads;
    return list.find((l) => l.id === lead.id).blocked;
  };
  try {
    let r = await api('POST', '/api/outreach/send', { ...PLAIN, lead_ids: [a.id] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.queued, 1);
    items.push((await mods.db.one('SELECT id FROM campaign_leads WHERE lead_id = $1', [a.id])).id);

    // While the group's address waits in the queue under one brand, the other can't be queued.
    assert.equal(await blockedFor(b), 'Same email as a lead that’s already queued or in a cadence');
    r = await api('POST', '/api/outreach/send', { ...PLAIN, lead_ids: [b.id] });
    assert.equal(r.status, 400);
    assert.deepEqual(r.data.skipped, [{ reason: 'Same email as a lead that’s already queued or in a cadence', count: 1 }]);

    // Once it has gone (and its follow-up is cancelled), the address rests for 30 days.
    const before = smtp.state.sent.length;
    assert.equal(await tick(), 'sent');
    assert.equal(smtp.state.sent.length, before + 1);
    assert.equal((await api('POST', `/api/outreach/history/${items[0]}/cancel`)).status, 200);
    assert.equal(await blockedFor(b), 'Same email as a lead emailed in the last 30 days');

    // One queued before this check existed is stopped just before it would go.
    const c = await api('POST', '/api/campaigns', { template: 'brands', name: 'Queued earlier' });
    assert.equal((await api('POST', `/api/campaigns/${c.data.campaign.id}/leads`, { lead_ids: [b.id] })).data.added, 1);
    assert.equal((await api('POST', `/api/campaigns/${c.data.campaign.id}/start`)).status, 200);
    const late = await mods.db.one('SELECT * FROM campaign_leads WHERE campaign_id = $1', [c.data.campaign.id]);
    items.push(late.id);
    assert.equal(await tick(), 'skipped');
    const lateNow = await itemNow(late.id);
    assert.equal(lateNow.status, 'skipped');
    assert.equal(lateNow.error, 'This address was already emailed in the last 30 days');
    assert.equal(smtp.state.sent.length, before + 1, 'the group got one first email');

    // A reply under one brand holds the other too.
    await mods.db.query(`UPDATE leads SET replied_at = NOW() WHERE id = $1`, [a.id]);
    assert.equal(await blockedFor(b), 'Same email as a lead that replied');
  } finally {
    await retire(items);
  }
});

test('Outreach: designed email is multipart and safe; follow-ups wait for a fresh inbox; cancel, preview and test send', { skip }, async () => {
  const design = {
    blocks: [
      { type: 'text', textType: 'h2', content: 'Hi {{name}}' },
      { type: 'text', content: 'A short note from Human Studios about <your> next campaign.' },
      { type: 'button', content: 'See recent work', url: 'https://humanstudios.co/work' },
    ],
  };
  let r = await api('POST', '/api/outreach/send', {
    mode: 'builder', subject: 'Ideas for {{business}}', lead_ids: [leadIds.g],
    builder: { ...design, blocks: [...design.blocks, { type: 'button', content: 'Bad link', url: 'javascript:alert(1)' }] },
  });
  assert.equal(r.status, 400);
  assert.match(r.data.message, /Bad link/);

  r = await api('POST', '/api/outreach/send', {
    mode: 'builder', subject: 'Ideas for {{business}}', builder: design, lead_ids: [leadIds.g],
    follow_up: { enabled: true, delay_days: 2, body: 'Hi {{first_name|there}},\n\nJust checking this reached you.\n\nAlex' },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.queued, 1);
  const before = smtp.state.sent.length;
  assert.equal(await tick(), 'sent');
  const m = smtp.state.sent[before];
  assert.deepEqual(m.envelope.to, ['studio@ateliersol.com.au']);
  assert.equal(m.parsed.subject, 'Ideas for Atelier Sol');
  assert.ok(m.parsed.html.includes('A short note from Human Studios about &lt;your&gt; next campaign.'));
  assert.ok(m.parsed.html.includes('href="https://humanstudios.co/work"'));
  assert.match(m.parsed.html, /href="https:\/\/outreach\.example\.test\/u\/[^"]+"/, 'unsubscribe link in the designed email');
  assert.ok(!/rawleads/i.test(m.parsed.html));
  assert.match(m.parsed.text, /See recent work: https:\/\/humanstudios\.co\/work/);
  assert.match(m.parsed.text, /unsubscribe/);

  // The follow-up is due, but the inbox hasn't been read for hours: it waits until it has.
  const cl = await mods.db.one('SELECT * FROM campaign_leads WHERE campaign_id = $1', [r.data.campaign_id]);
  await mods.db.query('UPDATE campaign_leads SET next_send_at = NOW() WHERE id = $1', [cl.id]);
  await mods.db.query(`UPDATE mail_account SET last_sync_at = NOW() - INTERVAL '5 hours'`);
  assert.equal(await tick(), 'idle');
  assert.equal((await api('GET', '/api/sending/status')).data.followUpsHeld, true);
  await mods.inbox.syncInbox();
  assert.equal(await tick(), 'sent');
  const f = smtp.state.sent.at(-1);
  assert.deepEqual(f.envelope.to, ['studio@ateliersol.com.au']);
  assert.equal(f.parsed.subject, 'Re: Ideas for Atelier Sol');
  assert.equal(f.parsed.inReplyTo, m.parsed.messageId);
  assert.equal(f.parsed.html, false, 'follow-ups are plain-text replies');
  assert.match(f.parsed.text, /wrote:\n> /);

  // Take a lead back out of the queue.
  r = await api('POST', '/api/outreach/send', { ...PLAIN, lead_ids: [leadIds.h] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const queued = (await api('GET', '/api/outreach/history?status=queued')).data.sends.find((x) => x.to_email === 'info@foldgoods.com.au');
  assert.equal((await api('POST', `/api/outreach/history/${queued.id}/cancel`)).status, 200);
  assert.equal((await api('POST', `/api/outreach/history/${queued.id}/cancel`)).status, 400);
  assert.equal(await tick(), 'idle');
  const q = (await api('GET', '/api/outreach/queue')).data;
  assert.equal(q.queued, 0);

  // Preview shows exactly what a lead would get, and flags a tag with no value.
  const p = await api('POST', '/api/outreach/preview', { mode: 'plain', subject: 'Hi {{business}}', body: 'Hello {{first_name}}', lead_id: leadIds.h });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  assert.deepEqual(p.data.missing, ['first_name']);
  assert.equal(p.data.subject, 'Hi Fold Goods');

  // Send Test Email: the same rendering, to any address, marked [TEST], not counted as outreach.
  r = await api('POST', '/api/outreach/send-test', { to_email: 'me@example.com', subject: 'A thought for {{business}}', rawMode: true, rawBody: 'Hi {{first_name|there}},\n\nTest body.' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const t = smtp.state.sent.at(-1);
  assert.deepEqual(t.envelope.to, ['me@example.com']);
  assert.equal(t.parsed.subject, '[TEST] A thought for Goldfield & Banks');
  assert.match(t.parsed.text, /^Hi there,/);
  const logged = await mods.db.one(`SELECT kind FROM messages WHERE to_email = 'me@example.com'`);
  assert.equal(logged.kind, 'test');

  // A rejected app password pauses sending with a reason that says where to fix it.
  r = await api('POST', '/api/outreach/send', { ...PLAIN, follow_up: { enabled: false }, lead_ids: [leadIds.h] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await mods.db.query(`UPDATE mail_account SET password_enc = $1`, [(await import('../src/crypto.js')).encrypt('revoked-password')]);
  await tick();
  const settings = await mods.settings.getSettings({ fresh: true });
  assert.equal(settings.sending.paused, true);
  assert.match(settings.sending.auto_paused_reason, /Outreach → Settings/);
  assert.equal((await mods.db.one('SELECT status FROM mail_account')).status, 'error');
  // Saving the right password again reconnects and lifts that pause.
  r = await api('POST', '/api/outreach/smtp', {
    smtp_host: '127.0.0.1', smtp_port: smtp.port, smtp_secure: 0, imap_host: '127.0.0.1', smtp_user: 'hello@humanstudios.co', smtp_pass: APP_PASSWORD,
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await mods.settings.getSettings({ fresh: true })).sending.paused, false);
  await mods.inbox.syncInbox();
  assert.equal(await tick(), 'sent');
  assert.deepEqual(smtp.state.sent.at(-1).envelope.to, ['info@foldgoods.com.au']);
});

test('reputation guards: SPF/DKIM hold, blocklist and opt-out pauses, two soft bounces, locked rules', { skip }, async () => {
  const { setState, getSettings } = mods.settings;
  const r0 = await api('POST', '/api/leads', { company: 'Guard House', email: 'hello@guardhouse.com.au', website: 'https://guardhouse.com.au', vertical: 'fashion' });
  assert.equal(r0.status, 201, JSON.stringify(r0.data));
  const guardLead = r0.data.lead.id;
  await mods.db.query(`INSERT INTO mx_cache (domain, ok, detail) VALUES ('guardhouse.com.au', TRUE, 'test') ON CONFLICT (domain) DO UPDATE SET ok = TRUE`);

  // Settings that can't be loosened: no-solicit stays on, the daily limit tops out at 100, and the
  // Reply-To has to be on humanstudios.co.
  let r = await api('PUT', '/api/settings', { compliance: { skip_no_solicit: false }, sending: { daily_cap: 500, warmup_start_cap: 500 } });
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.compliance.skip_no_solicit, true);
  assert.equal(r.data.settings.sending.daily_cap, 100);
  assert.equal(r.data.settings.sending.warmup_start_cap, 50);
  r = await api('PUT', '/api/settings', { sender: { reply_to: 'alex@gmail.com' } });
  assert.equal(r.status, 400);
  assert.match(r.data.message, /@humanstudios\.co/);
  r = await api('PUT', '/api/settings', { sender: { reply_to: 'studio@humanstudios.co' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.sender.reply_to, 'studio@humanstudios.co');

  // Every email has to say it's from Human Studios: with a bare signature, an email that doesn't is refused.
  await api('PUT', '/api/settings', { sender: { signature: 'Alex' } });
  const anonymous = { mode: 'plain', subject: 'A thought for {{business}}', body: 'Hi {{first_name|there}},\n\nA quick idea for your next campaign. Would next week suit for a coffee?\n\nAlex', follow_up: { enabled: false } };
  r = await api('POST', '/api/outreach/send', { ...anonymous, lead_ids: [guardLead] });
  assert.equal(r.status, 400);
  assert.match(r.data.message, /Human Studios/);
  await api('PUT', '/api/settings', { sender: { signature: mods.settings.DEFAULT_SETTINGS.sender.signature } });
  r = await api('POST', '/api/outreach/send', { ...PLAIN, lead_ids: [guardLead] });
  assert.equal(r.status, 200, JSON.stringify(r.data));

  // SPF missing: nothing goes out and the status says why. Fixed: the hold lifts by itself.
  await setState('sender:domain_auth', {
    domain: 'humanstudios.co', checkedAt: new Date().toISOString(), spf: 'fail', dkim: 'pass',
    hold: mods.guards.authHoldFrom({ domain: 'humanstudios.co', checks: [{ key: 'spf', label: 'SPF', status: 'fail', message: 'No SPF record' }] }),
  });
  const before = smtp.state.sent.length;
  assert.equal(await tick(), 'auth_hold');
  assert.equal(smtp.state.sent.length, before);
  const held = (await api('GET', '/api/sending/status')).data;
  assert.match(held.authHold.reason, /^On hold until SPF is set up for humanstudios\.co/);

  // On the Spamhaus blocklist: sending pauses, and stays paused until a check finds it clear.
  await passingDnsChecks();
  await setState('sender:blocklist', { domain: 'humanstudios.co', checkedAt: new Date().toISOString(), status: 'listed', code: '127.0.1.2', detail: 'listed as a spam domain', via: 'public' });
  assert.equal(await tick(), 'blocklist_pause');
  let settings = await getSettings({ fresh: true });
  assert.equal(settings.sending.paused, true);
  assert.match(settings.sending.auto_paused_reason, /Spamhaus domain blocklist \(listed as a spam domain\)/);
  await api('POST', '/api/sending/resume');
  assert.equal(await tick(), 'blocklist_pause', 'still listed: paused again');
  await passingDnsChecks();
  await api('POST', '/api/sending/resume');
  assert.equal(await tick(), 'sent');
  const m = smtp.state.sent.at(-1);
  assert.deepEqual(m.envelope.to, ['hello@guardhouse.com.au']);
  assert.equal(m.parsed.replyTo.value[0].address, 'studio@humanstudios.co');
  await api('PUT', '/api/settings', { sender: { reply_to: '' } });

  // Mailbox full twice in a month: the follow-up waits after the first, and the second stops all email to it.
  const delay = (n) => ({
    from: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>', subject: 'Delivery Status Notification (Delay)',
    text: `Message ${n} to hello@guardhouse.com.au is delayed. The recipient mailbox is full. Gmail will retry for 46 more hours.`,
  });
  const clBefore = await mods.db.one('SELECT * FROM campaign_leads WHERE lead_id = $1', [guardLead]);
  imap.receive(delay(1));
  let res = await mods.inbox.syncInbox();
  assert.deepEqual(res.counts, { soft_bounce: 1 });
  let cl = await mods.db.one('SELECT * FROM campaign_leads WHERE lead_id = $1', [guardLead]);
  assert.equal(cl.status, 'in_progress');
  assert.ok(new Date(cl.next_send_at) >= new Date(Math.max(new Date(clBefore.next_send_at), Date.now() + 3.9 * 86400000)), 'the follow-up waits a few days');
  imap.receive(delay(2));
  res = await mods.inbox.syncInbox();
  assert.deepEqual(res.counts, { soft_bounce: 1 });
  cl = await mods.db.one('SELECT * FROM campaign_leads WHERE lead_id = $1', [guardLead]);
  assert.equal(cl.status, 'bounced');
  const sup = await mods.db.one(`SELECT reason FROM suppressions WHERE email = 'hello@guardhouse.com.au'`);
  assert.equal(sup.reason, 'soft_bounced');
  const rec = (await api('GET', '/api/outreach/recipients?show=all&search=guard%20house')).data.leads[0];
  assert.equal(rec.blocked, 'Email bounces');

  // Opt-outs and "not interested" replies: 3 out of 20 emails pauses sending. After resuming, the
  // count starts again from the pause instead of pausing straight away.
  await setState('sender:guard_reset_at', new Date(Date.now() - 1000).toISOString());
  await mods.db.query(`INSERT INTO messages (direction, kind, to_email, from_email, subject)
    SELECT 'out', 'campaign', 'p' || g || '@guard.test', 'hello@humanstudios.co', 'Guard' FROM generate_series(1, 20) g`);
  await mods.db.query(`INSERT INTO suppressions (email, reason, source) VALUES ('p1@guard.test', 'unsubscribed', 'one_click'), ('p2@guard.test', 'not_interested', 'reply')`);
  assert.equal(await mods.guards.complaintGuard(await getSettings({ fresh: true })), false, 'two opt-outs are normal');
  await mods.db.query(`INSERT INTO suppressions (email, reason, source) VALUES ('p3@guard.test', 'unsubscribed', 'reply')`);
  assert.equal(await mods.guards.complaintGuard(await getSettings({ fresh: true })), true);
  settings = await getSettings({ fresh: true });
  assert.equal(settings.sending.paused, true);
  assert.match(settings.sending.auto_paused_reason, /^Paused automatically: 3 people opted out or replied “not interested” to the last 2\d emails/);
  await api('POST', '/api/sending/resume');
  assert.equal(await mods.guards.complaintGuard(await getSettings({ fresh: true })), false, 'counting starts again from the pause');
  assert.equal(await mods.guards.bounceGuard(await getSettings({ fresh: true })), false);
  await mods.db.query(`DELETE FROM messages WHERE to_email LIKE '%@guard.test'`);
  await mods.db.query(`DELETE FROM suppressions WHERE email LIKE '%@guard.test'`);
});

test('settings saved before the 3% bounce limit move to it once', { skip }, async () => {
  const { DEFAULT_SETTINGS, migrateSettings, getSettings, setState } = mods.settings;
  assert.equal(DEFAULT_SETTINGS.sending.bounce_pause_rate, 0.03);
  await mods.db.query(`UPDATE settings SET value = jsonb_set(value, '{bounce_pause_rate}', '0.05'::jsonb) WHERE key = 'sending'`);
  await setState('settings_migrations', []);
  await migrateSettings();
  assert.equal((await getSettings({ fresh: true })).sending.bounce_pause_rate, 0.03);
  // Chosen again afterwards: left alone.
  await api('PUT', '/api/settings', { sending: { bounce_pause_rate: 0.05 } });
  await migrateSettings();
  assert.equal((await getSettings({ fresh: true })).sending.bounce_pause_rate, 0.05);
});

test('the emails’ booking link moves from cal.com to the booking page once, when Google Calendar works', { skip }, async () => {
  const { DEFAULT_SETTINGS, CAL_BOOKING_URL, BOOKING_PAGE_URL, useBookingPageLink, getSettings, updateSettings } = mods.settings;
  const { query, one } = mods.db;
  const saved = async () => (await getSettings({ fresh: true })).sender.booking_url;
  const notYet = () => query(`DELETE FROM settings WHERE key = 'state:booking_page_link'`);
  for (const link of [CAL_BOOKING_URL, `${CAL_BOOKING_URL}/`, 'http://www.cal.com/Human.Studios/initial-consultation']) {
    await notYet();
    await updateSettings({ sender: { booking_url: link } });
    assert.equal(await useBookingPageLink(), true, link);
    assert.equal(await saved(), BOOKING_PAGE_URL, link);
  }
  // Once only: a cal.com link chosen afterwards is left alone.
  await updateSettings({ sender: { booking_url: CAL_BOOKING_URL } });
  assert.equal(await useBookingPageLink(), false);
  assert.equal(await saved(), CAL_BOOKING_URL);
  // Another link someone chose is theirs, and an empty one (no booking line) stays empty.
  for (const link of ['https://calendly.com/human-studios', `${CAL_BOOKING_URL}?month=2026-12`, '']) {
    await notYet();
    await updateSettings({ sender: { booking_url: link } });
    assert.equal(await useBookingPageLink(), false, link);
    assert.equal(await saved(), link);
  }
  // The default moves too, from saved sender settings without a booking link (the rest of them stay)
  // and with no sender settings saved at all.
  await notYet();
  await updateSettings({ sender: { booking_url: CAL_BOOKING_URL, signature: 'HUMAN STUDIOS\nWEB. www.humanstudios.co' } });
  const before = (await one(`SELECT value FROM settings WHERE key = 'sender'`)).value;
  await query(`UPDATE settings SET value = value - 'booking_url' WHERE key = 'sender'`);
  assert.equal(await saved(), DEFAULT_SETTINGS.sender.booking_url);
  assert.equal(await useBookingPageLink(), true);
  assert.deepEqual([await saved(), (await getSettings({ fresh: true })).sender.signature], [BOOKING_PAGE_URL, 'HUMAN STUDIOS\nWEB. www.humanstudios.co']);
  await notYet();
  await query(`DELETE FROM settings WHERE key = 'sender'`);
  assert.equal(await useBookingPageLink(), true);
  assert.deepEqual((await one(`SELECT value FROM settings WHERE key = 'sender'`)).value, { booking_url: BOOKING_PAGE_URL });
  // Back as it was, for the tests after this one (connecting Google Calendar moves it again).
  await notYet();
  await query(`UPDATE settings SET value = $1::jsonb WHERE key = 'sender'`, [JSON.stringify({ ...before, booking_url: CAL_BOOKING_URL })]);
  await getSettings({ fresh: true });
});

test('saved emails stop ending with the sender’s first name; an unchanged signature takes the new layout', { skip }, async () => {
  const { DEFAULT_SETTINGS, moveToSignatureLayout, getSettings, updateSettings } = mods.settings;
  const { query, one } = mods.db;
  const OLD = 'Human Studios\nCreative & brand studio, Sydney\nhumanstudios.co';
  const tpl = await one(
    `INSERT INTO outreach_templates (name, subject, body, builder_json) VALUES ('Old sign-off', 'Hi', $1, $2) RETURNING id`,
    ['Hi {{first_name|there}},\n\nA thought.\n\nBest,\n{{sender_first_name|The Human Studios team}}',
      JSON.stringify({ rawMode: true, rawBody: 'Hi,\n\nBest,\n{{sender_first_name}}', blocks: [{ type: 'text', content: 'Kind regards,\n{{sender_first_name}}' }] })],
  );
  const camp = await one(`INSERT INTO campaigns (name, origin) VALUES ('Old sign-off', 'cadence') RETURNING id`);
  const step = await one(
    `INSERT INTO campaign_steps (campaign_id, step_order, body_text) VALUES ($1, 2, $2) RETURNING id`,
    [camp.id, 'Hi,\n\nFollowing up.\n\n{{sender_first_name|The Human Studios team}}'],
  );
  await query(`INSERT INTO step_variants (step_id, label, body_text) VALUES ($1, 'B', $2)`, [step.id, 'Hi,\n\nBest,\n{{sender_first_name}}']);
  await updateSettings({ sender: { signature: OLD } });

  await moveToSignatureLayout();
  const t = await one('SELECT body, builder_json FROM outreach_templates WHERE id = $1', [tpl.id]);
  assert.equal(t.body, 'Hi {{first_name|there}},\n\nA thought.\n\nBest,');
  assert.equal(t.builder_json.rawBody, 'Hi,\n\nBest,');
  assert.equal(t.builder_json.blocks[0].content, 'Kind regards,');
  assert.equal((await one('SELECT body_text FROM campaign_steps WHERE id = $1', [step.id])).body_text, 'Hi,\n\nFollowing up.');
  assert.equal((await one('SELECT body_text FROM step_variants WHERE step_id = $1', [step.id])).body_text, 'Hi,\n\nBest,');
  assert.equal((await getSettings({ fresh: true })).sender.signature, DEFAULT_SETTINGS.sender.signature);

  // A signature someone wrote is theirs: left alone.
  await updateSettings({ sender: { signature: 'ALEX MORGAN\nEMAIL. hello@humanstudios.co\n\nhuman studios' } });
  await moveToSignatureLayout();
  assert.equal((await getSettings({ fresh: true })).sender.signature, 'ALEX MORGAN\nEMAIL. hello@humanstudios.co\n\nhuman studios');

  await query('DELETE FROM outreach_templates WHERE id = $1', [tpl.id]);
  await query('DELETE FROM campaigns WHERE id = $1', [camp.id]);
  await updateSettings({ sender: { signature: DEFAULT_SETTINGS.sender.signature } });
});

after(async () => {
  await smtp?.close();
});

test('reputation: Postmaster Tools, careful mode, the 0.08% pause, complaint replies and the pop-up', { skip }, async () => {
  const { setState, getSettings } = mods.settings;
  const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  // A clean slate: nothing left in the queue from earlier tests, and the signs counted from now.
  await mods.db.query(`UPDATE campaign_leads SET status = 'cancelled' WHERE status IN ('pending', 'in_progress')`);
  await setState('sender:guard_reset_at', new Date(Date.now() - 1000).toISOString());
  await api('POST', '/api/sending/resume');
  await passingDnsChecks();
  await api('POST', '/api/gmail/client', { client_id: mock.state.clientId, client_secret: mock.state.clientSecret });

  // Not connected yet: the page still has 90 days to draw, and the brakes' thresholds.
  let rep = (await api('GET', '/api/reputation')).data;
  assert.equal(rep.postmaster.connected, false);
  assert.equal(rep.postmaster.clientConfigured, true);
  assert.equal(rep.series.length, 90);
  assert.deepEqual(rep.thresholds, { careful: 0.0005, pause: 0.0008, limit: 0.001, never: 0.003 });
  assert.equal(rep.latest, null);

  // Connecting asks Google only for read-only Postmaster Tools access, through the same callback as Gmail.
  const connect = async (code) => {
    const c = await api('POST', '/api/reputation/postmaster/connect');
    assert.equal(c.status, 200, JSON.stringify(c.data));
    const url = new URL(c.data.url);
    assert.match(url.searchParams.get('scope'), /postmaster\.traffic\.readonly/);
    assert.doesNotMatch(url.searchParams.get('scope'), /gmail/);
    assert.equal(url.searchParams.get('redirect_uri'), 'https://outreach.example.test/api/gmail/oauth/callback');
    const cb = await api('GET', `/api/gmail/oauth/callback?${new URLSearchParams({ state: url.searchParams.get('state'), code })}`);
    assert.equal(cb.status, 302);
    return new URL(cb.headers.get('location'), 'https://x');
  };
  let loc = await connect('pm-no-scope');
  assert.equal(loc.pathname, '/reputation');
  assert.equal(loc.searchParams.get('postmaster'), 'error');
  mock.state.postmaster.stats = [
    { metric: 'spam', date: day(4), value: 0.0001 }, { metric: 'spf', date: day(4), value: 1 }, { metric: 'dkim', date: day(4), value: 1 }, { metric: 'dmarc', date: day(4), value: 0.98 },
    { metric: 'spam', date: day(3), value: 0.0002 }, { metric: 'spf', date: day(3), value: 1 }, { metric: 'dkim', date: day(3), value: 1 },
  ];
  mock.state.postmaster.compliance = { complianceData: { rowData: [
    { requirement: 'SPF', status: { status: 'COMPLIANT' } }, { requirement: 'DMARC_POLICY', status: { status: 'NEEDS_WORK' } },
  ] } };
  loc = await connect('pm-code');
  assert.equal(loc.searchParams.get('postmaster'), 'connected', loc.toString());
  assert.equal(loc.searchParams.get('email'), 'hello@humanstudios.co');
  rep = (await api('GET', '/api/reputation')).data;
  assert.equal(rep.postmaster.connected, true);
  assert.equal(rep.postmaster.email, 'hello@humanstudios.co');
  assert.equal(rep.latest.date, day(3));
  assert.equal(rep.latest.spam, 0.0002);
  assert.equal(rep.latest.level, 'ok');
  assert.equal(rep.series.find((d) => d.date === day(4)).dmarc, 0.98);
  assert.equal(rep.postmaster.sync.compliance.rows[1].status, 'NEEDS_WORK');
  assert.ok(!rep.careful.reasons.some((x) => x.key === 'google'));
  const account = await mods.db.one(`SELECT value FROM settings WHERE key = 'state:postmaster_account'`);
  assert.ok(!JSON.stringify(account.value).includes('rt-pm'), 'the refresh token is encrypted at rest');

  // Google sends percentages: the authentication rates (near 100) give it away, so 0.06 means 0.06%.
  // That's over the careful level: sending slows down but doesn't pause, and the pop-up appears.
  mock.state.postmaster.stats = [
    { metric: 'spam', date: day(4), value: 0.01 }, { metric: 'spf', date: day(4), value: 100 },
    { metric: 'spam', date: day(3), value: 0.02 }, { metric: 'spf', date: day(3), value: 100 },
    { metric: 'spam', date: day(2), value: 0.06 }, { metric: 'spf', date: day(2), value: 100 }, { metric: 'dkim', date: day(2), value: 99.5 },
  ];
  rep = (await api('POST', '/api/reputation/postmaster/sync')).data;
  assert.equal(rep.postmaster.sync.scale, 'percent');
  assert.equal(rep.latest.date, day(2));
  assert.ok(Math.abs(rep.latest.spam - 0.0006) < 1e-12);
  assert.equal(rep.latest.level, 'watch');
  assert.equal(rep.careful.on, true);
  assert.ok(rep.careful.reasons.some((x) => x.key === 'google'));
  assert.equal((await getSettings({ fresh: true })).sending.paused, false, '0.06% slows sending down but doesn’t pause it');
  let nav = (await api('GET', '/api/nav')).data;
  assert.equal(nav.reputationAlert.key, `google:watch:${day(2)}`);
  assert.equal(nav.reputationAlert.title, 'Spam rate is rising');
  assert.match(nav.reputationAlert.message, /0\.06% of the email Gmail users got from humanstudios\.co/);
  assert.equal(nav.sender.careful.on, true);
  await api('POST', '/api/reputation/alert/dismiss', { key: nav.reputationAlert.key });
  nav = (await api('GET', '/api/nav')).data;
  assert.equal(nav.reputationAlert, null, 'dismissed until something changes');

  // Careful mode: half the usual daily limit, and first emails only where the email carries the lead's personal line.
  let status = (await api('GET', '/api/sending/status')).data;
  assert.equal(status.dailyCapReason, 'careful');
  assert.equal(status.dailyCap, Math.floor(status.usualDailyCap / 2));
  const lead = async (company, domain, personal) => {
    const r = await api('POST', '/api/leads', { company, email: `hello@${domain}`, website: `https://${domain}`, vertical: 'fashion' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    await mods.db.query(`INSERT INTO mx_cache (domain, ok, detail) VALUES ($1, TRUE, 'test') ON CONFLICT (domain) DO UPDATE SET ok = TRUE`, [domain]);
    if (personal) assert.equal((await api('PATCH', `/api/leads/${r.data.lead.id}`, { personal_line: personal })).status, 200);
    return r.data.lead.id;
  };
  const personalLead = await lead('Careful Atelier', 'carefulatelier.com.au', 'Loved the linen edit in your latest lookbook.');
  const plainLead = await lead('Careful Label', 'carefullabel.com.au', null);
  const PERSONAL = {
    ...PLAIN,
    body: 'Hi {{first_name|there}},\n\n{{personal_line|I have been following your recent work.}}\n\nI run Human Studios, a creative studio here in Sydney, and had an idea for {{business}} I would love to show you over a coffee.\n\nWould next week suit?\n\n{{sender_first_name|Alex}}',
    follow_up: { enabled: false },
  };
  let r = await api('POST', '/api/outreach/send', { ...PERSONAL, lead_ids: [personalLead, plainLead] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.warnings.some((w) => /^Careful mode is on.*1 of these 2 can go now/.test(w)), JSON.stringify(r.data.warnings));
  const sentBefore = smtp.state.sent.length;
  assert.equal(await tick(), 'sent');
  assert.deepEqual(smtp.state.sent.at(-1).envelope.to, ['hello@carefulatelier.com.au']);
  assert.equal(await tick(), 'idle', 'the email without a personal line waits');
  assert.equal(smtp.state.sent.length, sentBefore + 1);
  status = (await api('GET', '/api/sending/status')).data;
  assert.equal(status.careful.heldFirstEmails, 1);

  // 0.09% on a newer day: sending pauses before it reaches 0.1%, once for that day's number.
  mock.state.postmaster.stats.push({ metric: 'spam', date: day(1), value: 0.09 }, { metric: 'spf', date: day(1), value: 100 });
  rep = (await api('POST', '/api/reputation/postmaster/sync')).data;
  let settings = await getSettings({ fresh: true });
  assert.equal(settings.sending.paused, true);
  assert.match(settings.sending.auto_paused_reason, /^Paused automatically: Google Postmaster Tools says 0\.09% of the email Gmail users got from humanstudios\.co/);
  nav = (await api('GET', '/api/nav')).data;
  assert.equal(nav.reputationAlert.level, 'near');
  assert.equal(nav.reputationAlert.title, 'Spam rate is close to 0.1%');
  assert.match(nav.reputationAlert.message, /sending is paused/);
  await api('POST', '/api/sending/resume');
  assert.notEqual(await tick(), 'spam_rate_pause', 'resuming sticks for the same day’s number');
  assert.equal((await getSettings({ fresh: true })).sending.paused, false);

  // A reply calling the email spam: never emailed again, careful mode, and listed on the page.
  imap.receive({ from: 'Careful Atelier <hello@carefulatelier.com.au>', subject: 'Re: A thought for Careful Atelier', text: 'How did you get my email address? I never signed up for this.' });
  const res = await mods.inbox.syncInbox();
  assert.deepEqual(res.counts, { complaint: 1 });
  assert.equal((await mods.db.one(`SELECT reason FROM suppressions WHERE email = 'hello@carefulatelier.com.au'`)).reason, 'complained');
  assert.equal((await mods.db.one('SELECT status FROM leads WHERE id = $1', [personalLead])).status, 'unsubscribed');
  rep = (await api('GET', '/api/reputation')).data;
  assert.equal(rep.complaints.length, 1);
  assert.equal(rep.signals.complaints, 1);
  assert.ok(rep.careful.reasons.some((x) => x.key === 'complaints'));
  // Not really a complaint: it goes back to being an ordinary reply, and the address comes off the list.
  rep = (await api('POST', `/api/reputation/complaints/${rep.complaints[0].id}/not-complaint`)).data;
  assert.equal(rep.complaints.length, 0);
  assert.equal(await mods.db.one(`SELECT 1 AS x FROM suppressions WHERE email = 'hello@carefulatelier.com.au'`), null);
  assert.equal((await mods.db.one('SELECT status FROM leads WHERE id = $1', [personalLead])).status, 'replied');

  // Two people calling it spam in a week: sending pauses.
  await mods.db.query(`INSERT INTO messages (direction, kind, from_email, to_email, subject, snippet) VALUES
    ('in', 'complaint', 'a@complain.test', 'hello@humanstudios.co', 'Re: x', 'this is spam'),
    ('in', 'complaint', 'b@complain.test', 'hello@humanstudios.co', 'Re: x', 'stop spamming me')`);
  assert.equal(await tick(), 'complaint_reply_pause');
  settings = await getSettings({ fresh: true });
  assert.match(settings.sending.auto_paused_reason, /^Paused automatically: 2 people replied this week calling the email spam/);
  // A one-off email to a lead is held by the same pause.
  r = await api('POST', `/api/leads/${plainLead}/send`, { subject: 'Hello', body_text: 'Hi, a quick note from Human Studios.' });
  assert.equal(r.status, 400);

  // Disconnecting revokes Google's permission.
  rep = (await api('POST', '/api/reputation/postmaster/disconnect')).data;
  assert.equal(rep.postmaster.connected, false);
  assert.ok(mock.state.revoked.includes('rt-pm'));

  await mods.db.query(`DELETE FROM messages WHERE kind = 'complaint'`);
  await mods.db.query('DELETE FROM postmaster_stats');
  await setState('reputation:google_pause_date', null);
  await setState('reputation:alert_dismissed', null);
  await mods.db.query(`UPDATE campaign_leads SET status = 'cancelled' WHERE status IN ('pending', 'in_progress')`);
  await api('POST', '/api/sending/resume');
});

test('Sydney business directory: built from the open map data, fresh places for every search', { skip }, async () => {
  const dir = await import('../src/scraper/directory.js');
  // The server starts the download on its own; a search that starts meanwhile says it's waiting for it.
  const warm = await dir.ensureDirectory({ wait: false, log: () => {} });
  assert.equal(warm.building, true);
  const waitLog = [];
  const built = await dir.ensureDirectory({ wait: true, log: (m) => waitLog.push(m) });
  assert.equal(built.ready, true, JSON.stringify(built));
  assert.ok(waitLog.some((m) => /Waiting for the Sydney business directory/.test(m)), JSON.stringify(waitLog));
  assert.equal(built.release, s3.latest, 'the newest numbered release, not a beta');
  const rows = Object.fromEntries((await mods.db.query('SELECT * FROM place_index')).rows.map((r) => [r.domain, r]));
  // Closed, social-only, mass-market, off-sector and out-of-Sydney places are left out, and so are
  // bottle-shop chains (Wine & spirits is wine bars, wineries, distilleries and merchants only).
  assert.deepEqual(Object.keys(rows).sort(), [
    'harbourtestjewellery.com.au', 'kimonotesthouse.com.au', 'maisontestatelier.com.au', 'testcandlestudio.com.au',
    'testchainstore.com.au', 'testmuseum.org.au', 'testsurfco.com.au', 'testwinemerchants.com.au', 'zimmermann.com',
  ]);
  assert.deepEqual(rows['testwinemerchants.com.au'].verticals, ['wine']);
  assert.equal(rows['maisontestatelier.com.au'].website, 'https://www.maisontestatelier.com.au/');
  assert.equal(rows['maisontestatelier.com.au'].suburb, 'Paddington');
  assert.deepEqual(rows['testcandlestudio.com.au'].verticals.sort(), ['fragrance', 'luxury']);
  assert.equal(rows['testchainstore.com.au'].locations, 7);
  assert.equal(rows['testchainstore.com.au'].chain, true);
  assert.equal(rows['zimmermann.com'].chain, false);
  // Only the Sydney row groups were downloaded: the Melbourne-only file was skipped after its footer.
  const fetchedBefore = s3.state.rangeRequests;
  assert.equal((await dir.ensureDirectory({ log: () => {} })).ready, true);
  assert.equal(s3.state.rangeRequests, fetchedBefore, 'a ready directory is not downloaded again');

  const opts = await api('GET', '/api/scrape/options');
  assert.equal(opts.data.directory.count, 9);
  assert.equal(opts.data.maxTarget, 500);
  assert.ok(opts.data.sources.find((s) => s.key === 'overture' && s.available && s.defaultOn));

  // Best first (the luxury house, then the designer label), chains last; leads you have are skipped.
  const { candidates, skipped } = await dir.directoryCandidates(
    { verticals: ['fashion'], areas: [], lead_types: [] },
    { exclude: (d) => (d === 'kimonotesthouse.com.au' ? 'duplicate' : null) },
  );
  // (A chain is listed under its location nearest the CBD.)
  assert.deepEqual(candidates.map((c) => c.name), ['Zimmermann', 'Maison Test Atelier', 'Test Chain Store 5']);
  assert.deepEqual(skipped, { duplicate: 1 });
  const c = candidates[1];
  assert.equal(c.source, 'overture');
  assert.equal(c.vertical, 'fashion');
  assert.equal(c.maps.inSydney, true);
  assert.equal(c.maps.category, 'Designer clothing label');
  assert.ok(candidates[0].priority > c.priority && c.priority > candidates[2].priority);
  const beaches = await dir.directoryCandidates({ verticals: ['outdoor', 'fashion'], areas: ['northern_beaches'] });
  assert.deepEqual(beaches.candidates.map((x) => x.name), ['Test Surf Co']);

  // A search crawls the directory's places (unreachable here), then the next search skips them.
  await mods.db.query(`UPDATE place_index SET website = 'http://' || replace(domain, '.', '-') || '.invalid/'`);
  const { runScrapeJob } = await import('../src/scraper/pipeline.js');
  const newJob = () => mods.db.one(`INSERT INTO scrape_jobs (verticals, sources, target_count, min_score, status) VALUES ('{fashion}', '{overture}', 5, 40, 'running') RETURNING *`);
  const first = await runScrapeJob(await newJob());
  assert.equal(first.status, 'done');
  assert.equal(first.crawled, 4);
  assert.equal(first.qualified, 0);
  const j1 = await mods.db.one('SELECT * FROM scrape_jobs ORDER BY id DESC LIMIT 1');
  assert.equal(j1.source_stats.overture.found, 4);
  assert.equal(j1.source_stats.overture.checked, 4);
  assert.equal(j1.reject_stats.unreachable, 4);
  assert.ok(j1.log.some((l) => /Sydney business directory: 4 places to check/.test(l.msg)), JSON.stringify(j1.log));
  assert.match(j1.stage, /no more places to check/);

  const second = await runScrapeJob(await newJob());
  assert.equal(second.crawled, 0, 'recently checked sites are not crawled again');
  const j2 = await mods.db.one('SELECT * FROM scrape_jobs ORDER BY id DESC LIMIT 1');
  assert.equal(j2.reject_stats.seen_recently, 4);
  assert.ok(j2.log.some((l) => /4 were checked recently/.test(l.msg)), JSON.stringify(j2.log));

  // Refreshes happen only when due, only while no search is queued or running (small plans can't
  // spare the memory mid-search), and only download a newer release.
  const { getState, setState } = await import('../src/settings.js');
  const quiet = { log: () => {} };
  assert.equal(await dir.refreshWhenIdle(quiet), 'fresh');
  const current = await getState('place_index');
  await setState('place_index', { ...current, release: '2026-01-07.0', checked_at: '2026-01-08T00:00:00Z' });
  const before = s3.state.rangeRequests;
  const busy = await newJob();
  assert.equal(await dir.refreshWhenIdle(quiet), 'search_running');
  assert.equal((await dir.ensureDirectory(quiet)).ready, true, 'a search uses the directory it has');
  assert.equal(s3.state.rangeRequests, before, 'nothing is downloaded while a search runs');
  await mods.db.query(`UPDATE scrape_jobs SET status = 'done' WHERE id = $1`, [busy.id]);
  assert.equal(await dir.refreshWhenIdle(quiet), 'checked');
  assert.ok(s3.state.rangeRequests > before, 'the newer release was downloaded');
  const refreshed = await getState('place_index');
  assert.equal(refreshed.release, s3.latest);
  assert.equal(await dir.refreshWhenIdle(quiet), 'fresh');
  // Due again, but Overture has nothing newer: only the check is recorded.
  await setState('place_index', { ...refreshed, checked_at: '2026-01-08T00:00:00Z' });
  const after = s3.state.rangeRequests;
  assert.equal(await dir.refreshWhenIdle(quiet), 'checked');
  assert.equal(s3.state.rangeRequests, after, 'the same release is not downloaded again');
  assert.ok(new Date((await getState('place_index')).checked_at) > new Date('2026-12-01'), 'the check is recorded');

  // A directory built before the sectors changed is rebuilt once, even with no newer release.
  await setState('place_index', { ...(await getState('place_index')), map_version: 1 });
  assert.equal((await dir.directoryStatus()).current, false);
  const beforeUpdate = s3.state.rangeRequests;
  assert.equal(await dir.refreshWhenIdle(quiet), 'updated');
  assert.ok(s3.state.rangeRequests > beforeUpdate, 'downloaded again with the new sectors');
  assert.equal((await dir.directoryStatus()).current, true);
  assert.equal(await dir.refreshWhenIdle(quiet), 'fresh');
});

test('Find: the newer sectors, venues and “Only brands due for a refresh”', { skip }, async () => {
  const opts = await api('GET', '/api/scrape/options');
  const sectors = opts.data.verticals.map((v) => v.key);
  for (const k of ['furniture', 'art', 'wine', 'auto', 'leather', 'yachting', 'hotels', 'clubs']) assert.ok(sectors.includes(k), k);
  assert.equal(opts.data.verticals.find((v) => v.key === 'wine').label, 'Wine & spirits');
  assert.ok(opts.data.leadTypes.find((t) => t.key === 'venue'));
  assert.equal(opts.data.defaults.refresh_only, false);
  assert.match(opts.data.rejectLabels.no_refresh_sign, /refresh/);

  // The switch is saved with the search (and kept by "run again" and by schedules).
  const created = await api('POST', '/api/scrape-jobs', { verticals: ['hotels', 'wine'], refresh_only: true, target_count: 5, sources: ['starter'] });
  assert.equal(created.status, 201);
  assert.equal(created.data.job.refresh_only, true);
  await api('POST', `/api/scrape-jobs/${created.data.job.id}/cancel`);
  const rerun = await api('POST', `/api/scrape-jobs/${created.data.job.id}/rerun`);
  assert.equal(rerun.data.job.refresh_only, true);
  await api('POST', `/api/scrape-jobs/${rerun.data.job.id}/cancel`);
  const list = await api('GET', '/api/scrape-jobs');
  assert.equal(list.data.jobs.find((j) => j.id === created.data.job.id).refresh_only, true);
  const plain = await api('POST', '/api/scrape-jobs', { verticals: ['art'], target_count: 5, sources: ['starter'] });
  assert.equal(plain.data.job.refresh_only, false);
  await api('POST', `/api/scrape-jobs/${plain.data.job.id}/cancel`);

  // The signs are kept on each lead: shown, filterable and exported.
  const { insertLead } = await import('../src/scraper/evaluate.js');
  const signs = [{ key: 'old_copyright', label: 'Copyright line last updated 2019' }, { key: 'not_mobile', label: 'Website isn’t built for phones' }];
  const id = await insertLead(mods.db, {
    company: 'The Test Hotel Due', domain: 'thetesthoteldue.com.au', website_url: 'https://thetesthoteldue.com.au/', vertical: 'hotels',
    lead_type: 'venue', email: 'hello@thetesthoteldue.com.au', quality_score: 60, why_now: signs, source: 'overture',
  });
  assert.ok(id);
  const one = await api('GET', `/api/leads/${id}`);
  assert.deepEqual(one.data.lead.why_now, signs);
  const due = await api('GET', '/api/leads?why_now=true&page_size=500');
  assert.ok(due.data.rows.some((l) => l.id === id));
  assert.ok(due.data.rows.every((l) => l.why_now.length > 0));
  const csv = await api('GET', '/api/leads/export.csv?why_now=true');
  assert.match(csv.data, /Copyright line last updated 2019; Website isn’t built for phones/);
  await mods.db.query('DELETE FROM leads WHERE id = $1', [id]);
});

test('timing: older leads get their “why now” points once, and the Overview shows the sectors in season', { skip }, async () => {
  await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' });
  const { insertLead } = await import('../src/scraper/evaluate.js');
  const { migrateSettings, getState, setState, DEFAULT_SETTINGS } = mods.settings;
  const base = { vertical: 'fragrance', lead_type: 'indie_brand', source: 'overture', signals: ['+20 has a published email'] };
  const due = await insertLead(mods.db, {
    ...base, company: 'Timing Test Due', domain: 'timingtestdue.com.au', website_url: 'https://timingtestdue.com.au/', email: 'hello@timingtestdue.com.au',
    quality_score: 60, why_now: [{ key: 'old_copyright', label: 'Copyright line last updated 2019' }, { key: 'new_location', label: 'Opening a new location' }],
  });
  const plain = await insertLead(mods.db, {
    ...base, company: 'Timing Test Plain', domain: 'timingtestplain.com.au', website_url: 'https://timingtestplain.com.au/', email: 'hello@timingtestplain.com.au',
    quality_score: 55, why_now: [],
  });
  const lead = async (id) => (await api('GET', `/api/leads/${id}`)).data.lead;
  const again = async () => {
    await setState('settings_migrations', (await getState('settings_migrations', [])).filter((m) => m !== '2026-12-timing-in-score'));
    await migrateSettings();
  };
  try {
    // Found before timing counted in the score: the points and their reasons are added, once.
    await again();
    let l = await lead(due);
    assert.equal(l.quality_score, 69);
    assert.deepEqual(l.signals, ['+20 has a published email', '+8 why now: opening a new location', '+1 why now: copyright line last updated 2019']);
    await again();
    assert.equal((await lead(due)).quality_score, 69, 'never counted twice');
    assert.equal((await lead(plain)).quality_score, 55, 'no sign, no change');

    // The seasons: checked when saved, then shown on the Overview with the leads ready to email in each sector.
    let r = await api('PUT', '/api/settings', { seasons: { windows: [{ label: 'Show', from: '02-30', to: '03-31', sectors: ['fashion'] }] } });
    assert.deepEqual([r.status, r.data.message], [400, 'Season 1 (Show) needs a first and a last day.']);
    r = await api('PUT', '/api/settings', { seasons: { windows: 'all year' } });
    assert.equal(r.status, 400);
    const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', month: '2-digit', day: '2-digit' })
      .format(new Date(Date.now() + 86400000)).replace('/', '-');
    r = await api('PUT', '/api/settings', { seasons: { windows: [
      { label: 'All year', note: 'For the test', from: '01-01', to: '12-31', sectors: ['fragrance', 'made_up'] },
      { label: 'Tomorrow', from: tomorrow, to: tomorrow, sectors: ['art'] },
    ] } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data.settings.seasons.windows[0].sectors, ['fragrance']);
    let dash = (await api('GET', '/api/dashboard')).data;
    assert.deepEqual(dash.seasons.active.map((w) => [w.label, w.note, w.sectors]), [['All year', 'For the test', ['fragrance']]]);
    assert.deepEqual(dash.seasons.upcoming.map((w) => [w.label, w.starts_in]), [['Tomorrow', 1]]);
    assert.ok(dash.seasons.ready.fragrance >= 2, JSON.stringify(dash.seasons.ready));
    await api('PUT', '/api/settings', { seasons: { enabled: false } });
    dash = (await api('GET', '/api/dashboard')).data;
    assert.equal(dash.seasons, null);
  } finally {
    await api('PUT', '/api/settings', { seasons: { enabled: true, windows: DEFAULT_SETTINGS.seasons.windows } });
    await mods.db.query('DELETE FROM leads WHERE id = ANY($1)', [[due, plain]]);
  }
});

test('suggested first lines: offered from a lead’s signs, used only when chosen, and kept apart from lines typed by hand', { skip }, async () => {
  await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' });
  const { insertLead } = await import('../src/scraper/evaluate.js');
  const { migrateSettings, getState, setState, DEFAULT_SETTINGS } = mods.settings;
  const base = { vertical: 'fragrance', lead_type: 'indie_brand', source: 'overture', quality_score: 70 };
  const id = await insertLead(mods.db, {
    ...base, company: 'First Line Test', domain: 'firstlinetest.com.au', website_url: 'https://firstlinetest.com.au/', email: 'hello@firstlinetest.com.au',
    why_now: [{ key: 'new_location', label: 'Opening a new location', evidence: 'Our new boutique opens in Paddington this March' }],
  });
  const quiet = await insertLead(mods.db, {
    ...base, company: 'First Line Quiet', domain: 'firstlinequiet.com.au', website_url: 'https://firstlinequiet.com.au/', email: 'hello@firstlinequiet.com.au',
    why_now: [{ key: 'old_copyright', label: 'Copyright line last updated 2019' }],
  });
  const get = async (lid) => (await api('GET', `/api/leads/${lid}`)).data;
  try {
    let d = await get(id);
    assert.equal(d.draft.text, `I saw the news about your new boutique. ${DEFAULT_SETTINGS.first_lines.projects.fragrance}`);
    assert.deepEqual([d.draft.project_from, d.draft.sign.key], ['sector', 'new_location']);
    assert.equal(d.lead.personal_line, null, 'a suggestion isn’t the lead’s line until it’s chosen');
    assert.equal((await get(quiet)).draft, null, 'a dated website gives no suggestion');

    // Chosen as it is: counted as the suggestion. Typed (or a source the API doesn't know): counted as written.
    let r = await api('PATCH', `/api/leads/${id}`, { personal_line: d.draft.text, personal_line_source: 'drafted' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual([r.data.lead.personal_line, r.data.lead.personal_line_source], [d.draft.text, 'drafted']);
    r = await api('PATCH', `/api/leads/${id}`, { personal_line: 'Loved the new boutique.' });
    assert.equal(r.data.lead.personal_line_source, 'written');
    r = await api('PATCH', `/api/leads/${id}`, { personal_line: 'Loved it.', personal_line_source: 'made_up' });
    assert.equal(r.data.lead.personal_line_source, 'written');
    r = await api('PATCH', `/api/leads/${id}`, { personal_line: '' });
    assert.deepEqual([r.data.lead.personal_line, r.data.lead.personal_line_source], [null, null]);
    r = await api('PATCH', `/api/leads/${id}`, { personal_line_source: 'drafted' });
    assert.equal(r.status, 400, 'the source is never set on its own');

    // Lines saved before the source was kept count as written, once.
    await mods.db.query("UPDATE leads SET personal_line = 'An older line', personal_line_source = NULL WHERE id = $1", [quiet]);
    await setState('settings_migrations', (await getState('settings_migrations', [])).filter((m) => m !== '2026-12-personal-line-source'));
    await migrateSettings();
    assert.equal((await get(quiet)).lead.personal_line_source, 'written');

    // The project lines: no links, and a sector line the owner empties stays empty (the line for every other sector is used).
    r = await api('PUT', '/api/settings', { first_lines: { general: 'See humanstudios.co for our work.' } });
    assert.deepEqual([r.status, r.data.message], [400, 'Leave the link out of the line for every other sector: the booking line is the only link an email should have.']);
    r = await api('PUT', '/api/settings', { first_lines: { ...DEFAULT_SETTINGS.first_lines, projects: { ...DEFAULT_SETTINGS.first_lines.projects, fragrance: '' } } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.settings.first_lines.projects.fragrance, undefined);
    assert.equal((await api('GET', '/api/settings')).data.settings.first_lines.projects.fragrance, undefined);
    d = await get(id);
    assert.deepEqual([d.draft.project_from, d.draft.project], ['general', DEFAULT_SETTINGS.first_lines.general]);
  } finally {
    await api('PUT', '/api/settings', { first_lines: DEFAULT_SETTINGS.first_lines });
    await mods.db.query('DELETE FROM leads WHERE id = ANY($1)', [[id, quiet]]);
  }
});

test('admin: replies, booked calls and bounces per lead emailed, by sector, kind of email, source, sign, first line and address', { skip }, async () => {
  await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' });
  const { insertLead } = await import('../src/scraper/evaluate.js');
  const { db } = mods;
  // Other tests leave leads and emails behind, so this compares the numbers before and after its own.
  const segments = async (days) => (await api('GET', `/api/admin/segments${days === undefined ? '' : `?days=${days}`}`)).data;
  const pick = (data, seg, key) => {
    const row = seg === 'all' ? data.all : data.segments[seg].find((x) => x.key === key);
    return row ? [row.emailed, row.replied, row.booked] : [0, 0, 0];
  };
  const bounces = (data, seg, key) => {
    const row = seg === 'all' ? data.all : data.segments[seg].find((x) => x.key === key);
    return row ? [row.emailed, row.bounced] : [0, 0];
  };
  const before = await segments();
  const before90 = await segments(90);
  const base = { lead_type: 'indie_brand', quality_score: 70 };
  const lead = (name, extra) => insertLead(db, {
    ...base, company: `Segment ${name}`, domain: `segment${name}.com.au`, website_url: `https://segment${name}.com.au/`, email: `hello@segment${name}.com.au`, ...extra,
  });
  const a = await lead('a', { vertical: 'fragrance', source: 'overture', email_source_url: 'https://segmenta.com.au/contact', why_now: [{ key: 'new_location', label: 'Opening a new location' }, { key: 'old_copyright', label: 'Copyright line last updated 2019' }] });
  const b = await lead('b', { vertical: 'fragrance', source: 'editorial', why_now: [] });
  const c = await lead('c', { vertical: 'art', source: 'overture', why_now: [{ key: 'new_location', label: 'Opening a new location' }] });
  const d = await lead('d', { vertical: 'art', source: 'overture', why_now: [] });
  const e = await lead('e', { vertical: 'fashion', source: 'overture', why_now: [] });
  const ids = [a, b, c, d, e];
  await db.query(`UPDATE leads SET email_role = CASE WHEN id = $1 THEN 'personal' ELSE 'general' END,
                  personal_line_source = CASE id WHEN $1 THEN 'drafted' WHEN $2 THEN 'written' ELSE NULL END WHERE id = ANY($3)`, [a, c, ids]);
  const sent = (id, to, ago = 0) => db.query(`INSERT INTO messages (direction, kind, lead_id, to_email, from_email, subject, created_at)
    VALUES ('out', 'campaign', $1, $2, 'hello@humanstudios.co', 'Films', NOW() - make_interval(days => $3::int))`, [id, to, ago]);
  try {
    await sent(a, 'hello@segmenta.com.au');
    await sent(a, 'hello@segmenta.com.au');
    await sent(b, 'hello@segmentb.com.au');
    await sent(c, 'Hello@SegmentC.com.au');
    await sent(e, 'hello@segmente.com.au', 200);
    // A replies; C answers "not interested" from the address the app wrote to, not matched to the lead (still a reply);
    // B books a call from that address; A's cancelled call doesn't count; D was never emailed.
    await db.query(`INSERT INTO messages (direction, kind, lead_id, from_email, to_email, subject) VALUES
      ('in', 'reply', $1, 'hello@segmenta.com.au', 'hello@humanstudios.co', 'Re: Films'),
      ('in', 'negative', NULL, 'hello@segmentc.com.au', 'hello@humanstudios.co', 'Re: Films'),
      ('in', 'auto_reply', $2, 'hello@segmente.com.au', 'hello@humanstudios.co', 'Out of office'),
      ('in', 'reply', $3, 'hello@segmentd.com.au', 'hello@humanstudios.co', 'Hello')`, [a, e, d]);
    // B's address bounced; E's stopped after two soft bounces. A's address was read on their site, C's came from Hunter,
    // E's from an Apollo file, and B's was typed by hand.
    await db.query(`INSERT INTO messages (direction, kind, lead_id, from_email, to_email, subject)
      VALUES ('in', 'bounce', $1, 'mailer-daemon@googlemail.com', 'hello@humanstudios.co', 'Delivery Status Notification (Failure)')`, [b]);
    await db.query(`UPDATE leads SET email_status = 'bounced' WHERE id = $1`, [e]);
    await db.query(`INSERT INTO contacts (lead_id, full_name, source, email, email_source) VALUES
      ($1, 'Cam Segment', 'hunter', 'hello@segmentc.com.au', 'hunter'), ($2, 'Eve Segment', 'apollo', 'HELLO@segmente.com.au', 'apollo')`, [c, e]);
    await db.query(`INSERT INTO bookings (token_hash, status, start_at, end_at, name, email, lead_id) VALUES
      ('segment-test-1', 'confirmed', NOW() + INTERVAL '2 days', NOW() + INTERVAL '2 days 30 minutes', 'B', 'HELLO@segmentb.com.au', NULL),
      ('segment-test-2', 'cancelled', NOW() + INTERVAL '3 days', NOW() + INTERVAL '3 days 30 minutes', 'A', 'hello@segmenta.com.au', $1)`, [a]);

    const after = await segments();
    const delta = (seg, key) => pick(after, seg, key).map((v, i) => v - pick(before, seg, key)[i]);
    assert.equal(after.days, 0);
    assert.deepEqual(delta('all'), [4, 2, 1], 'A, B, C and E emailed; A and C replied; B booked');
    assert.deepEqual(delta('vertical', 'fragrance'), [2, 1, 1]);
    assert.deepEqual(delta('vertical', 'art'), [1, 1, 0], 'D was never emailed');
    assert.deepEqual(delta('vertical', 'fashion'), [1, 0, 0], 'an auto-reply isn’t a reply');
    assert.deepEqual(delta('email', 'personal'), [1, 1, 0]);
    assert.deepEqual(delta('email', 'general'), [3, 1, 1]);
    assert.deepEqual(delta('source', 'editorial'), [1, 0, 1]);
    assert.deepEqual(delta('source', 'overture'), [3, 2, 0]);
    assert.deepEqual(delta('why_now', 'new_location'), [2, 2, 0]);
    assert.deepEqual(delta('why_now', 'old_copyright'), [1, 1, 0]);
    assert.deepEqual(delta('why_now', 'none'), [2, 0, 1]);
    assert.deepEqual(delta('first_line', 'drafted'), [1, 1, 0]);
    assert.deepEqual(delta('first_line', 'written'), [1, 1, 0]);
    assert.deepEqual(delta('first_line', 'none'), [2, 0, 1]);
    // Bounces, overall and by where the address came from (and in every other split).
    const bounced = (seg, key) => bounces(after, seg, key).map((v, i) => v - bounces(before, seg, key)[i]);
    assert.deepEqual(bounced('all'), [4, 2], 'B bounced; E stopped after two soft bounces');
    assert.deepEqual(bounced('address_from', 'website'), [1, 0]);
    assert.deepEqual(bounced('address_from', 'hunter'), [1, 0]);
    assert.deepEqual(bounced('address_from', 'import'), [1, 1]);
    assert.deepEqual(bounced('address_from', 'other'), [1, 1]);
    assert.deepEqual(bounced('source', 'editorial'), [1, 1]);
    assert.deepEqual(bounced('why_now', 'none'), [2, 2]);
    // Rates are per 100 leads emailed; a group under 20 is marked as too few to compare, and listed after the rest.
    const all = after.all;
    assert.equal(all.reply_rate, Math.round((all.replied / all.emailed) * 1000) / 10);
    assert.equal(all.bounce_rate, Math.round((all.bounced / all.emailed) * 1000) / 10);
    assert.equal(after.min, 20);
    for (const rows of Object.values(after.segments)) {
      for (const x of rows) assert.equal(x.few, x.emailed < 20, JSON.stringify(x));
      const firstFew = rows.findIndex((x) => x.few);
      if (firstFew >= 0) assert.ok(rows.slice(firstFew).every((x) => x.few), 'small groups come last');
    }
    // The last 90 days leave out E, first emailed 200 days ago. Bad numbers mean all time.
    const recent = await segments(90);
    assert.equal(recent.days, 90);
    assert.deepEqual(pick(recent, 'all').map((v, i) => v - pick(before90, 'all')[i]), [3, 2, 1]);
    assert.deepEqual(bounces(recent, 'all').map((v, i) => v - bounces(before90, 'all')[i]), [3, 1]);
    assert.equal((await segments('abc')).days, 0);
    assert.equal((await segments(-5)).days, 0);
  } finally {
    await db.query("DELETE FROM bookings WHERE token_hash LIKE 'segment-test-%'");
    await db.query('DELETE FROM messages WHERE lead_id = ANY($1) OR from_email = ANY($2)', [ids, ['hello@segmentc.com.au']]);
    await db.query('DELETE FROM leads WHERE id = ANY($1)', [ids]);
  }
});

test('alerts: a failed search, an automatic pause and careful mode email the owner, once each, in plain text', { skip }, async () => {
  await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' });
  const { db, settings: S } = mods;
  const { alertSearchFailed } = await import('../src/jobs/runner.js');
  const alerts = await import('../src/alerts.js');
  const { getMailbox } = await import('../src/email/mailbox.js');
  assert.equal((await getMailbox()).kind, 'smtp', 'sent through the stand-in mailbox');
  const was = { sending: (await S.getSettings({ fresh: true })).sending, resetAt: await S.getState('sender:guard_reset_at') };
  const jobs = [];
  try {
    // On, with an address of the owner's; a bad address is refused, and unknown fields are dropped.
    let r = await api('PUT', '/api/settings', { alerts: { enabled: true, email: 'not an address' } });
    assert.equal(r.status, 400);
    assert.match(r.data.message, /full email address for alerts/);
    r = await api('PUT', '/api/settings', { alerts: { enabled: true, email: 'owner@studio-alerts.test', extra: 'x' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data.settings.alerts, { enabled: true, email: 'owner@studio-alerts.test' });
    const info = (await api('GET', '/api/alerts')).data;
    assert.equal(info.enabled, true);
    assert.equal(info.to, 'owner@studio-alerts.test');
    assert.equal(info.connected, true);
    const seen = new Set(info.recent.map((x) => x.id));
    const emails = () => smtp.state.sent.filter((m) => /^Outreach alert:/.test(m.parsed.subject || ''));
    const before = emails().length;

    // A nightly search fails.
    const { rows: [job] } = await db.query(`INSERT INTO scrape_jobs (verticals, status, error, qualified, origin, finished_at)
      VALUES ('{fashion}', 'failed', 'The directory couldn’t be read', 3, 'nightly', NOW()) RETURNING id`);
    jobs.push(job.id);
    const first = await alertSearchFailed(job.id);
    assert.equal(first.status, 'sent', JSON.stringify(first));
    assert.equal(emails().length, before + 1);
    const m = emails().at(-1);
    assert.deepEqual(m.envelope.to, ['owner@studio-alerts.test']);
    assert.equal(m.envelope.from, 'hello@humanstudios.co');
    assert.equal(m.parsed.subject, `Outreach alert: Search #${job.id} failed`);
    assert.match(m.parsed.text, new RegExp(`The nightly search \\(#${job.id}, Fashion\\) stopped at \\S+ with this error: The directory couldn’t be read`));
    assert.match(m.parsed.text, /It found 3 new leads before it stopped, and they’re kept\./);
    assert.equal(m.header('content-type').value, 'text/plain', 'a single plain-text part');
    assert.equal(m.parsed.html, false);
    assert.equal(m.header('list-unsubscribe'), undefined, 'to the owner, not a lead');
    // A second failure within 12 hours is held back (and recorded); a search that hasn't failed sends nothing.
    const { rows: [job2] } = await db.query(`INSERT INTO scrape_jobs (status, error, origin, finished_at) VALUES ('failed', 'Boom', 'manual', NOW()) RETURNING id`);
    const { rows: [running] } = await db.query(`INSERT INTO scrape_jobs (status, origin) VALUES ('running', 'manual') RETURNING id`);
    jobs.push(job2.id, running.id);
    assert.equal((await alertSearchFailed(job2.id)).status, 'held');
    assert.equal(await alertSearchFailed(running.id), null);
    assert.equal(emails().length, before + 1);

    // Sending pauses itself (here: too many bounces).
    await mods.guards.autoPause('Paused automatically: 4 of the last 100 emails bounced (4%; the limit is 3%).');
    assert.equal((await S.getSettings({ fresh: true })).sending.paused, true);
    const paused = emails().at(-1);
    assert.equal(paused.parsed.subject, 'Outreach alert: Sending paused itself');
    assert.match(paused.parsed.text, /^Sending paused itself\n\n4 of the last 100 emails bounced/);
    assert.match(paused.parsed.text, /Nothing more goes out until you resume sending in Outreach\./);

    // Careful mode: emailed when it switches on, not while it stays on, and not again within 12 hours.
    await S.setState('alerts:careful_on', false);
    const careful = { on: true, reasons: [{ key: 'google', text: 'Google’s spam rate was 0.06% on 3 March.' }] };
    assert.equal((await alerts.noteCareful(careful)).status, 'sent');
    assert.match(emails().at(-1).parsed.text, /^Careful mode started\n\nGoogle’s spam rate was 0\.06% on 3 March\./);
    assert.equal(await alerts.noteCareful(careful), null, 'still on: nothing new');
    assert.equal(await alerts.noteCareful({ on: false }), null);
    assert.equal((await alerts.noteCareful(careful)).status, 'held');
    assert.equal(emails().length, before + 3);

    // Settings → Alerts lists them, newest first, with what happened to each.
    const listed = (await api('GET', '/api/alerts')).data.recent.filter((x) => !seen.has(x.id));
    assert.deepEqual(listed.map((x) => [x.kind, x.status]), [
      ['careful_mode', 'held'], ['careful_mode', 'sent'], ['sending_paused', 'sent'], ['search_failed', 'held'], ['search_failed', 'sent'],
    ]);
    assert.ok(listed.every((x) => x.to === 'owner@studio-alerts.test'));

    // A test alert goes even with alerts off, once a minute; with alerts off, nothing else is recorded or sent.
    r = await api('PUT', '/api/settings', { alerts: { enabled: false } });
    assert.deepEqual(r.data.settings.alerts, { enabled: false, email: 'owner@studio-alerts.test' });
    r = await api('POST', '/api/alerts/test');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.status, 'sent');
    assert.equal(emails().at(-1).parsed.subject, 'Outreach alert: Test alert');
    assert.equal((await api('POST', '/api/alerts/test')).data.status, 'held');
    assert.equal(await alerts.raiseAlert('calendar', { title: 'Calendar', lines: [] }), null);
    assert.equal(emails().length, before + 4);
  } finally {
    await db.query('DELETE FROM scrape_jobs WHERE id = ANY($1)', [jobs]);
    await S.updateSettings({ alerts: { enabled: false, email: '' }, sending: { paused: was.sending.paused, auto_paused_reason: was.sending.auto_paused_reason } });
    await S.setState('sender:guard_reset_at', was.resetAt);
    await S.setState('alerts:careful_on', false);
    await S.setState('alerts:log', []);
  }
});

test('the leads list filters by the kind of email', { skip }, async () => {
  await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' });
  const { insertLead } = await import('../src/scraper/evaluate.js');
  const made = {};
  for (const [key, email, role] of [
    ['personal', 'sophie@kindtest-personal.com.au', 'personal'],
    ['marketing', 'press@kindtest-marketing.com.au', 'marketing'],
    ['general', 'hello@kindtest-general.com.au', 'general'],
    ['sales', 'wholesale@kindtest-sales.com.au', 'sales'],
    ['support', 'care@kindtest-support.com.au', 'support'],
    ['other', 'qz@kindtest-other.com.au', 'other'],
    ['blocked', 'jobs@kindtest-blocked.com.au', 'blocked'], // added by hand: the finder would have skipped it
    ['third_party', 'hello@someagency.com.au', 'third_party'],
    ['none', null, null],
  ]) {
    const domain = `kindtest-${key.replace('_', '')}.com.au`;
    made[key] = await insertLead(mods.db, {
      company: `Kindtest ${key}`, domain, website_url: `https://${domain}/`, vertical: 'fashion', lead_type: 'indie_brand',
      email, email_role: role, quality_score: 60, source: 'overture',
    });
    assert.ok(made[key], key);
  }
  const sorted = (xs) => [...xs].sort((a, b) => a - b);
  const list = async (type) => (await api('GET', `/api/leads?search=kindtest&page_size=500${type ? `&email_type=${type}` : ''}`)).data;
  const ids = (d) => sorted(d.rows.map((l) => l.id));
  try {
    const all = await list('');
    assert.equal(all.total, 9);
    assert.deepEqual(all.email_types, { personal: 1, marketing: 1, general: 1, sales: 1, support: 1, other: 2, third_party: 1, none: 1 });
    for (const key of ['personal', 'marketing', 'general', 'sales', 'support', 'third_party', 'none']) {
      assert.deepEqual(ids(await list(key)), [made[key]], key);
    }
    assert.deepEqual(ids(await list('other')), sorted([made.other, made.blocked]), 'jobs@ added by hand counts as other');
    assert.deepEqual(ids(await list('personal,marketing')), sorted([made.personal, made.marketing]));
    // The counts beside each choice follow the other filters, not the Email filter itself.
    const personal = await list('personal');
    assert.equal(personal.total, 1);
    assert.deepEqual(personal.email_types, all.email_types);
    const general = (await api('GET', '/api/leads?search=kindtest-general&email_type=personal')).data;
    assert.equal(general.total, 0);
    assert.equal(general.email_types.general, 1);
    assert.equal(general.email_types.personal, 0);
    assert.equal((await list('bogus')).total, 9, 'an unknown kind is ignored');
    // The quick views and the export use it too.
    assert.equal((await api('GET', '/api/leads?search=kindtest&has_email=false&email_type=personal')).data.total, 0);
    const csv = await api('GET', '/api/leads/export.csv?search=kindtest&email_type=marketing');
    assert.match(csv.data, /press@kindtest-marketing\.com\.au/);
    assert.doesNotMatch(csv.data, /sophie@kindtest-personal/);
  } finally {
    await mods.db.query('DELETE FROM leads WHERE id = ANY($1)', [Object.values(made)]);
  }
});

test('a search carries on after the server restarts, crashes or is replaced', { skip }, async () => {
  const http = await import('node:http');
  // The stand-in brand websites run on this machine, which the crawler otherwise refuses to reach.
  const { allowTestOrigin } = await import('../src/scraper/crawl/fetcher.js');
  const runner = await import('../src/jobs/runner.js');
  const { runScrapeJob } = await import('../src/scraper/pipeline.js');
  const { WORKER_ID } = await import('../src/jobs/lease.js');
  const { db } = mods;
  const waitFor = async (check, ms = 15000) => {
    const end = Date.now() + ms;
    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      const v = await check();
      if (v) return v;
      if (Date.now() > end) throw new Error('timed out waiting');
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => { setTimeout(r, 150); });
    }
  };
  // Small local websites: two answer at once, one keeps the search waiting until it's let go.
  const page = '<html><head><title>Test Studio</title></head><body><h1>Test Studio</h1><p>Objects and prints.</p></body></html>';
  const site = (held = false) => {
    const s = { hits: 0, held, waiting: [] };
    s.server = http.createServer((req, res) => {
      s.hits += 1;
      if (s.held) { s.waiting.push(res); return; }
      res.writeHead(200, { 'content-type': 'text/html' }).end(page);
    });
    return new Promise((resolve) => { s.server.listen(0, '127.0.0.1', () => { s.url = `http://127.0.0.1:${s.server.address().port}/`; allowTestOrigin(s.url); resolve(s); }); });
  };
  const [a, b, slow] = await Promise.all([site(), site(), site(true)]);
  const close = () => Promise.all([a, b, slow].map((s) => new Promise((r) => { s.server.closeAllConnections?.(); s.server.close(() => r()); })));
  const newJob = (fields = {}) => db.one(
    `INSERT INTO scrape_jobs (verticals, sources, seed_urls, target_count, min_score, status, stage, worker_id, heartbeat_at, started_at, crashes)
     VALUES ('{fashion}', '{manual}', $1, 5, 40, $2, 'Waiting to start', $3, $4, $5, $6) RETURNING *`,
    [fields.seeds || [a.url, b.url, slow.url], fields.status || 'queued', fields.worker || null, fields.heartbeat || null, fields.started || null, fields.crashes || 0],
  );
  try {
    await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' });
    await db.query(`UPDATE scrape_jobs SET status = 'cancelled' WHERE status IN ('queued', 'running')`);
    await db.query('DELETE FROM domain_cache');

    // 1. A server that is being replaced hands its search back instead of losing it.
    const job = await newJob();
    const firstRun = runner.pump();
    await waitFor(async () => (await db.one('SELECT crawled FROM scrape_jobs WHERE id = $1', [job.id])).crawled >= 2 && slow.hits > 0);
    const live = await db.one('SELECT * FROM scrape_jobs WHERE id = $1', [job.id]);
    assert.equal(live.status, 'running');
    assert.equal(live.worker_id, WORKER_ID);
    assert.ok(live.heartbeat_at, 'the server renews its lease while it searches');
    await runner.stopJobRunner({ reason: 'shutdown', waitMs: 10000 });
    await firstRun;
    const paused = await db.one('SELECT * FROM scrape_jobs WHERE id = $1', [job.id]);
    assert.equal(paused.status, 'queued');
    assert.equal(paused.paused_reason, 'shutdown');
    assert.equal(paused.heartbeat_at, null);
    assert.equal(paused.crawled, 2, 'the site still loading when the server stopped is not counted');
    assert.equal(paused.finished_at, null);
    assert.ok(Number(paused.active_ms) > 0);
    assert.ok(paused.log.some((l) => /server is restarting.*carry on from here by itself/.test(l.msg)), JSON.stringify(paused.log));
    const list = await api('GET', '/api/scrape-jobs');
    assert.equal(list.data.jobs.find((j) => j.id === job.id).paused_reason, 'shutdown', 'the dashboard shows it as paused');
    const detail = await api('GET', `/api/scrape-jobs/${job.id}`);
    assert.equal(detail.data.job.worker_id, undefined, 'which server runs it stays internal');

    // 2. The next server carries it on: the sites already checked aren't fetched again.
    slow.held = false;
    for (const res of slow.waiting.splice(0)) res.destroy();
    const hitsBefore = { a: a.hits, b: b.hits };
    runner.startJobRunner();
    const done = await waitFor(async () => {
      const j = await db.one('SELECT * FROM scrape_jobs WHERE id = $1', [job.id]);
      return ['done', 'failed', 'cancelled'].includes(j.status) && j;
    }, 30000);
    await runner.stopJobRunner();
    assert.equal(done.status, 'done', done.error || done.stage);
    assert.equal(done.resumes, 1);
    assert.equal(done.crashes, 0);
    assert.equal(done.paused_reason, null);
    assert.equal(done.crawled, 3, 'two sites before the restart, the third after it');
    assert.deepEqual({ a: a.hits, b: b.hits }, hitsBefore, 'sites checked before the restart are not fetched again');
    assert.ok(done.log.some((l) => /The server was restarted while this search was running\. Carrying on from where it stopped: 0 of 5 leads/.test(l.msg)), JSON.stringify(done.log));
    assert.equal(Object.values(done.reject_stats).reduce((s, n) => s + n, 0), done.rejected);

    // 3. A server stuck long enough for another to take its search over stops quietly, without
    //    overwriting the new server's progress.
    slow.held = true;
    const stuck = await newJob({ seeds: [slow.url], status: 'running', worker: 'local|-|stuck-host|1|aaaaaa' });
    const stuckRun = runScrapeJob(stuck);
    await waitFor(async () => (await db.one('SELECT heartbeat_at FROM scrape_jobs WHERE id = $1', [stuck.id])).heartbeat_at);
    await db.query(`UPDATE scrape_jobs SET worker_id = 'local|-|new-host|1|bbbbbb', stage = 'Taken over' WHERE id = $1`, [stuck.id]);
    const lost = await stuckRun;
    assert.equal(lost.status, 'lost');
    const after = await db.one('SELECT * FROM scrape_jobs WHERE id = $1', [stuck.id]);
    assert.equal(after.worker_id, 'local|-|new-host|1|bbbbbb');
    assert.equal(after.stage, 'Taken over');
    assert.equal(after.status, 'running');
    for (const res of slow.waiting.splice(0)) res.destroy();
    slow.held = false;

    // 4. A server that vanished (no hand-back): its lease runs out and the search is taken over,
    //    but not while another server is still running a search.
    await db.query(`UPDATE scrape_jobs SET status = 'done' WHERE id = $1`, [stuck.id]);
    const gone = await newJob({ status: 'running', worker: 'dep-old|abc1234|old-host|1|cccccc', heartbeat: new Date(Date.now() - 120000), started: new Date(Date.now() - 300000) });
    const busy = await newJob({ status: 'running', worker: 'dep-x|abc1234|x-host|1|dddddd', heartbeat: new Date() });
    assert.equal(await runner.claimNext({ worker: 'dep-new|def5678|new-host|1|eeeeee' }), null, 'one search at a time');
    await db.query(`UPDATE scrape_jobs SET status = 'done' WHERE id = $1`, [busy.id]);
    const taken = await runner.claimNext({ worker: 'dep-new|def5678|new-host|1|eeeeee' });
    assert.equal(taken.id, gone.id);
    assert.equal(taken.prev_status, 'running');
    assert.equal(taken.prev_worker, 'dep-old|abc1234|old-host|1|cccccc');
    assert.equal(taken.resumes, 1);
    assert.equal(taken.worker_id, 'dep-new|def5678|new-host|1|eeeeee');
    // A search cancelled while its server was gone just stops.
    await db.query(`UPDATE scrape_jobs SET heartbeat_at = NOW() - INTERVAL '2 minutes' WHERE id = $1`, [gone.id]);
    const cancelled = await api('POST', `/api/scrape-jobs/${gone.id}/cancel`);
    assert.equal(cancelled.data.job.status, 'cancelled');
    assert.ok(cancelled.data.job.finished_at);

    // 5. A search that keeps taking the server down is stopped after the third restart, its leads kept.
    const crashing = await newJob({
      seeds: [a.url], status: 'running', worker: 'local|-|same-host|1|ffffff', heartbeat: new Date(Date.now() - 120000), started: new Date(Date.now() - 600000), crashes: 3,
    });
    runner.startJobRunner();
    const failed = await waitFor(async () => {
      const j = await db.one('SELECT * FROM scrape_jobs WHERE id = $1', [crashing.id]);
      return j.status === 'failed' && j;
    });
    await runner.stopJobRunner();
    assert.equal(failed.crashes, 4);
    assert.match(failed.error, /stopped suddenly 4 times during this search.*0 leads it found are kept/);
    assert.equal(a.hits, hitsBefore.a, 'it was not run again');
  } finally {
    await runner.stopJobRunner();
    await close();
  }
});

test('a nightly search runs on the server every night, with settings of its own or the latest search’s', { skip }, async () => {
  const http = await import('node:http');
  const runner = await import('../src/jobs/runner.js');
  const { runScrapeJob } = await import('../src/scraper/pipeline.js');
  const { db } = mods;
  const iso = (d) => new Date(d).toISOString();
  await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' });
  await db.query('DELETE FROM scrape_jobs'); // leads keep their place; earlier tests' searches would muddle "the latest"
  await db.query(`DELETE FROM settings WHERE key IN ('nightly', 'state:nightly')`);
  await mods.settings.getSettings({ fresh: true }); // back to the defaults: on
  const held = { waiting: [] };
  held.server = http.createServer((_req, res) => { held.waiting.push(res); });
  await new Promise((resolve) => { held.server.listen(0, '127.0.0.1', resolve); });
  const heldUrl = `http://127.0.0.1:${held.server.address().port}/`;
  (await import('../src/scraper/crawl/fetcher.js')).allowTestOrigin(heldUrl); // a stand-in website on this machine
  try {
    // 1. On by default, from 1:30am to 7:00am Sydney time, and the times can be changed.
    const first = (await api('GET', '/api/scrape/nightly')).data.nightly;
    assert.deepEqual([first.enabled, first.start, first.end, first.timezone], [true, '01:30', '07:00', 'Australia/Sydney']);
    assert.equal(first.search, null, 'no settings of its own yet');
    assert.equal(first.latest, null, 'and no search to copy yet');
    assert.ok(new Date(first.next.end_at) > new Date(first.next.start_at));
    assert.equal((await api('PUT', '/api/scrape/nightly', { start: '1.30am' })).status, 400);
    assert.equal((await api('PUT', '/api/scrape/nightly', { start: '07:00' })).status, 400, 'it has to end at a different time');
    const changed = (await api('PUT', '/api/scrape/nightly', { start: '02:00', end: '06:30' })).data.nightly;
    assert.deepEqual([changed.start, changed.end], ['02:00', '06:30']);
    await api('PUT', '/api/scrape/nightly', { start: '01:30', end: '07:00' });

    // 2. With no search to copy, nothing starts.
    const night = new Date('2026-12-13T15:00:00Z'); // 2am on Monday 14 December in Sydney
    assert.equal(await runner.fireNightly({ now: night, start: false }), null);

    // 3. It copies the latest search started by hand, not a daily re-run of it, and not the websites added by hand.
    const insert = (fields) => db.one(
      `INSERT INTO scrape_jobs (verticals, areas, lead_types, keywords, seed_urls, sources, target_count, min_score, require_email, strict_hq,
         refresh_only, status, origin, parent_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'done', $12, $13, $14) RETURNING *`,
      [fields.verticals, fields.areas || [], [], fields.keywords || null, fields.seeds || [], fields.sources || [], fields.target || 50,
        fields.minScore ?? 40, fields.email ?? true, fields.hq ?? false, fields.refresh ?? false, fields.origin || 'manual', fields.parent || null, fields.at],
    );
    await insert({ verticals: ['beauty'], at: new Date(Date.now() - 2 * 86400000) });
    const latest = await insert({
      verticals: ['fashion', 'leather'], areas: ['eastern'], keywords: 'bridal', seeds: ['https://known.example'], sources: ['manual', 'osm'],
      target: 120, minScore: 60, email: false, hq: true, refresh: true, at: new Date(Date.now() - 3600000),
    });
    await insert({ verticals: ['hotels'], origin: 'schedule', parent: latest.id, at: new Date() });
    assert.equal(await runner.fireNightly({ now: new Date('2026-12-13T12:00:00Z'), start: false }), null, '11pm: not yet');
    assert.equal(await runner.fireNightly({ now: new Date('2026-12-13T20:00:00Z'), start: false }), null, '7am: the night is over');
    const tonight = await runner.fireNightly({ now: night, start: false });
    assert.ok(tonight, 'it starts once the night begins');
    assert.equal(tonight.origin, 'nightly');
    assert.equal(tonight.status, 'queued');
    assert.equal(iso(tonight.deadline_at), '2026-12-13T20:00:00.000Z', 'it stops at 7:00am');
    assert.deepEqual(
      [tonight.verticals, tonight.areas, tonight.keywords, tonight.target_count, tonight.min_score, tonight.require_email, tonight.strict_hq, tonight.refresh_only],
      [['fashion', 'leather'], ['eastern'], 'bridal', 120, 60, false, true, true],
    );
    assert.deepEqual(tonight.seed_urls, []);
    assert.deepEqual(tonight.sources, ['osm']);
    assert.equal(tonight.parent_id, null);
    assert.match(tonight.log[0].msg, /^Nightly search, with the same settings as your search from \w{3} \d+ \w{3}, \d+:\d\d[ap]m but no limit on the number of leads: it keeps going until 7:00am/);

    // 4. Once a night, however often it's checked, and by however many servers at once.
    const later = await Promise.all([1, 2, 3].map(() => runner.fireNightly({ now: new Date('2026-12-13T18:00:00Z'), start: false })));
    assert.deepEqual(later, [null, null, null]);
    const nextNight = (await Promise.all([1, 2, 3].map(() => runner.fireNightly({ now: new Date('2026-12-14T15:00:00Z'), start: false })))).filter(Boolean);
    assert.equal(nextNight.length, 1, 'two servers checking at the same moment start one search');
    assert.equal(iso(nextNight[0].deadline_at), '2026-12-14T20:00:00.000Z');
    assert.deepEqual(nextNight[0].verticals, ['fashion', 'leather'], 'a copy of your search, not of last night’s');
    await api('PUT', '/api/scrape/nightly', { enabled: false });
    assert.equal(await runner.fireNightly({ now: new Date('2026-12-15T15:00:00Z'), start: false }), null, 'switched off');
    await api('PUT', '/api/scrape/nightly', { enabled: true });

    // 5. The Find page shows what it copies and how the last one went.
    const shown = (await api('GET', '/api/scrape/nightly')).data.nightly;
    assert.equal(shown.search, null);
    assert.equal(shown.latest.id, latest.id);
    assert.equal(shown.latest.seed_count, 1);
    assert.deepEqual(shown.latest.sources, ['osm'], 'not the websites added by hand');
    assert.equal(shown.last.id, nextNight[0].id);
    const list = (await api('GET', '/api/scrape-jobs')).data.jobs;
    assert.equal(list.find((j) => j.id === tonight.id).origin, 'nightly');
    assert.equal(iso(list.find((j) => j.id === tonight.id).deadline_at), '2026-12-13T20:00:00.000Z');

    // 6. Settings of its own, chosen on the Find page: a newer search started by hand doesn't change them,
    //    and it can go back to repeating your latest search.
    const refused = await api('PUT', '/api/scrape/nightly', { search: { verticals: ['nope'] } });
    assert.equal(refused.status, 400);
    assert.match(refused.data.message, /at least one sector/);
    assert.equal((await api('PUT', '/api/scrape/nightly', { search: 'hotels' })).status, 400);
    assert.equal((await api('GET', '/api/scrape/nightly')).data.nightly.search, null, 'nothing was saved');
    const chosen = (await api('PUT', '/api/scrape/nightly', {
      search: {
        verticals: ['hotels', 'wine'], lead_types: ['venue'], areas: ['east'], keywords: 'rooftop', sources: ['osm', 'brave', 'gone', 'manual'],
        min_score: 60, require_email: false, strict_hq: true, find_people: true, target_count: 10, seed_urls: ['https://x.example'],
      },
    })).data.nightly;
    assert.deepEqual(chosen.search, {
      verticals: ['hotels', 'wine'], lead_types: ['venue'], areas: ['east'], keywords: 'rooftop', sources: ['osm', 'brave'], min_score: 60,
      require_email: false, strict_hq: true, refresh_only: false, find_people: true,
    });
    assert.deepEqual([chosen.enabled, chosen.start, chosen.end, chosen.latest.id], [true, '01:30', '07:00', latest.id], 'the times are kept, and your latest search is still shown');
    const newer = await insert({ verticals: ['beauty'], at: new Date() });
    const own = await runner.fireNightly({ now: new Date('2026-12-15T15:00:00Z'), start: false });
    assert.deepEqual(
      [own.verticals, own.lead_types, own.areas, own.keywords, own.sources, own.min_score, own.require_email, own.strict_hq, own.refresh_only, own.find_people],
      [['hotels', 'wine'], ['venue'], ['east'], 'rooftop', ['osm', 'brave'], 60, false, true, false, true],
      'its own settings, not your newer search',
    );
    assert.deepEqual([own.origin, own.seed_urls, own.schedule, own.parent_id, iso(own.deadline_at)], ['nightly', [], null, null, '2026-12-15T20:00:00.000Z']);
    assert.match(own.log[0].msg, /^Nightly search, with the settings chosen for it on the Find page and no limit on the number of leads: it keeps going until 7:00am/);
    assert.equal((await mods.settings.getState('nightly', null)).copied_from, null);
    // Saved whole, so a choice left out is gone; the settings route checks it the same way.
    const narrowed = await api('PUT', '/api/settings', { nightly: { search: { verticals: ['art'], sources: ['osm'] } } });
    assert.equal(narrowed.status, 200);
    assert.deepEqual(narrowed.data.settings.nightly.search, {
      verticals: ['art'], lead_types: [], areas: [], keywords: '', sources: ['osm'], min_score: 40,
      require_email: true, strict_hq: false, refresh_only: false, find_people: false,
    });
    assert.equal((await api('PUT', '/api/settings', { nightly: { search: { verticals: [] } } })).status, 400);
    assert.deepEqual((await api('GET', '/api/scrape/nightly')).data.nightly.search.verticals, ['art'], 'a refused change keeps what was saved');
    const back = (await api('PUT', '/api/scrape/nightly', { search: null })).data.nightly;
    assert.equal(back.search, null);
    assert.equal(back.latest.id, newer.id);
    const repeated = await runner.fireNightly({ now: new Date('2026-12-16T15:00:00Z'), start: false });
    assert.deepEqual(repeated.verticals, ['beauty'], 'back to repeating your latest search');
    assert.equal((await mods.settings.getState('nightly', null)).copied_from, newer.id);
    await db.query('DELETE FROM scrape_jobs WHERE id = ANY($1::int[])', [[own.id, repeated.id, newer.id]]);

    // 7. When the night ends: a search still waiting doesn't start, and one a restarting server handed
    //    back ends with the leads it found. The queue skips them.
    await db.query(`UPDATE scrape_jobs SET deadline_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [tonight.id]);
    await db.query(
      `UPDATE scrape_jobs SET deadline_at = NOW() - INTERVAL '1 minute', paused_reason = 'shutdown', worker_id = 'dep-old|abc1234|old-host|1|aaaaaa', qualified = 12
       WHERE id = $1`,
      [nextNight[0].id],
    );
    await runner.closeExpired(); // the queue does this before taking the next search (and every minute)
    assert.equal(await runner.claimNext({ worker: 'dep-new|def5678|new-host|1|bbbbbb' }), null, 'neither is started or carried on');
    const skipped = await db.one('SELECT * FROM scrape_jobs WHERE id = $1', [tonight.id]);
    assert.equal(skipped.status, 'cancelled');
    assert.match(skipped.stage, /^Didn’t start before \d+:\d\d[ap]m, the end of the night$/);
    assert.ok(skipped.log.some((l) => /^The night ended at \d+:\d\d[ap]m before this search could start\.$/.test(l.msg)), JSON.stringify(skipped.log));
    const ended = await db.one('SELECT * FROM scrape_jobs WHERE id = $1', [nextNight[0].id]);
    assert.equal(ended.status, 'done');
    assert.match(ended.stage, /^Stopped at \d+:\d\d[ap]m — 12 new leads \(end of the night\)$/);
    assert.equal(ended.paused_reason, null);
    assert.ok(ended.finished_at);
    assert.equal((await db.one(`SELECT COUNT(*)::int AS n FROM scrape_jobs WHERE status IN ('queued', 'running')`)).n, 0);

    // 8. A nightly search still searching at the end of the night stops then, not at the usual limit.
    const running = await db.one(
      `INSERT INTO scrape_jobs (verticals, sources, seed_urls, target_count, status, origin, deadline_at, started_at)
       VALUES ('{fashion}', '{manual}', $1, 5, 'running', 'nightly', NOW() + INTERVAL '2 seconds', NOW()) RETURNING *`,
      [[heldUrl]],
    );
    const t0 = Date.now();
    const res = await runScrapeJob(running);
    assert.equal(res.status, 'done');
    assert.ok(Date.now() - t0 < 15000, 'it stopped at the end of the night');
    const stopped = await db.one('SELECT * FROM scrape_jobs WHERE id = $1', [running.id]);
    assert.match(stopped.stage, /^Stopped at \d+:\d\d[ap]m — 0 new leads \(end of the night\)$/);
    assert.ok(stopped.log.some((l) => /— as many leads as it can find until \d+:\d\d[ap]m$/.test(l.msg)), 'its number of leads doesn’t stop it');
    assert.ok(stopped.log.some((l) => /^Stopped at \d+:\d\d[ap]m, the end of the night\. Tomorrow night’s search carries on/.test(l.msg)), JSON.stringify(stopped.log));
    assert.ok(held.waiting.length > 0, 'it was waiting on a website when the night ended');

    // 9. Nightly searches used to stop at their number of leads. One that did tonight starts again,
    //    once, after the update that lets them keep going until the end of the night.
    const { migrateSettings, getState, setState } = mods.settings;
    const rerunMigration = async () => {
      await setState('settings_migrations', (await getState('settings_migrations', [])).filter((id) => id !== '2026-12-nightly-until-end'));
      await migrateSettings();
    };
    const early = await db.one(
      `INSERT INTO scrape_jobs (verticals, target_count, qualified, status, origin, deadline_at)
       VALUES ('{fashion}', 50, 10, 'done', 'nightly', NOW() + INTERVAL '4 hours') RETURNING id`,
    );
    await setState('nightly', { key: 'tonight', job_id: early.id });
    await rerunMigration();
    assert.equal((await getState('nightly', null))?.key, 'tonight', 'it ran out of places: nothing more to find tonight');
    await db.query('UPDATE scrape_jobs SET qualified = 50 WHERE id = $1', [early.id]);
    await rerunMigration();
    assert.equal(await getState('nightly', null), null, 'it stopped at its 50 leads: tonight’s search starts again');
    await setState('nightly', { key: 'tonight', job_id: early.id });
    await migrateSettings();
    assert.equal((await getState('nightly', null))?.key, 'tonight', 'only once');
  } finally {
    for (const res of held.waiting.splice(0)) res.destroy();
    held.server.closeAllConnections?.();
    await new Promise((resolve) => { held.server.close(() => resolve()); });
    await db.query(`DELETE FROM settings WHERE key IN ('nightly', 'state:nightly')`);
    await mods.settings.updateSettings({ nightly: { enabled: false } });
  }
});

test('cadences: steps and tasks, A/B versions split evenly, each person’s progress, results, changes mid-way', { skip }, async () => {
  const { db } = mods;
  await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' });
  await api('PUT', '/api/settings', {
    sending: { days: [0, 1, 2, 3, 4, 5, 6], start_time: '00:00', end_time: '23:59', skip_public_holidays: false, quiet_enabled: false },
  });
  await api('POST', '/api/sending/resume');
  await passingDnsChecks();
  // Earlier tests' emails count towards today's and this hour's limits: move them back a few days.
  await db.query(`UPDATE messages SET created_at = created_at - INTERVAL '3 days' WHERE direction = 'out'`);
  const { insertLead } = await import('../src/scraper/evaluate.js');
  const people = [];
  for (const n of [1, 2, 3, 4]) {
    const domain = `cadtest${n}.com.au`;
    people.push(await insertLead(db, {
      company: `Cadtest ${n}`, domain, website_url: `https://${domain}/`, vertical: 'fashion', lead_type: 'indie_brand',
      email: `jo@${domain}`, email_role: 'personal', first_name: 'Jo', quality_score: 70, source: 'overture',
    }));
    await db.query(`INSERT INTO mx_cache (domain, ok, detail) VALUES ($1, TRUE, 'test') ON CONFLICT (domain) DO UPDATE SET ok = TRUE`, [domain]);
  }
  const noEmail = await insertLead(db, { company: 'Cadtest none', domain: 'cadtest-none.com.au', vertical: 'fashion', quality_score: 50, source: 'overture' });

  // A new cadence starts as a draft from a starter sequence: three emails.
  let r = await api('POST', '/api/cadences', { template: 'brands', name: 'Brands cadence' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const id = r.data.cadence.id;
  assert.equal(r.data.cadence.status, 'draft');
  assert.deepEqual(r.data.steps.map((s) => [s.kind, s.delay_days, s.variants.map((v) => v.label)]), [['email', 0, ['A']], ['email', 3, ['A']], ['email', 5, ['A']]]);
  const [s1, s2] = r.data.steps;

  // The first step has to be an email.
  r = await api('PUT', `/api/cadences/${id}`, { steps: [{ kind: 'call', delay_days: 0 }] });
  assert.equal(r.status, 400);
  assert.match(r.data.message, /first step has to be an email/);

  // Step 1 gets a version B, a call goes in after it, and the last email is dropped.
  const versionB = {
    subject: 'A thought for {{company}}',
    body_text: 'Hi {{first_name|there}},\n\nI run Human Studios, a creative studio in Sydney. I had an idea for {{company}} and would love to show you over a coffee.\n\nWould next week suit?',
    active: true,
  };
  const edited = [
    { id: s1.id, kind: 'email', delay_days: 0, variants: [{ ...s1.variants[0] }, versionB] },
    { kind: 'call', delay_days: 1, notes: 'Call the studio and ask for Jo.' },
    { id: s2.id, kind: 'email', delay_days: 3, variants: [{ ...s2.variants[0] }] },
  ];
  r = await api('PUT', `/api/cadences/${id}`, { name: 'Brands cadence', steps: edited });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.steps.map((s) => [s.kind, s.step_order, s.variants.map((v) => v.label)]), [['email', 1, ['A', 'B']], ['call', 2, []], ['email', 3, ['A']]]);
  assert.equal(r.data.steps[0].id, s1.id, 'steps keep their ids');
  assert.equal(r.data.steps[2].id, s2.id);
  assert.equal(r.data.cadence.ab_test, true);
  assert.equal(r.data.issues.filter((i) => i.level === 'error').length, 0, JSON.stringify(r.data.issues));
  let steps = r.data.steps;

  // The last email replies in the thread: "Re: <first subject>", with the email before it quoted.
  r = await api('POST', '/api/cadences/preview', { steps, step_index: 2, lead_id: people[0] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.thread, 'reply');
  assert.equal(r.data.subject, 'Re: Quick idea for Cadtest 1');
  assert.match(r.data.text, /wrote:\n> /);
  r = await api('POST', '/api/cadences/preview', { steps, step_index: 0, variant_index: 1, lead_id: people[0] });
  assert.equal(r.data.subject, 'A thought for Cadtest 1');

  // People: the four with an email are added; they're then "busy" for Send Emails.
  r = await api('POST', `/api/cadences/${id}/people`, { lead_ids: [...people, noEmail] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.added, 4);
  assert.deepEqual(r.data.skipped, [{ reason: 'No email', count: 1 }]);
  assert.ok(r.data.warnings.includes('Nothing happens until you start the cadence.'));
  r = await api('POST', `/api/cadences/${id}/people`, { lead_ids: [people[0]] });
  assert.equal(r.status, 400);
  assert.deepEqual(r.data.skipped, [{ reason: 'Already in this cadence', count: 1 }]);
  r = await api('POST', '/api/outreach/send', { ...PLAIN, lead_ids: [people[0]] });
  assert.equal(r.status, 400);
  assert.deepEqual(r.data.skipped, [{ reason: 'Already queued or in a cadence', count: 1 }]);
  assert.equal(await tick(), 'idle', 'nothing goes out before the cadence starts');

  r = await api('POST', `/api/cadences/${id}/start`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.cadence.status, 'active');

  // Four first emails, split evenly between versions A and B.
  const before = smtp.state.sent.length;
  for (let i = 0; i < 4; i += 1) assert.equal(await tick(), 'sent');
  assert.equal(await tick(), 'idle', 'the call waits for you: the sender never touches it');
  const firsts = smtp.state.sent.slice(before);
  const { rows: outs } = await db.query(
    `SELECT m.to_email, m.subject, m.body_text, v.label FROM messages m JOIN step_variants v ON v.id = m.variant_id
     WHERE m.campaign_id = $1 ORDER BY m.id`,
    [id],
  );
  assert.deepEqual(outs.map((o) => o.label).sort(), ['A', 'A', 'B', 'B']);
  for (const o of outs) {
    const sent = firsts.find((m) => m.envelope.to[0] === o.to_email);
    assert.equal(sent.parsed.subject, o.subject);
    assert.match(o.subject, o.label === 'A' ? /^Quick idea for Cadtest \d$/ : /^A thought for Cadtest \d$/);
    assert.match(o.body_text, /unsubscribe/, 'the whole email is kept for the person’s timeline');
  }

  // Everyone now waits on the call, due in about a day.
  r = await api('GET', `/api/cadences/${id}/people`);
  assert.equal(r.data.total, 4);
  assert.ok(r.data.people.every((p) => p.step === 2 && p.next_kind === 'call' && p.state === 'waiting'));
  const clOf = async (leadId) => (await db.one('SELECT id FROM campaign_leads WHERE campaign_id = $1 AND lead_id = $2', [id, leadId])).id;
  const [cl1, cl2, cl3, cl4] = await Promise.all(people.map(clOf));
  await db.query(`UPDATE campaign_leads SET next_send_at = NOW() - INTERVAL '1 minute' WHERE id = ANY($1)`, [[cl1, cl2]]);
  r = await api('GET', '/api/cadences/tasks');
  assert.deepEqual(r.data.tasks.map((t) => [t.id, t.kind, t.cadence_name, t.notes]).sort(), [
    [cl1, 'call', 'Brands cadence', 'Call the studio and ask for Jo.'], [cl2, 'call', 'Brands cadence', 'Call the studio and ask for Jo.'],
  ].sort());
  r = await api('GET', `/api/cadences/${id}/people?view=tasks`);
  assert.equal(r.data.total, 2);
  assert.equal(r.data.counts.tasks, 2);
  r = await api('GET', '/api/cadences');
  assert.equal(r.data.cadences.find((c) => c.id === id).counts.tasks_due, 2);

  // Clicking Jo's email: where they're up to, what they got, and what's next.
  let p = (await api('GET', `/api/outreach/people/${cl1}`)).data;
  assert.equal(p.person.business_name, 'Cadtest 1');
  assert.equal(p.campaign.origin, 'cadence');
  assert.deepEqual(p.steps.map((s) => [s.name, s.state]), [['Email 1', 'sent'], ['Call', 'current'], ['Email 2', 'upcoming']]);
  assert.ok(['A', 'B'].includes(p.steps[0].version));
  assert.equal(p.state, 'task_due');
  assert.deepEqual(p.actions, { pause: true, resume: false, skip: true, done: true, remove: true });
  assert.deepEqual(p.timeline.map((t) => t.type), ['event', 'email_out']);
  assert.match(p.timeline[1].body, /^Hi Jo,/);

  // The call is done: the next email is due after its wait (3 days).
  r = await api('POST', `/api/outreach/people/${cl1}/done`, { note: 'Spoke to Jo, send the deck' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  p = (await api('GET', `/api/outreach/people/${cl1}`)).data;
  assert.deepEqual(p.steps.map((s) => s.state), ['sent', 'done', 'current']);
  assert.equal(p.steps[1].note, 'Spoke to Jo, send the deck');
  assert.ok(new Date(p.steps[2].at) > new Date(Date.now() + 2 * 86400000));
  assert.equal((await api('POST', `/api/outreach/people/${cl1}/done`)).status, 400, 'their next step is an email: it goes by itself');
  // Skipping the call moves someone on the same way.
  assert.equal((await api('POST', `/api/outreach/people/${cl2}/skip`)).status, 200);
  p = (await api('GET', `/api/outreach/people/${cl2}`)).data;
  assert.deepEqual(p.steps.map((s) => s.state), ['sent', 'skipped', 'current']);

  // The second email replies in the same thread as the first, quoting it.
  await db.query('UPDATE campaign_leads SET next_send_at = NOW() WHERE id = ANY($1)', [[cl1, cl2]]);
  await mods.inbox.syncInbox(); // later emails wait for a freshly checked inbox
  assert.equal(await tick(), 'sent');
  assert.equal(await tick(), 'sent');
  for (const m of smtp.state.sent.slice(-2)) {
    const first = firsts.find((x) => x.envelope.to[0] === m.envelope.to[0]);
    assert.equal(m.parsed.subject, `Re: ${first.parsed.subject}`);
    assert.equal(m.parsed.inReplyTo, first.parsed.messageId);
    assert.match(m.parsed.text, /wrote:/);
  }
  for (const cl of [cl1, cl2]) assert.equal((await db.one('SELECT status FROM campaign_leads WHERE id = $1', [cl])).status, 'completed');

  // Pausing someone holds them; the task list leaves them out.
  assert.equal((await api('POST', `/api/outreach/people/${cl3}/pause`)).status, 200);
  await db.query('UPDATE campaign_leads SET next_send_at = NOW() - INTERVAL \'1 minute\' WHERE id = $1', [cl3]);
  r = await api('GET', '/api/cadences/tasks');
  assert.ok(!r.data.tasks.some((t) => t.id === cl3));
  r = await api('GET', `/api/cadences/${id}/people?view=paused`);
  assert.deepEqual(r.data.people.map((x) => [x.id, x.state]), [[cl3, 'paused']]);

  // Person 4 replies to their first email: the reply is credited to the version they got.
  const first4 = firsts.find((m) => m.envelope.to[0] === 'jo@cadtest4.com.au');
  imap.receive({
    from: 'Jo <jo@cadtest4.com.au>', subject: `Re: ${first4.parsed.subject}`, text: 'Yes please, Thursday works.',
    inReplyTo: first4.parsed.messageId, references: first4.parsed.messageId,
  });
  const synced = await mods.inbox.syncInbox();
  assert.equal(synced.counts.reply, 1);
  assert.equal((await db.one('SELECT status FROM campaign_leads WHERE id = $1', [cl4])).status, 'replied');
  const label4 = outs.find((o) => o.to_email === 'jo@cadtest4.com.au').label;
  let res = (await api('GET', `/api/cadences/${id}/results`)).data;
  const r1 = res.steps[0];
  assert.deepEqual(r1.versions.map((v) => [v.label, v.sent, v.replies]), [['A', 2, label4 === 'A' ? 1 : 0], ['B', 2, label4 === 'B' ? 1 : 0]]);
  assert.equal(r1.verdict.state, 'too_early');
  assert.equal(res.steps[1].done, 1);
  assert.equal(res.steps[1].skipped, 1);
  assert.equal(res.steps[2].sent, 2);
  assert.equal(res.totals.replied, 1);
  p = (await api('GET', `/api/outreach/people/${cl4}`)).data;
  assert.equal(p.state, 'replied');
  assert.deepEqual(p.steps.map((s) => s.state), ['sent', 'not_reached', 'not_reached']);
  assert.equal(p.timeline.at(-1).type, 'email_in');
  assert.match(p.timeline.at(-1).body, /Thursday works/);

  // Steps change mid-way: dropping the call moves person 3 on to the email, due after its wait.
  steps = (await api('GET', `/api/cadences/${id}`)).data.steps;
  r = await api('PUT', `/api/cadences/${id}`, { steps: [steps[0], steps[2]] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const moved = await db.one('SELECT next_step, status FROM campaign_leads WHERE id = $1', [cl3]);
  assert.deepEqual([moved.next_step, moved.status], [2, 'in_progress']);
  for (const cl of [cl1, cl2]) assert.equal((await db.one('SELECT status FROM campaign_leads WHERE id = $1', [cl])).status, 'completed', 'finished people stay finished');
  // A running cadence can't be saved with a broken email.
  steps = r.data.steps;
  r = await api('PUT', `/api/cadences/${id}`, { steps: [steps[0], { ...steps[1], variants: [{ ...steps[1].variants[0], body_text: '' }] }] });
  assert.equal(r.status, 400);
  assert.match(r.data.message, /no text/);

  // Picking the winner switches the other version off; a version that was sent is kept for the results.
  const b = steps[0].variants.find((v) => v.label === 'B');
  r = await api('POST', `/api/cadences/${id}/steps/${steps[0].id}/winner`, { variant_id: b.id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.steps[0].variants.map((v) => [v.label, v.active]), [['A', false], ['B', true]]);
  r = await api('PUT', `/api/cadences/${id}`, { steps: [{ ...r.data.steps[0], variants: [b, { subject: 'New idea for {{company}}', body_text: versionB.body_text }] }, r.data.steps[1]] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.steps[0].variants.map((v) => v.label), ['B', 'C'], 'a new version never reuses a letter');
  assert.deepEqual(r.data.steps[0].removed_versions.map((v) => [v.label, v.sent]), [['A', 2]]);
  res = (await api('GET', `/api/cadences/${id}/results`)).data;
  assert.deepEqual(res.steps[0].versions.map((v) => [v.label, v.sent, v.removed]), [['B', 2, false], ['C', 0, false], ['A', 2, true]]);

  // History: cadence rows open the person; "Cancel queued" leaves cadences alone.
  const h = (await api('GET', `/api/outreach/history?campaign=${id}`)).data;
  assert.ok(h.sends.length === 4 && h.sends.every((x) => x.cadence));
  const extra = await insertLead(db, {
    company: 'Cadtest 5', domain: 'cadtest5.com.au', website_url: 'https://cadtest5.com.au/', vertical: 'fashion', lead_type: 'indie_brand',
    email: 'jo@cadtest5.com.au', email_role: 'personal', first_name: 'Jo', quality_score: 70, source: 'overture',
  });
  assert.equal((await api('POST', `/api/cadences/${id}/people`, { lead_ids: [extra] })).data.added, 1);
  await api('POST', '/api/outreach/queue/clear', { follow_ups: false });
  assert.equal((await db.one('SELECT status FROM campaign_leads WHERE campaign_id = $1 AND lead_id = $2', [id, extra])).status, 'pending');

  // Ending stops everyone still in it; a cadence that has sent emails is kept (not deleted).
  r = await api('POST', `/api/cadences/${id}/end`);
  assert.equal(r.data.cadence.status, 'completed');
  assert.equal((await db.one(`SELECT COUNT(*)::int AS n FROM campaign_leads WHERE campaign_id = $1 AND status IN ('pending', 'in_progress')`, [id])).n, 0);
  assert.equal((await api('DELETE', `/api/cadences/${id}`)).status, 400);
  r = await api('POST', '/api/cadences', { copy_of: id });
  assert.equal(r.status, 201);
  assert.equal(r.data.cadence.name, 'Copy of Brands cadence');
  assert.deepEqual(r.data.steps.map((s) => s.variants.map((v) => [v.label, v.active])), [[['A', true], ['B', true]], [['A', true]]]);
  assert.equal((await api('DELETE', `/api/cadences/${r.data.cadence.id}`)).status, 200, 'a cadence that never sent can be deleted');
});

test('a person’s progress dates later steps on sending days, the way the sender will schedule them', { skip }, async () => {
  await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' });
  const policy = await import('../src/email/policy.js');
  const { one } = mods.db;
  const tz = 'Australia/Sydney';
  // The real sending days: Monday to Friday, without NSW public holidays or the Christmas break.
  const keep = (await mods.settings.getSettings({ fresh: true })).sending;
  const sending = { days: [1, 2, 3, 4, 5], start_time: '08:30', end_time: '17:00', skip_public_holidays: true, quiet_enabled: true, quiet_start: '12-22', quiet_end: '01-05' };
  assert.equal((await api('PUT', '/api/settings', { sending })).status, 200);
  try {
    const camp = await one(`INSERT INTO campaigns (name, origin, status) VALUES ('Dates test', 'cadence', 'active') RETURNING id`);
    // An email, a call a day later, then emails 3 and 4 days apart.
    for (const [order, kind, delay] of [[1, 'email', 0], [2, 'call', 1], [3, 'email', 3], [4, 'email', 4]]) {
      await one(
        'INSERT INTO campaign_steps (campaign_id, step_order, kind, delay_days, subject, body_text) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
        [camp.id, order, kind, delay, order === 1 ? 'Hello' : '', kind === 'email' ? 'Hi,\n\nA thought.' : ''],
      );
    }
    // Someone whose call is due at `due`: when their next two emails are expected.
    const upcoming = async (n, due) => {
      const lead = await one(
        `INSERT INTO leads (company, domain, website_url, email, vertical, status) VALUES ($1, $2, $3, $4, 'fashion', 'contacted') RETURNING id`,
        [`Datestest ${n}`, `datestest${n}.com.au`, `https://datestest${n}.com.au/`, `hi@datestest${n}.com.au`],
      );
      const cl = await one(
        `INSERT INTO campaign_leads (campaign_id, lead_id, email, status, next_step, next_send_at) VALUES ($1, $2, $3, 'in_progress', 2, $4) RETURNING id`,
        [camp.id, lead.id, `hi@datestest${n}.com.au`, due],
      );
      const r = await api('GET', `/api/outreach/people/${cl.id}`);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual(r.data.steps.map((s) => s.state), ['passed', 'current', 'upcoming', 'upcoming']);
      return r.data.steps.slice(2).map((s) => new Date(s.at));
    };
    const at10am = (date) => policy.zonedTimeToUtc(...date.split('-').map(Number), 10, 0, tz);
    const local = (d) => policy.zonedParts(d, tz);
    const sendingDay = (d) => sending.days.includes(local(d).weekday) && !policy.dayOffReason(local(d), sending);

    // A call due on Thursday 23 January 2031: 3 days on is a Sunday, and the Monday is Australia Day (observed).
    let est = await upcoming(1, at10am('2031-01-23'));
    assert.deepEqual(est.map((d) => local(d).dateKey), ['2031-01-28', '2031-02-03']);
    // Due on Friday 19 December 2031: the next email waits for the end of the Christmas break.
    est = await upcoming(2, at10am('2031-12-19'));
    assert.deepEqual(est.map((d) => local(d).dateKey), ['2032-01-06', '2032-01-12']);
    // A call 10 days overdue: the steps after it can't come before it's done, so not before today.
    const now = Date.now();
    est = await upcoming(3, new Date(now - 10 * 86400000));
    assert.ok(est[0] > now + 2 * 86400000, `the first estimate is ${est[0].toISOString()}`);
    assert.ok(est[1] - est[0] > 3 * 86400000, 'and the next one waits its days after it');
    for (const d of est) assert.ok(sendingDay(d), `${local(d).dateKey} is a sending day`);
  } finally {
    await api('PUT', '/api/settings', { sending: Object.fromEntries(Object.keys(sending).map((k) => [k, keep[k]])) });
  }
});

test('importing an Apollo export fills in leads you already have instead of skipping them', { skip }, async () => {
  await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' });
  const { insertLead } = await import('../src/scraper/evaluate.js');
  const { addSuppression } = await import('../src/email/suppress.js');
  const lead = async (id) => (await mods.db.query('SELECT * FROM leads WHERE id = $1', [id])).rows[0];
  const byDomain = async (domain) => (await mods.db.query('SELECT * FROM leads WHERE domain = $1', [domain])).rows[0];
  // Leads the finder found earlier (all made up).
  const hello = await insertLead(mods.db, {
    company: 'Imptest Hello', domain: 'imptest-hello.com.au', website_url: 'https://imptest-hello.com.au/', vertical: 'fashion',
    email: 'hello@imptest-hello.com.au', email_role: 'general', email_status: 'mx_ok', source: 'overture',
    emails: [{ email: 'hello@imptest-hello.com.au', role: 'general', source_url: 'https://imptest-hello.com.au/contact' }],
  });
  await mods.db.query("UPDATE leads SET notes = 'Met at the fair', personal_line = 'Loved the show.', tags = '{vip}' WHERE id = $1", [hello]);
  const contacted = await insertLead(mods.db, {
    company: 'Imptest Contacted', domain: 'imptest-contacted.com.au', email: 'info@imptest-contacted.com.au', email_role: 'general', source: 'overture',
  });
  await mods.db.query("UPDATE leads SET status = 'contacted', last_contacted_at = NOW() WHERE id = $1", [contacted]);
  const named = await insertLead(mods.db, {
    company: 'Imptest Named', domain: 'imptest-named.com.au', email: 'chloe@imptest-named.com.au', email_role: 'personal', first_name: 'Chloe',
    contact_name: 'Chloe', source: 'overture', // the name the finder guessed from the address
  });
  const variant = await insertLead(mods.db, { company: 'Imptest Variant', domain: 'imptest-variant.com.au', source: 'overture' });
  await addSuppression({ email: 'jack@imptest-optout.com.au', reason: 'unsubscribed', source: 'test' });

  const header = ['First Name', 'Last Name', 'Title', 'Company Name', 'Company Name for Emails', 'Email', 'Email Status', 'Corporate Phone',
    'Person Linkedin Url', 'Website', 'Company Linkedin Url', 'City', 'State', 'Country', 'Company City', 'Company State', 'Company Country',
    'Industry', 'Email Bounced', 'Apollo Contact Id', 'Apollo Account Id'];
  const person = (first, last, title, company, email, status, website, extra = {}) => ({
    'First Name': first, 'Last Name': last, Title: title, 'Company Name': company, 'Company Name for Emails': company, Email: email,
    'Email Status': status, 'Corporate Phone': '+61 2 9000 0000', 'Person Linkedin Url': `http://www.linkedin.com/in/${first.toLowerCase()}-test`,
    Website: website, 'Company Linkedin Url': `http://www.linkedin.com/company/${company.toLowerCase().replace(/\s+/g, '-')}`, City: 'Sydney',
    State: 'New South Wales', Country: 'Australia', 'Company City': 'Sydney', 'Company State': 'New South Wales', 'Company Country': 'Australia',
    Industry: 'apparel & fashion', 'Email Bounced': 'false', 'Apollo Contact Id': `c-${first}`, 'Apollo Account Id': `a-${company}`, ...extra,
  });
  const rows = [
    person('Ava', 'Stone', 'Founder', 'Imptest Hello', 'ava@imptest-hello.com.au', 'Verified', 'http://www.imptest-hello.com.au'),
    person('Ben', 'Cole', 'Marketing Manager', 'Imptest Contacted', 'ben@imptest-contacted.com.au', 'Verified', 'http://www.imptest-contacted.com.au'),
    person('Chloe', 'Park', 'Creative Director', 'Imptest Named', 'chloe@imptest-named.com.au', 'Verified', 'http://www.imptest-named.com.au'),
    person('Dan', 'Wu', 'Head of Brand', 'Imptest Named', 'dan.wu@imptest-named.com.au', 'Verified', 'http://www.imptest-named.com.au'),
    // Their website is the .com, the lead the finder made is the .com.au.
    person('Eve', 'Hart', 'Owner', 'Imptest Variant', 'eve@imptest-variant.com.au', 'Verified', 'http://www.imptest-variant.com'),
    person('Fay', 'Moss', 'Owner', 'Imptest Atelier', 'fay@imptest-new.com.au', 'Verified', 'http://www.imptest-new.com.au',
      { 'Company City': 'Paddington', Industry: 'luxury goods & jewelry' }),
    person('Gus', 'Hale', 'Studio Manager', 'Imptest Atelier', 'gus@imptest-new.com.au', 'Unverified', 'http://www.imptest-new.com.au'),
    person('Hana', 'Ito', 'Director', 'Imptest Unverified', 'hana@imptest-unverified.com.au', 'Unverified', 'http://www.imptest-unverified.com.au'),
    person('Ivy', 'Lane', 'Founder', 'Imptest Bounce', 'ivy@imptest-bounce.com.au', 'Verified', 'http://www.imptest-bounce.com.au', { 'Email Bounced': 'true' }),
    person('Jack', 'Reed', 'Founder', 'Imptest Optout', 'jack@imptest-optout.com.au', 'Verified', 'http://www.imptest-optout.com.au'),
    person('Kim', 'Ray', 'Founder', 'Imptest Melbourne', 'kim@imptest-melb.com.au', 'Verified', 'http://www.imptest-melb.com.au',
      { City: 'Melbourne', State: 'Victoria', 'Company City': 'Melbourne', 'Company State': 'Victoria' }),
    person('Leo', 'Grant', 'Founder', 'Imptest Noreply', 'noreply@imptest-noreply.com.au', 'Verified', 'http://www.imptest-noreply.com.au'),
  ];
  const quote = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const csv = (cols, list) => [cols.map(quote).join(','), ...list.map((r) => cols.map((k) => quote(String(r[k] ?? ''))).join(','))].join('\n');
  const upload = async (text) => {
    const form = new FormData();
    form.append('file', new Blob([text], { type: 'text/csv' }), 'apollo-contacts-export.csv');
    return api('POST', '/api/leads/import', form, { raw: true });
  };
  const made = [];
  try {
    const first = await upload(csv(header, rows));
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.deepEqual(first.data, {
      total: 12, added: 5, updated: 4, unchanged: 0, contacts_added: 7, emails_set: 2, unverified: 2, source: 'Apollo',
      skipped: { 'outside Sydney': 1 },
      held: { 'bounced or invalid in Apollo': 1, 'unsubscribed or bounced here before': 1, 'no-reply or similar': 1 },
    });

    // A general inbox that's never been emailed gives way to the named person; notes, personal line and tags stay.
    const h = await lead(hello);
    assert.equal(h.email, 'ava@imptest-hello.com.au');
    assert.equal(h.email_role, 'personal');
    assert.equal(h.email_status, 'unchecked');
    assert.equal(h.first_name, 'Ava');
    assert.equal(h.contact_name, 'Ava Stone, Founder');
    assert.equal(h.notes, 'Met at the fair');
    assert.equal(h.personal_line, 'Loved the show.');
    assert.equal(h.vertical, 'fashion');
    assert.equal(h.phone, '+61 2 9000 0000');
    assert.equal(h.linkedin, 'http://www.linkedin.com/company/imptest-hello');
    assert.deepEqual(h.tags, ['vip', 'apollo']);
    assert.deepEqual(h.emails.map((e) => e.email), ['hello@imptest-hello.com.au', 'ava@imptest-hello.com.au'], 'hello@ kept as another address');
    assert.deepEqual(h.emails[1], {
      email: 'ava@imptest-hello.com.au', role: 'personal', name: 'Ava Stone', title: 'Founder',
      linkedin: 'http://www.linkedin.com/in/ava-test', source: 'apollo', verified: true,
    });

    // A lead that's been emailed keeps its address; the person is saved beside it.
    const c = await lead(contacted);
    assert.equal(c.email, 'info@imptest-contacted.com.au');
    assert.equal(c.status, 'contacted');
    assert.equal(c.first_name, null);
    assert.deepEqual(c.emails.map((e) => [e.email, e.name, e.title]), [['ben@imptest-contacted.com.au', 'Ben Cole', 'Marketing Manager']]);

    // A lead that already goes to a person keeps them, and learns their surname and role; a colleague is saved too.
    const n = await lead(named);
    assert.equal(n.email, 'chloe@imptest-named.com.au');
    assert.equal(n.first_name, 'Chloe');
    assert.equal(n.contact_name, 'Chloe Park, Creative Director');
    assert.deepEqual(n.emails.map((e) => [e.email, e.role, e.name]), [
      ['chloe@imptest-named.com.au', 'personal', 'Chloe Park'], // the main address's person, kept in the list too
      ['dan.wu@imptest-named.com.au', 'personal', 'Dan Wu'],
    ]);

    // Found under the .com.au though the file says .com; a lead with no address gets this one.
    const v = await lead(variant);
    assert.equal(v.email, 'eve@imptest-variant.com.au');
    assert.equal(v.first_name, 'Eve');
    assert.equal(await byDomain('imptest-variant.com'), undefined, 'no second lead for the .com');

    // New businesses: the verified person is who outreach goes to; an unverified colleague is kept, not emailed.
    const f = await byDomain('imptest-new.com.au');
    made.push(f.id);
    assert.equal(f.company, 'Imptest Atelier');
    assert.equal(f.email, 'fay@imptest-new.com.au');
    assert.equal(f.first_name, 'Fay');
    assert.equal(f.contact_name, 'Fay Moss, Owner');
    assert.equal(f.suburb, 'Paddington');
    assert.equal(f.vertical, 'luxury');
    assert.equal(f.category, 'Luxury goods & jewelry');
    assert.equal(f.source, 'import');
    assert.equal(f.city, 'Sydney');
    assert.deepEqual(f.tags, ['apollo']);
    assert.deepEqual(f.emails.map((e) => [e.email, e.verified]), [['fay@imptest-new.com.au', true], ['gus@imptest-new.com.au', false]]);
    const u = await byDomain('imptest-unverified.com.au');
    made.push(u.id);
    assert.equal(u.email, null, 'an unverified address is never made the one outreach goes to');
    assert.equal(u.contact_name, null);
    assert.deepEqual(u.emails.map((e) => [e.email, e.name, e.verified]), [['hana@imptest-unverified.com.au', 'Hana Ito', false]]);
    for (const domain of ['imptest-bounce.com.au', 'imptest-optout.com.au', 'imptest-noreply.com.au']) {
      const l = await byDomain(domain);
      made.push(l.id);
      assert.equal(l.email, null, domain);
      assert.deepEqual(l.emails, [], domain);
    }
    assert.equal(await byDomain('imptest-melb.com.au'), undefined, 'not meetable in Sydney');

    // Each row's person goes on the lead's People list, with the file's own verdict on their address.
    const peopleOf = async (id) => (await mods.db.query(
      'SELECT full_name, title, source, linkedin_url, email, verification, verified_by, published_url FROM contacts WHERE lead_id = $1 ORDER BY id', [id],
    )).rows;
    assert.deepEqual(await peopleOf(hello), [{
      full_name: 'Ava Stone', title: 'Founder', source: 'apollo', linkedin_url: 'https://www.linkedin.com/in/ava-test', email: 'ava@imptest-hello.com.au',
      verification: 'verified', verified_by: 'file', published_url: null,
    }]);
    assert.deepEqual((await peopleOf(named)).map((x) => [x.full_name, x.title]), [['Chloe Park', 'Creative Director'], ['Dan Wu', 'Head of Brand']]);
    assert.deepEqual((await peopleOf(u.id)).map((x) => [x.full_name, x.email, x.verification]), [['Hana Ito', 'hana@imptest-unverified.com.au', 'unverified']]);

    // The same file again: nothing new, so nothing changes.
    const again = await upload(csv(header, rows));
    assert.deepEqual(again.data, {
      total: 12, added: 0, updated: 0, unchanged: 11, contacts_added: 0, emails_set: 0, unverified: 0, source: 'Apollo',
      skipped: { 'outside Sydney': 1 },
      held: { 'bounced or invalid in Apollo': 1, 'unsubscribed or bounced here before': 1, 'no-reply or similar': 1 },
    });
    assert.deepEqual((await lead(hello)).emails, h.emails);
    assert.equal((await peopleOf(hello)).length, 1, 'nobody is saved twice');

    // A file with the app's own columns merges the same way: the new address is saved on the lead it belongs to. With
    // no status column, it isn't marked verified.
    const own = await upload('company,email,website,notes\nImptest Hello,press@imptest-hello.com.au,imptest-hello.com.au,From a list\n');
    assert.equal(own.data.source, null);
    assert.equal(own.data.updated, 1);
    assert.equal(own.data.added, 0);
    assert.equal(own.data.unverified, 1, 'a file with no status column marks nothing verified');
    const h2 = await lead(hello);
    assert.equal(h2.email, 'ava@imptest-hello.com.au', 'a named person isn’t swapped for press@');
    assert.equal(h2.notes, 'Met at the fair', 'notes are never overwritten');
    assert.deepEqual(h2.emails.at(-1), { email: 'press@imptest-hello.com.au', role: 'marketing', source: 'import', verified: false });

    // A new business from a plain list: saved, but not emailed, until the address is marked verified or picked by hand.
    const plain = await upload('company,email,website\nImptest Plain,mia@imptest-plain.com.au,imptest-plain.com.au\n');
    assert.equal(plain.data.added, 1, JSON.stringify(plain.data));
    assert.equal(plain.data.unverified, 1);
    const p = await byDomain('imptest-plain.com.au');
    made.push(p.id);
    assert.equal(p.email, null, 'an address the file doesn’t mark verified is never the one outreach goes to');
    assert.deepEqual(p.emails.map((e) => [e.email, e.verified]), [['mia@imptest-plain.com.au', false]]);
    // Apollo's "likely to engage" isn't a check either.
    const likely = await upload(csv(header, [person('Nia', 'Ford', 'Founder', 'Imptest Likely', 'nia@imptest-likely.com.au', 'Likely to engage', 'http://www.imptest-likely.com.au')]));
    assert.equal(likely.data.unverified, 1, JSON.stringify(likely.data));
    const lk = await byDomain('imptest-likely.com.au');
    made.push(lk.id);
    assert.equal(lk.email, null);
    // The same list with a status column saying it's verified: now it's the address outreach goes to.
    const marked = await upload('company,email,website,Email Status\nImptest Plain,mia@imptest-plain.com.au,imptest-plain.com.au,verified\n');
    assert.equal(marked.data.unverified, 0, JSON.stringify(marked.data));
    const p2 = await lead(p.id);
    assert.equal(p2.email, 'mia@imptest-plain.com.au');
    assert.deepEqual(p2.emails.map((e) => [e.email, e.verified]), [['mia@imptest-plain.com.au', true]]);

    // No file: a clear message.
    const empty = await api('POST', '/api/leads/import', null);
    assert.equal(empty.status, 400);
  } finally {
    await mods.db.query('DELETE FROM leads WHERE id = ANY($1)', [[hello, contacted, named, variant, ...made]]);
    await mods.db.query("DELETE FROM suppressions WHERE email = 'jack@imptest-optout.com.au'");
  }
});

test('booking page: connect Google Calendar, free times, book, move, cancel, and changes made in the calendar', { skip }, async () => {
  const { db, bookings } = mods;
  const site = { Origin: 'https://www.humanstudios.co' };
  const from = (ip) => ({ ...site, 'X-Forwarded-For': ip }); // each visitor has their own limit
  const fresh = () => bookings.forgetBusyTimes(); // Google is asked at most once a minute for the page
  // Signed in, with the Google OAuth client saved (as the Gmail walkthrough leaves it).
  assert.equal((await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' })).status, 200);
  if (!(await api('GET', '/api/gmail/status')).data.clientConfigured) {
    assert.equal((await api('POST', '/api/gmail/client', { client_id: mock.state.clientId, client_secret: mock.state.clientSecret })).status, 200);
  }

  // Before the calendar is connected, the page says booking isn't open (and gives the email address).
  let r = await api('GET', '/api/public/booking', null, { headers: site });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://www.humanstudios.co');
  assert.equal(r.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.deepEqual([r.data.open, r.data.reason, r.data.email], [false, 'not_connected', 'hello@humanstudios.co']);
  // Other websites are turned away; the browser's preflight check is answered.
  assert.equal((await api('GET', '/api/public/booking', null, { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await api('GET', '/api/public/booking', null, { headers: { Origin: 'https://another-store.myshopify.com' } })).status, 403, 'another Shopify store');
  assert.equal((await api('GET', '/api/public/booking', null, { headers: { Origin: 'https://7rmvf0-kh.myshopify.com' } })).status, 200, 'the shop’s own Shopify address');
  r = await api('OPTIONS', '/api/public/booking', null, { headers: { ...site, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
  assert.equal(r.status, 204);
  assert.match(r.headers.get('access-control-allow-methods'), /POST/);
  assert.match(r.headers.get('access-control-allow-headers'), /Content-Type/i);

  // The scheduler script the booking page loads, and the app's own copy of the page: no other company's name.
  r = await api('GET', '/book/widget.js');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /javascript/);
  assert.equal(r.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.match(r.data, /data-hs-booking/);
  // Keyboard and screen-reader use (checked in a browser with Playwright; this keeps them in the script): the month's
  // days are one Tab stop that the arrow keys move within, and fields that need fixing are marked aria-invalid.
  for (const part of [/tabindex="' \+ \(key === stop \? '0' : '-1'\)/, /'ArrowRight'/, /aria-invalid/, /aria-describedby/]) assert.match(r.data, part);
  r = await api('GET', '/book');
  assert.equal(r.status, 200);
  assert.match(r.data, /<div data-hs-booking/);
  assert.match(r.data, /noindex/);
  for (const text of [(await api('GET', '/book/widget.js')).data, r.data]) assert.doesNotMatch(text, /cal\.com|calendly/i);

  // Settings → Booking: connect Google Calendar with the same OAuth client as Gmail.
  let setup = (await api('GET', '/api/booking/setup')).data;
  assert.deepEqual([setup.calendar.connected, setup.calendar.clientConfigured], [false, true]);
  assert.equal(setup.widget.scriptUrl, 'https://outreach.example.test/book/widget.js');
  const signIn = async () => {
    const c = await api('POST', '/api/booking/calendar/connect');
    assert.equal(c.status, 200);
    return new URL(c.data.url);
  };
  let url = await signIn();
  assert.deepEqual(url.searchParams.get('scope').split(' ').sort(), [
    'email', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.freebusy', 'openid',
  ]);
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://outreach.example.test/api/gmail/oauth/callback');
  let cb = await api('GET', `/api/gmail/oauth/callback?code=cal-no-scope&state=${encodeURIComponent(url.searchParams.get('state'))}`);
  assert.equal(cb.status, 302);
  assert.match(cb.headers.get('location'), /^\/settings\/booking\?calendar=error/, 'a sign-in without the calendar permission is refused');
  url = await signIn();
  const bookingLink = async () => (await api('GET', '/api/settings')).data.settings.sender.booking_url;
  assert.equal(await bookingLink(), mods.settings.CAL_BOOKING_URL, 'emails keep the cal.com link until the calendar works');
  cb = await api('GET', `/api/gmail/oauth/callback?code=cal-code&state=${encodeURIComponent(url.searchParams.get('state'))}`);
  assert.equal(cb.headers.get('location'), '/settings/booking?calendar=connected&email=studio%40humanstudios.co');
  setup = (await api('GET', '/api/booking/setup')).data;
  assert.deepEqual([setup.calendar.connected, setup.calendar.email, setup.calendar.check.ok], [true, 'studio@humanstudios.co', true]);
  assert.equal(await bookingLink(), mods.settings.BOOKING_PAGE_URL, 'from now on, emails link to the booking page');
  const stored = await db.one(`SELECT value FROM settings WHERE key = 'state:calendar_account'`);
  assert.ok(!JSON.stringify(stored.value).includes('rt-cal'), 'the lasting permission is stored encrypted');

  // Booking hours: bad ones are refused. 9am to 5pm for this test. The old limits (weekdays, notice,
  // days ahead, calls a day, the holiday switch) are gone: every date is open but past ones, holidays and
  // full ones, so whatever is sent for them is dropped.
  for (const bad of [{ end_time: '09:15' }, { locations: [] }, { locations: ['in_person'] }, { busy_calendars: 'not a calendar' }, { timezone: 'Mars/Base' }]) {
    assert.equal((await api('PUT', '/api/settings', { booking: bad })).status, 400, JSON.stringify(bad));
  }
  r = await api('PUT', '/api/settings', { booking: { start_time: '09:00', end_time: '17:00', title: 'Initial consultation <b>', days: [1], min_notice_hours: 48, max_days_ahead: 3, max_per_day: 1, skip_public_holidays: false } });
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.booking.title, 'Initial consultation b');
  for (const k of ['days', 'min_notice_hours', 'max_days_ahead', 'max_per_day', 'skip_public_holidays']) assert.ok(!(k in r.data.settings.booking), k);

  r = await api('GET', '/api/public/booking', null, { headers: site });
  assert.equal(r.data.open, true);
  assert.equal(r.data.duration, 30);
  assert.deepEqual(r.data.locations.map((l) => [l.key, l.label]), [['meet', 'Video call'], ['phone', 'Phone call']]);
  // Every weekday up to the end of the month a year ahead, from the next time that hasn't started.
  const sydneyDay = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(new Date(t));
  const [ty, tm] = sydneyDay(Date.now()).split('-').map(Number);
  assert.equal(r.data.until, new Date(Date.UTC(ty, tm + 12, 0)).toISOString().slice(0, 10));
  assert.equal(sydneyDay(r.data.slots.at(-1)).slice(0, 7), r.data.until.slice(0, 7), 'times right up to that month');
  assert.ok(Date.parse(r.data.slots[0]) > Date.now() && Date.parse(r.data.slots[0]) < Date.now() + 7 * 86400000, 'no notice needed');
  const weekdays = new Set(r.data.slots.map((x) => new Date(x).toLocaleDateString('en-US', { timeZone: 'Australia/Sydney', weekday: 'short' })));
  assert.deepEqual([...weekdays].sort(), ['Fri', 'Mon', 'Thu', 'Tue', 'Wed'], 'Saturdays and Sundays are closed');
  assert.ok(!r.data.slots.some((x) => sydneyDay(x).endsWith('-12-25')), 'Christmas Day is a public holiday');
  assert.ok(r.data.slots.length > 4000, `${r.data.slots.length} free times`);
  const later = r.data.slots.filter((x) => Date.parse(x) > Date.now() + 2 * 86400000);
  // Something already on the calendar takes its time out, this week or months ahead (another of Google's
  // 90-day parts), and a whole day of busy leaves that date with no time at all.
  const busyStart = later[5];
  const farStart = r.data.slots.find((x) => Date.parse(x) > Date.now() + 200 * 86400000);
  const fullDay = sydneyDay(r.data.slots.find((x) => Date.parse(x) > Date.now() + 300 * 86400000));
  const onFullDay = r.data.slots.filter((x) => sydneyDay(x) === fullDay);
  assert.ok(onFullDay.length >= 10, `${onFullDay.length} times on ${fullDay}`);
  const halfHourFrom = (x) => ({ start: x, end: new Date(Date.parse(x) + 30 * 60000).toISOString() });
  mock.state.calendar.busy = [halfHourFrom(busyStart), halfHourFrom(farStart),
    { start: onFullDay[0], end: new Date(Date.parse(onFullDay.at(-1)) + 30 * 60000).toISOString() }];
  fresh();
  r = await api('GET', '/api/public/booking', null, { headers: site });
  assert.ok(!r.data.slots.includes(busyStart));
  assert.ok(r.data.slots.includes(later[6]));
  assert.ok(!r.data.slots.includes(farStart), 'a busy time months ahead');
  assert.ok(!r.data.slots.some((x) => sydneyDay(x) === fullDay), 'a date with every time busy is closed');
  assert.ok(r.data.slots.some((x) => sydneyDay(x) > fullDay), 'and the dates after it stay open');

  // The times are kept ready (every minute), so a visitor never waits for Google. A year is asked about in
  // parts: Google answers about 90 days at a time at most (the stand-in refuses more, like Google).
  const busyCalls = () => mock.state.calendar.calls.filter((x) => x.path === 'freeBusy');
  const asks = () => busyCalls().length;
  let asked = asks();
  assert.equal((await bookings.keepTimesReady()).open, true);
  const parts = asks() - asked;
  assert.ok(parts >= 5, `${parts} parts`);
  const spans = busyCalls().slice(-parts).map((c) => [Date.parse(c.body.timeMin), Date.parse(c.body.timeMax)]);
  assert.ok(spans.every(([lo, hi]) => hi - lo <= 90 * 86400000));
  assert.ok(spans.every(([lo], i) => i === 0 || lo === spans[i - 1][1]), 'the parts follow on from each other');
  asked = asks();
  r = await api('GET', '/api/public/booking', null, { headers: site });
  assert.equal(asks(), asked, 'a visitor gets the times kept ready');
  assert.ok(!r.data.slots.includes(busyStart));
  // An older answer is shown at once while a newer one comes: here the busy time was removed in Google Calendar.
  const busyThen = mock.state.calendar.busy;
  mock.state.calendar.busy = [];
  bookings.ageBusyTimes(2 * 60 * 1000);
  r = await api('GET', '/api/public/booking', null, { headers: site });
  assert.ok(!r.data.slots.includes(busyStart), 'the answer kept is shown without waiting');
  for (let i = 0; i < 50 && !r.data.slots.includes(busyStart); i += 1) {
    await new Promise((done) => { setTimeout(done, 20); });
    r = await api('GET', '/api/public/booking', null, { headers: site });
  }
  assert.ok(r.data.slots.includes(busyStart), 'the newer answer comes in the background');
  assert.equal(asks(), asked + parts);
  // Ten minutes old is too old to show: the visitor waits for Google.
  mock.state.calendar.busy = busyThen;
  bookings.ageBusyTimes(11 * 60 * 1000);
  r = await api('GET', '/api/public/booking', null, { headers: site });
  assert.ok(!r.data.slots.includes(busyStart));
  assert.equal(asks(), asked + 2 * parts);

  // Visitors arriving together share one answer, worked out once and sent gzipped, instead of each one
  // having the year's times worked out for them (that took a gigabyte of memory at 200 at once).
  fresh();
  const builtBefore = bookings.sharedTimesBuilt();
  const together = await Promise.all(Array.from({ length: 40 }, (_, i) => api('GET', '/api/public/booking', null, { headers: from(`198.51.100.${i + 1}`) })));
  assert.ok(together.every((x) => x.status === 200));
  assert.equal(bookings.sharedTimesBuilt() - builtBefore, 1, 'worked out once for 40 visitors');
  assert.ok(together.every((x) => JSON.stringify(x.data.slots) === JSON.stringify(together[0].data.slots)));
  assert.ok(!together[0].data.slots.includes(busyStart));
  assert.equal(together[0].headers.get('content-encoding'), 'gzip');
  // A change to the booking hours shows at once.
  r = await api('PUT', '/api/settings', { booking: { start_time: '10:00' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('GET', '/api/public/booking', null, { headers: site });
  assert.ok(r.data.slots.every((x) => new Intl.DateTimeFormat('en-AU', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Australia/Sydney' }).format(new Date(x)) >= '10'));
  r = await api('PUT', '/api/settings', { booking: { start_time: '09:00' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));

  // A lead that was emailed, with a follow-up still to come.
  for (const d of ['booktest.com.au', 'other.example', 'gmail.com']) {
    await db.query(`INSERT INTO mx_cache (domain, ok, detail) VALUES ($1, TRUE, 'test') ON CONFLICT (domain) DO UPDATE SET ok = TRUE`, [d]);
  }
  const leadId = (await db.one(
    `INSERT INTO leads (company, domain, website_url, email, vertical, status, last_contacted_at)
     VALUES ('Booktest Atelier', 'booktest.com.au', 'https://booktest.com.au/', 'info@booktest.com.au', 'fashion', 'contacted', NOW()) RETURNING id`,
  )).id;
  const camp = (await db.one(`INSERT INTO campaigns (name, status) VALUES ('Booking test', 'active') RETURNING id`)).id;
  const clId = (await db.one(
    `INSERT INTO campaign_leads (campaign_id, lead_id, email, status, next_step) VALUES ($1, $2, 'info@booktest.com.au', 'in_progress', 2) RETURNING id`,
    [camp, leadId],
  )).id;
  await db.query(
    `INSERT INTO messages (direction, kind, campaign_id, campaign_lead_id, lead_id, to_email, subject) VALUES ('out', 'campaign', $1, $2, $3, 'info@booktest.com.au', 'Hello')`,
    [camp, clId, leadId],
  );

  // The form is checked.
  const pick = later[0];
  const form = { start: pick, name: 'Jane Doe', email: 'Jane@Booktest.com.au', company: 'Booktest Atelier', location: 'meet', notes: 'A new identity for spring.', time_zone: 'Australia/Sydney' };
  r = await api('POST', '/api/public/booking', { ...form, email: 'jane@' }, { headers: from('203.0.113.1') });
  assert.deepEqual([r.status, r.data.code], [400, 'email']);
  r = await api('POST', '/api/public/booking', { ...form, location: 'phone' }, { headers: from('203.0.113.1') });
  assert.deepEqual([r.status, r.data.code], [400, 'phone']);
  r = await api('POST', '/api/public/booking', { ...form, url: 'http://spam.example' }, { headers: from('203.0.113.1') });
  assert.equal(r.status, 400, 'the hidden field only bots fill in');
  r = await api('POST', '/api/public/booking', { ...form, start: new Date(Date.parse(pick) + 60000).toISOString() }, { headers: from('203.0.113.1') });
  assert.deepEqual([r.status, r.data.code], [409, 'slot_gone'], 'only the times offered can be booked');
  r = await api('POST', '/api/public/booking', { ...form, start: busyStart }, { headers: from('203.0.113.1') });
  assert.deepEqual([r.status, r.data.code], [409, 'slot_gone'], 'a busy time can’t be booked');
  assert.equal(await db.one('SELECT COUNT(*)::int AS n FROM bookings').then((x) => x.n), 0);
  assert.equal(mock.state.calendar.events.size, 0);
  r = await api('POST', '/api/public/booking', { ...form, start: busyStart }, { headers: from('203.0.113.1') });
  assert.equal(r.status, 409, 'a sixth try is allowed');
  r = await api('POST', '/api/public/booking', { ...form, start: busyStart }, { headers: from('203.0.113.1') });
  assert.equal(r.status, 429, 'six tries an hour from one visitor');

  // Booked: an event on the calendar with Jane invited and a Meet link; Google sends the invitation.
  r = await api('POST', '/api/public/booking', form, { headers: from('203.0.113.2') });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const { token } = r.data;
  assert.match(token, /^[\w-]{30,}$/);
  assert.deepEqual([r.data.booking.start, r.data.booking.email, r.data.booking.location], [pick, 'jane@booktest.com.au', 'meet']);
  assert.match(r.data.booking.meetUrl, /^https:\/\/meet\.example\.test\/evt\d+$/);
  const created = mock.state.calendar.calls.find((x) => x.method === 'POST' && x.path === 'calendars/primary/events');
  assert.deepEqual([created.query.sendUpdates, created.query.conferenceDataVersion], ['all', '1']);
  assert.deepEqual(created.body.attendees, [{ email: 'jane@booktest.com.au', displayName: 'Jane Doe' }]);
  assert.equal(created.body.summary, 'Initial consultation b: Human Studios × Booktest Atelier');
  assert.equal(created.body.start.dateTime, pick);
  assert.equal(created.body.start.timeZone, 'Australia/Sydney');
  assert.match(created.body.description, /A new identity for spring\./);
  assert.ok(created.body.description.includes(`https://www.humanstudios.co/pages/book-a-call?booking=${token}`));
  assert.doesNotMatch(JSON.stringify(created.body), /cal\.com/i);
  // Saved and matched to the lead by its website's domain; the lead's follow-up won't go.
  const row = await db.one('SELECT * FROM bookings WHERE email = $1', ['jane@booktest.com.au']);
  assert.equal(row.lead_id, leadId);
  assert.ok(!Object.values(row).includes(token), 'only a hash of the private link is kept');
  assert.equal((await db.one('SELECT status FROM leads WHERE id = $1', [leadId])).status, 'booked');
  assert.deepEqual(Object.values(await db.one('SELECT status, error FROM campaign_leads WHERE id = $1', [clId])), ['replied', 'Booked a call']);
  // A lead that booked isn't offered for new sends.
  const { blockReason } = await import('../src/email/recipients.js');
  assert.equal(blockReason(await db.one('SELECT * FROM leads WHERE id = $1', [leadId]), { suppressions: new Set() }), 'Booked a call');

  // The time is taken now, for everyone else.
  r = await api('GET', '/api/public/booking', null, { headers: site });
  assert.ok(!r.data.slots.includes(pick));
  r = await api('POST', '/api/public/booking', { ...form, email: 'sam@other.example' }, { headers: from('203.0.113.3') });
  assert.deepEqual([r.status, r.data.code], [409, 'slot_gone']);

  // The private link: see the call, move it (Google tells Jane), cancel it.
  assert.equal((await api('GET', '/api/public/booking/not-a-real-token-0000', null, { headers: site })).status, 404);
  r = await api('GET', `/api/public/booking/${token}`, null, { headers: site });
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.booking.status, r.data.canChange, r.data.booking.name], ['confirmed', true, 'Jane Doe']);
  assert.ok(r.data.slots.includes(pick), 'its own time is free to it');
  const newTime = later[10];
  r = await api('POST', `/api/public/booking/${token}/reschedule`, { start: newTime }, { headers: from('203.0.113.2') });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.booking.start, newTime);
  const patched = mock.state.calendar.calls.filter((x) => x.method === 'PATCH').at(-1);
  assert.deepEqual([patched.query.sendUpdates, patched.body.start.dateTime], ['all', newTime]);
  assert.deepEqual(Object.values(await db.one('SELECT start_at, reschedules FROM bookings WHERE id = $1', [row.id])).map(String), [String(new Date(newTime)), '1']);

  // The dashboard: the bookings list and the Admin page.
  r = await api('GET', '/api/bookings?scope=upcoming');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.bookings.map((b) => [b.name, b.lead_company, b.emailed, b.status]), [['Jane Doe', 'Booktest Atelier', true, 'confirmed']]);
  r = await api('GET', '/api/admin/overview');
  assert.equal(r.status, 200);
  assert.ok(r.data.totals.leads >= 1);
  assert.deepEqual([r.data.totals.booked, r.data.totals.booked_from_outreach, r.data.totals.upcoming], [1, 1, 1]);
  assert.deepEqual(r.data.funnel.map((f) => f.key), ['found', 'emailed', 'replied', 'booked']);
  assert.equal(r.data.weekly.length, 12);
  assert.equal(r.data.weekly.at(-1).booked, 1);
  assert.equal(r.data.upcoming[0].email, 'jane@booktest.com.au');
  assert.ok(r.data.recent.some((x) => x.kind === 'booked' && x.who === 'Booktest Atelier'));
  assert.equal(r.data.calendar.connected, true);
  r = await api('GET', '/api/admin/people?stage=booked');
  assert.deepEqual(r.data.people.map((p) => [p.company, p.stage, p.sent]), [['Booktest Atelier', 'booked', 1]]);
  assert.equal(r.data.counts.booked, 1);
  r = await api('GET', '/api/admin/people?search=booktest');
  assert.equal(r.data.total, 1);
  assert.equal((await api('GET', '/api/admin/overview', null, { headers: { Cookie: '' } })).status, 401, 'the Admin page needs the login');

  // Jane cancels: the event comes off the calendar (Google tells her) and the lead goes back to where it was.
  r = await api('POST', `/api/public/booking/${token}/cancel`, { reason: 'Timing changed' }, { headers: from('203.0.113.2') });
  assert.equal(r.status, 200);
  assert.equal(r.data.booking.status, 'cancelled');
  const deleted = mock.state.calendar.calls.filter((x) => x.method === 'DELETE').at(-1);
  assert.equal(deleted.query.sendUpdates, 'all');
  assert.deepEqual(Object.values(await db.one('SELECT status, cancelled_by, cancel_reason FROM bookings WHERE id = $1', [row.id])), ['cancelled', 'booker', 'Timing changed']);
  assert.deepEqual(Object.values(await db.one('SELECT status, booked_at FROM leads WHERE id = $1', [leadId])), ['contacted', null]);
  r = await api('GET', `/api/public/booking/${token}`, null, { headers: site });
  assert.deepEqual([r.data.booking.status, r.data.canChange], ['cancelled', false]);
  assert.equal((await api('POST', `/api/public/booking/${token}/reschedule`, { start: later[12] }, { headers: from('203.0.113.2') })).status, 409);

  // Changes made in Google Calendar itself: a call deleted there, declined by the guest, or moved.
  const book = async (start, email, ip) => {
    const res = await api('POST', '/api/public/booking', { ...form, start, email, company: '' }, { headers: from(ip) });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    return db.one('SELECT * FROM bookings WHERE email = $1 AND status = $2', [email.toLowerCase(), 'confirmed']);
  };
  const deletedThere = await book(later[20], 'ana@gmail.com', '203.0.113.4');
  const declined = await book(later[21], 'ben@gmail.com', '203.0.113.5');
  const moved = await book(later[22], 'cleo@gmail.com', '203.0.113.6');
  assert.equal(deletedThere.lead_id, null, 'a webmail address doesn’t match a lead by its domain');
  mock.state.calendar.events.get(deletedThere.calendar_event_id).status = 'cancelled';
  mock.state.calendar.events.get(declined.calendar_event_id).attendees[0].responseStatus = 'declined';
  const movedEvent = mock.state.calendar.events.get(moved.calendar_event_id);
  movedEvent.start = { dateTime: later[30] };
  movedEvent.end = { dateTime: new Date(Date.parse(later[30]) + 30 * 60000).toISOString() };
  assert.deepEqual(await bookings.syncBookings(), { checked: 3, changed: 3 });
  const after = async (b) => db.one('SELECT status, cancelled_by, cancel_reason, start_at FROM bookings WHERE id = $1', [b.id]);
  assert.deepEqual(Object.values(await after(deletedThere)).slice(0, 3), ['cancelled', 'calendar', 'Removed from Google Calendar']);
  assert.deepEqual(Object.values(await after(declined)).slice(0, 3), ['cancelled', 'calendar', 'They declined the invitation']);
  assert.equal((await after(moved)).start_at.toISOString(), later[30]);
  // Cancelled from the dashboard.
  r = await api('POST', `/api/bookings/${moved.id}/cancel`, { reason: 'Clash' });
  assert.deepEqual([r.status, r.data.booking.status, r.data.booking.cancelled_by], [200, 'cancelled', 'owner']);

  // What a visitor types goes into the invitation Google emails to the address they gave, so it carries no
  // links or other addresses, and only the start of a long note. The booking keeps all of it, for Admin.
  const eventsMade = () => mock.state.calendar.calls.filter((x) => x.method === 'POST' && x.path === 'calendars/primary/events');
  r = await api('POST', '/api/public/booking', {
    ...form,
    start: later[40],
    email: 'dee@gmail.com',
    name: 'Dee https://evil.example/win',
    company: 'Prize Co www.evil.example',
    website: 'evil.example/claim',
    phone: 'visit evil.example',
    notes: `Claim your prize at evil.example/claim or EVIL.COM, or write to win@evil.example. ${'More text. '.repeat(120)}`,
  }, { headers: from('203.0.113.7') });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const invite = eventsMade().at(-1).body;
  const ownLink = `https://www.humanstudios.co/pages/book-a-call?booking=${r.data.token}`;
  assert.ok(invite.description.includes(`To change or cancel: ${ownLink}`), 'our own link to change or cancel stays');
  const typed = `${invite.summary}\n${invite.description.replace(ownLink, '')}\n${JSON.stringify(invite.attendees)}`;
  assert.doesNotMatch(typed.replaceAll('dee@gmail.com', ''), /evil|https?:|www\.|@/i, typed);
  assert.equal(invite.summary, 'Initial consultation b: Human Studios × Prize Co');
  assert.deepEqual(invite.attendees, [{ email: 'dee@gmail.com', displayName: 'Dee' }]);
  assert.match(invite.description, /Notes: Claim your prize at \[link removed\] or \[link removed\], or write to \[link removed\] More text/);
  const noteLine = invite.description.split('\n').find((x) => x.startsWith('Notes: '));
  assert.ok(noteLine.length <= 300 && noteLine.endsWith('…'), noteLine);
  assert.doesNotMatch(invite.description, /Phone:|Website:/, 'no phone line without a phone number, and no website');
  const dee = await db.one('SELECT name, company, website, notes FROM bookings WHERE email = $1', ['dee@gmail.com']);
  assert.deepEqual([dee.name, dee.company, dee.website], ['Dee https://evil.example/win', 'Prize Co www.evil.example', 'evil.example/claim']);
  assert.ok(dee.notes.includes('evil.example/claim') && dee.notes.length > 1000, 'the full note is kept for Admin');

  // The booking page takes so many bookings in 24 hours; past that it turns people away, and Admin and
  // Settings → Booking say so (and when it takes them again).
  let limit = (await api('GET', '/api/admin/overview')).data.booking_limit;
  assert.deepEqual([limit.full, limit.last_day, limit.reopens_at], [false, 5, null]);
  for (let i = limit.last_day; i < limit.per_day; i += 1) {
    await db.query(
      `INSERT INTO bookings (token_hash, status, start_at, end_at, name, email, created_at)
       VALUES ($1, 'cancelled', NOW(), NOW(), 'Earlier', $2, NOW() - INTERVAL '2 hours')`,
      [`limit-test-${i}`, `earlier${i}@gmail.com`],
    );
  }
  const before = eventsMade().length;
  r = await api('POST', '/api/public/booking', { ...form, start: later[41], email: 'eve@gmail.com' }, { headers: from('203.0.113.8') });
  assert.deepEqual([r.status, r.data.code], [429, 'busy']);
  assert.match(r.data.message, /hello@humanstudios\.co/);
  assert.equal(eventsMade().length, before, 'nothing was added to the calendar');
  limit = (await api('GET', '/api/admin/overview')).data.booking_limit;
  assert.deepEqual([limit.full, limit.last_day], [true, limit.per_day]);
  const reopens = Date.parse(limit.reopens_at) - Date.now();
  assert.ok(reopens > 21 * 3600000 && reopens < 22 * 3600000, `takes bookings again in ${reopens / 3600000} hours`);
  assert.equal((await api('GET', '/api/booking/setup')).data.booking_limit.full, true);
  await db.query(`DELETE FROM bookings WHERE token_hash LIKE 'limit-test-%'`);
  assert.equal((await api('GET', '/api/booking/setup')).data.booking_limit.full, false);

  // Google adds the call but its answer is lost on the way back: the booking finds the event by its id instead
  // of failing, so there's one event and one invitation, and the link in it works.
  const eventsFor = (email) => [...mock.state.calendar.events.values()].filter((e) => e.attendees?.some((a) => a.email === email));
  mock.state.calendar.loseNextInsert = true;
  let addCalls = eventsMade().length;
  r = await api('POST', '/api/public/booking', { ...form, start: later[42], email: 'fay@gmail.com' }, { headers: from('203.0.113.9') });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(eventsMade().length, addCalls + 1, 'Google was asked to add it once');
  assert.equal(eventsFor('fay@gmail.com').length, 1);
  assert.equal((await db.one('SELECT calendar_event_id FROM bookings WHERE email = $1', ['fay@gmail.com'])).calendar_event_id, eventsFor('fay@gmail.com')[0].id);
  assert.ok(eventsFor('fay@gmail.com')[0].description.includes(`booking=${r.data.token}`), 'the link in the invitation works');
  // When even looking for it fails, the person is asked to try again, and trying again finds it too.
  mock.state.calendar.loseNextInsert = true;
  mock.state.calendar.failNextGet = true;
  addCalls = eventsMade().length;
  r = await api('POST', '/api/public/booking', { ...form, start: later[43], email: 'gus@gmail.com' }, { headers: from('203.0.113.10') });
  assert.deepEqual([r.status, r.data.code], [502, 'calendar']);
  assert.equal(eventsFor('gus@gmail.com').length, 1, 'Google did add it');
  r = await api('POST', '/api/public/booking', { ...form, start: later[43], email: 'gus@gmail.com' }, { headers: from('203.0.113.10') });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(eventsMade().length, addCalls + 1, 'and wasn’t asked to add it again');
  assert.equal(eventsFor('gus@gmail.com').length, 1, 'one event, one invitation');
  assert.ok(eventsFor('gus@gmail.com')[0].description.includes(`booking=${r.data.token}`), 'the link in the invitation works');
  const gusToken = r.data.token;
  assert.equal((await api('GET', `/api/public/booking/${gusToken}`, null, { headers: site })).data.booking.email, 'gus@gmail.com');
  // Someone else can't take that time; the same person can book it again after cancelling (a new event).
  r = await api('POST', '/api/public/booking', { ...form, start: later[43], email: 'hal@gmail.com' }, { headers: from('203.0.113.11') });
  assert.deepEqual([r.status, r.data.code], [409, 'slot_gone']);
  assert.equal((await api('POST', `/api/public/booking/${gusToken}/cancel`, {}, { headers: from('203.0.113.10') })).status, 200);
  r = await api('POST', '/api/public/booking', { ...form, start: later[43], email: 'gus@gmail.com' }, { headers: from('203.0.113.12') });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.deepEqual(eventsFor('gus@gmail.com').map((e) => e.status), ['cancelled', 'confirmed']);
  // A try that isn't repeated: the person was told it didn't go through, so if Google added the call after all,
  // the calendar check takes it off again (and Google tells them). A try found and saved later stays.
  mock.state.calendar.loseNextInsert = true;
  mock.state.calendar.failNextGet = true;
  r = await api('POST', '/api/public/booking', { ...form, start: later[44], email: 'ida@gmail.com' }, { headers: from('203.0.113.13') });
  assert.deepEqual([r.status, r.data.code], [502, 'calendar']);
  assert.deepEqual(eventsFor('ida@gmail.com').map((e) => e.status), ['confirmed']);
  assert.equal(await bookings.checkUnconfirmed(), 0, 'not straight away: a second try may still find it');
  assert.equal(await bookings.checkUnconfirmed({ olderThan: 0 }), 1);
  assert.deepEqual(eventsFor('ida@gmail.com').map((e) => e.status), ['cancelled']);
  assert.equal(mock.state.calendar.calls.filter((x) => x.method === 'DELETE').at(-1).query.sendUpdates, 'all');
  assert.deepEqual(eventsFor('gus@gmail.com').map((e) => e.status), ['cancelled', 'confirmed']);
  assert.equal(await bookings.checkUnconfirmed({ olderThan: 0 }), 0);

  // Google Calendar API switched off in Google Cloud: the page says booking isn't open, Settings says why.
  mock.state.calendar.disabled = true;
  fresh();
  r = await api('GET', '/api/public/booking', null, { headers: site });
  assert.deepEqual([r.data.open, r.data.reason, r.data.slots.length], [false, 'calendar_error', 0]);
  setup = (await api('POST', '/api/booking/calendar/check')).data;
  assert.deepEqual([setup.calendar.check.ok, setup.calendar.check.errorKind], [false, 'api_disabled']);
  mock.state.calendar.disabled = false;
  setup = (await api('POST', '/api/booking/calendar/check')).data;
  assert.equal(setup.calendar.check.ok, true);

  // Disconnecting revokes the permission.
  setup = (await api('POST', '/api/booking/calendar/disconnect')).data;
  assert.equal(setup.calendar.connected, false);
  assert.ok(mock.state.revoked.includes('rt-cal'));
  fresh();
  assert.equal((await api('GET', '/api/public/booking', null, { headers: site })).data.reason, 'not_connected');
});

test('finding people: the brand’s own site, then Hunter; an address is emailed only once our crawler sees it there and it’s verified', { skip }, async () => {
  await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' });
  const http = await import('node:http');
  const { allowTestOrigin } = await import('../src/scraper/crawl/fetcher.js');
  const { crawlSite } = await import('../src/scraper/crawl/site.js');
  const { config } = await import('../src/config.js');
  const enrich = await import('../src/enrich/runner.js');
  const { saveWebsitePeople, backfillContacts } = await import('../src/enrich/contacts.js');
  const { insertLead } = await import('../src/scraper/evaluate.js');
  const { db } = mods;
  const servers = [];
  const listen = (s) => new Promise((resolve) => { servers.push(s); s.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${s.address().port}/`)); });
  const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o?.[k] ?? null]));

  // Stand-in brand websites on this machine (all made up), each publishing its own addresses.
  const sites = {};
  const brandSite = async (domain, { quiet = false } = {}) => {
    const pages = {
      '/': `<html><head><title>Atelier</title></head><body><h1>Atelier</h1><p>Prints and objects made in Paddington, Sydney.</p>
        <a href="/team">Team</a> <a href="/contact">Contact</a></body></html>`,
      '/team': `<html><body><h2>Our Team</h2>
        <div class="card"><p>Jane Smith</p><p>Founder &amp; Creative Director</p><a href="https://www.linkedin.com/in/jane-smith-123">LinkedIn</a></div>
        <div class="card"><p>Tom Baker</p><p>Head of Marketing</p></div></body></html>`,
      '/contact': `<html><body><h1>Contact</h1><p>General enquiries: <a href="mailto:hello@${domain}">hello@${domain}</a></p>
        <p>Jane Smith: jane@${domain}</p>${quiet ? '<p>We do not accept unsolicited emails from agencies or vendors.</p>' : ''}</body></html>`,
      '/journal': `<html><body><h1>Journal</h1><p>For press, write to Tom Baker at tom@${domain}.</p></body></html>`,
      '/stockists': '<html><body><h1>Stockists</h1><p>Find us in Paddington.</p></body></html>',
    };
    const url = await listen(http.createServer((req, res) => {
      const body = pages[new URL(req.url, 'http://x').pathname];
      res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(body || '<html><body>Not found</body></html>');
    }));
    allowTestOrigin(url);
    sites[domain] = url;
    return url;
  };

  // A stand-in Hunter: the people it knows at a domain, and its verifier. Every request is counted.
  const hits = { search: [], verify: [] };
  const hunterUrl = await listen(http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, body) => res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
    if (u.searchParams.get('api_key') !== 'test-hunter-key') return send(401, { errors: [{ id: 'authentication_failed', code: 401, details: 'No user found' }] });
    if (u.pathname === '/v2/domain-search') {
      const domain = u.searchParams.get('domain');
      hits.search.push(domain);
      const site = sites[domain] || 'http://127.0.0.1:9/';
      const person = (first, last, position, sources, extra = {}) => ({
        value: `${first.toLowerCase()}@${domain}`, type: 'personal', confidence: 90, first_name: first, last_name: last, position, linkedin: null,
        sources: sources.map((uri) => ({ uri, still_on_page: true })), verification: { date: null, status: null }, ...extra,
      });
      return send(200, { data: { domain, emails: [
        person('Jane', 'Smith', 'Founder', [`${site}contact`]),
        person('Tom', 'Baker', 'Head of Marketing', [`${site}journal`], { linkedin: 'tom-baker-42' }),
        person('Rita', 'Moss', 'Director', [`${site}stockists`]), // that page doesn't show her address
        person('Gus', 'Hale', 'CEO', ['https://www.linkedin.com/in/gus-hale', 'https://news-test.com.au/a-story']), // never on the brand's own site
        { value: `info@${domain}`, type: 'generic', first_name: null, last_name: null, sources: [] },
        { value: 'sam@agencytest.com.au', first_name: 'Sam', last_name: 'Lee', sources: [{ uri: `${site}contact`, still_on_page: true }] },
      ] }, meta: { results: 6 } });
    }
    if (u.pathname === '/v2/email-verifier') {
      const email = u.searchParams.get('email');
      hits.verify.push(email);
      const status = email.startsWith('jane@') ? 'valid' : (email.startsWith('tom@') ? 'accept_all' : 'invalid');
      return send(200, { data: { email, status, result: status === 'valid' ? 'deliverable' : 'risky' } });
    }
    return send(404, { errors: [{ details: 'Not found' }] });
  }));
  allowTestOrigin(hunterUrl);
  const before = { key: config.enrich.hunterKey, base: config.enrich.hunterBase };
  Object.assign(config.enrich, { hunterKey: 'test-hunter-key', hunterBase: `${hunterUrl}v2` });

  const made = [];
  const newLead = async (domain, { site = {}, lead = {} } = {}) => {
    const url = await brandSite(domain, site);
    const id = await insertLead(db, {
      company: `Enrichtest ${domain.split('.')[0].split('-')[1].toUpperCase()}`, domain, website_url: url, vertical: 'fashion', source: 'overture',
      email: `hello@${domain}`, email_role: 'general', email_status: 'mx_ok', emails: [{ email: `hello@${domain}`, role: 'general', source_url: `${url}contact` }],
      ...lead,
    });
    made.push(id);
    return id;
  };
  const panel = async (id) => (await api('GET', `/api/leads/${id}`)).data;
  const leadIds = async (q) => (await api('GET', `/api/leads?${q}&page_size=500`)).data.rows.map((x) => x.id).filter((id) => made.includes(id)).sort((x, y) => x - y);

  try {
    // People already on leads before the contacts table existed are copied over once.
    const old = await insertLead(db, {
      company: 'Enrichtest Old', domain: 'enrichtest-old.com.au', source: 'import', vertical: 'fashion',
      emails: [{ email: 'mia@enrichtest-old.com.au', role: 'personal', name: 'Mia Chen', title: 'Founder', linkedin: 'http://www.linkedin.com/in/mia-test', source: 'apollo', verified: true }],
    });
    const crawled = await insertLead(db, {
      company: 'Enrichtest Crawled', domain: 'enrichtest-crawled.com.au', source: 'overture', vertical: 'fashion', email: 'leo@enrichtest-crawled.com.au',
      email_role: 'personal', first_name: 'Leo', contact_name: 'Leo Park, Creative Director', email_source_url: 'https://enrichtest-crawled.com.au/contact',
    });
    made.push(old, crawled);
    assert.ok(await backfillContacts({ log: () => {} }) >= 2);
    assert.equal(await backfillContacts({ log: () => {} }), 0, 'only once');
    const backfilled = (await db.query(
      `SELECT lead_id, full_name, title, source, linkedin_url, email, verification, verified_by, published_url FROM contacts WHERE lead_id = ANY($1) ORDER BY lead_id`,
      [[old, crawled]],
    )).rows;
    assert.deepEqual(backfilled, [
      { lead_id: old, full_name: 'Mia Chen', title: 'Founder', source: 'apollo', linkedin_url: 'https://www.linkedin.com/in/mia-test', email: 'mia@enrichtest-old.com.au',
        verification: 'verified', verified_by: 'file', published_url: null },
      { lead_id: crawled, full_name: 'Leo Park', title: 'Creative Director', source: 'website', linkedin_url: null, email: 'leo@enrichtest-crawled.com.au',
        verification: null, verified_by: null, published_url: 'https://enrichtest-crawled.com.au/contact' },
    ]);

    // A search keeps everyone the brand's own site names, with the LinkedIn link its team page gives.
    const searched = await newLead('enrichtest-h.com.au');
    const crawl = await crawlSite(sites['enrichtest-h.com.au']);
    assert.equal(crawl.ok, true, crawl.reason);
    // The search passes the lead's own domain, as it does for a real site (src/scraper/pipeline.js).
    assert.equal(await saveWebsitePeople(searched, { ...crawl, domain: 'enrichtest-h.com.au' }), 2);
    const seen = (await panel(searched)).people;
    assert.deepEqual(seen.map((p) => pick(p, ['full_name', 'title', 'source', 'linkedin_url', 'email', 'published_url'])), [
      { full_name: 'Jane Smith', title: 'Founder', source: 'website', linkedin_url: 'https://www.linkedin.com/in/jane-smith-123',
        email: 'jane@enrichtest-h.com.au', published_url: `${sites['enrichtest-h.com.au']}contact` },
      { full_name: 'Tom Baker', title: 'Head of Marketing', source: 'website', linkedin_url: null, email: null, published_url: null },
    ]);

    // 1. "Find people" with Hunter off: the brand's site is read again, Hunter isn't asked, and nobody's emails move.
    const a = await newLead('enrichtest-a.com.au');
    const siteA = sites['enrichtest-a.com.au'];
    assert.equal((await api('POST', '/api/leads/999999/enrich')).status, 404);
    assert.equal((await api('POST', '/api/leads/abc/enrich')).status, 404);
    let r = await api('POST', `/api/leads/${a}/enrich`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(pick(r.data.enrichment, ['state', 'requested_by']), { state: 'queued', requested_by: 'lead' });
    assert.deepEqual(await leadIds('person=finding'), [a]);
    await enrich.runEnrichmentNow();
    assert.deepEqual(hits, { search: [], verify: [] }, 'Hunter is off until switched on');
    let p = await panel(a);
    assert.deepEqual(p.finder, { hunter: false, hunter_key: true });
    assert.equal(p.enrichment.state, 'done');
    assert.equal(p.enrichment.note, '2 people, 1 with LinkedIn.');
    assert.equal(p.enrichment.steps, undefined, 'the steps stay on the server');
    assert.equal(p.lead.email, 'hello@enrichtest-a.com.au', 'not verified, so emails don’t move');
    assert.deepEqual(p.lead.emails.map((e) => pick(e, ['email', 'role', 'name', 'verified'])), [
      { email: 'hello@enrichtest-a.com.au', role: 'general', name: null, verified: null },
      { email: 'jane@enrichtest-a.com.au', role: 'personal', name: 'Jane Smith', verified: null },
    ], 'the site’s own addresses can be picked by hand (“Use this one”)');

    // 2. Hunter switched on (settings are checked and kept within limits).
    r = await api('PUT', '/api/settings', { scraper: { hunter_enabled: 'yes', hunter_search_monthly_limit: '3.6', hunter_verify_monthly_limit: -4 } });
    assert.deepEqual(pick(r.data.settings.scraper, ['hunter_enabled', 'hunter_search_monthly_limit', 'hunter_verify_monthly_limit']),
      { hunter_enabled: true, hunter_search_monthly_limit: 4, hunter_verify_monthly_limit: 0 });
    r = await api('PUT', '/api/settings', { scraper: { hunter_search_monthly_limit: 1e9, hunter_verify_monthly_limit: 50 } });
    assert.equal(r.data.settings.scraper.hunter_search_monthly_limit, 100000);
    await api('PUT', '/api/settings', { scraper: { hunter_search_monthly_limit: 25 } });

    await api('POST', `/api/leads/${a}/enrich`);
    await enrich.runEnrichmentNow();
    assert.deepEqual(hits.search, ['enrichtest-a.com.au']);
    assert.deepEqual(hits.verify, ['jane@enrichtest-a.com.au', 'tom@enrichtest-a.com.au'], 'only addresses seen on the brand’s own site, two at most');
    p = await panel(a);
    assert.deepEqual(p.finder, { hunter: true, hunter_key: true });
    assert.deepEqual(pick(p.lead, ['email', 'email_role', 'email_status', 'email_source_url', 'first_name', 'contact_name']), {
      email: 'jane@enrichtest-a.com.au', email_role: 'personal', email_status: 'unchecked', email_source_url: `${siteA}contact`,
      first_name: 'Jane', contact_name: 'Jane Smith, Founder',
    }, 'seen on the brand’s own site and valid: emails now go to her');
    assert.deepEqual(p.lead.emails.map((e) => [e.email, e.verified ?? null]), [
      ['hello@enrichtest-a.com.au', null], // the shared inbox stays on the list, so it can be chosen again
      ['jane@enrichtest-a.com.au', true],
      ['tom@enrichtest-a.com.au', null], // our crawler found it on the journal page; Hunter's verifier couldn't confirm it
    ]);
    const who = Object.fromEntries(p.people.map((x) => [x.full_name, x]));
    assert.deepEqual(Object.keys(who).sort(), ['Gus Hale', 'Jane Smith', 'Rita Moss', 'Tom Baker'], 'nameless info@ and an agency’s address are left out');
    const fields = ['source', 'title', 'linkedin_url', 'linkedin_source', 'email', 'email_source', 'published_url', 'verification', 'verified_by'];
    assert.deepEqual(pick(who['Jane Smith'], fields), {
      source: 'website', title: 'Founder', linkedin_url: 'https://www.linkedin.com/in/jane-smith-123', linkedin_source: 'website',
      email: 'jane@enrichtest-a.com.au', email_source: 'website', published_url: `${siteA}contact`, verification: 'valid', verified_by: 'hunter',
    });
    assert.deepEqual(pick(who['Tom Baker'], fields), {
      source: 'website', title: 'Head of Marketing', linkedin_url: 'https://www.linkedin.com/in/tom-baker-42', linkedin_source: 'hunter',
      email: 'tom@enrichtest-a.com.au', email_source: 'hunter', published_url: `${siteA}journal`, verification: 'accept_all', verified_by: 'hunter',
    });
    assert.deepEqual(pick(who['Rita Moss'], ['source', 'email', 'published_url', 'verification']),
      { source: 'hunter', email: 'rita@enrichtest-a.com.au', published_url: null, verification: null }, 'Hunter’s page doesn’t show her address: a suggestion only');
    assert.deepEqual(pick(who['Gus Hale'], ['source', 'email', 'published_url', 'verification']),
      { source: 'hunter', email: 'gus@enrichtest-a.com.au', published_url: null, verification: null }, 'only on LinkedIn and another site: never checked');
    assert.equal(p.enrichment.note, '4 people, 2 with LinkedIn, 1 verified, emails now go to jane@enrichtest-a.com.au.');
    const usage = (await api('GET', '/api/settings')).data.meta.paid_usage;
    assert.deepEqual([usage.hunter_search, usage.hunter_verify], [{ used: 1, limit: 25 }, { used: 2, limit: 50 }]);

    // The Leads page's People filter and the export's person columns.
    assert.deepEqual(await leadIds('person=finding'), []);
    assert.ok((await leadIds('person=verified')).includes(a));
    assert.ok(!(await leadIds('person=verified')).includes(searched));
    assert.ok((await leadIds('person=linkedin')).includes(searched));
    assert.ok((await leadIds('person=none')).every((id) => ![a, searched].includes(id)));
    const exported = (await api('GET', '/api/leads/export.csv?person=verified')).data.trim().split('\n');
    assert.deepEqual(exported[0].split(',').slice(-7), ['person_name', 'person_title', 'person_linkedin', 'person_email', 'person_email_check',
      'person_email_seen_on', 'person_source']);
    assert.deepEqual(exported.find((l) => l.startsWith('Enrichtest A,')).split(',').slice(-7), [
      'Jane Smith', 'Founder', 'https://www.linkedin.com/in/jane-smith-123', 'jane@enrichtest-a.com.au', 'valid', `${siteA}contact`, 'website',
    ]);

    // 3. A lead that's been emailed keeps its address; one whose site asks not to be contacted is marked, and Hunter isn't asked.
    const d = await newLead('enrichtest-d.com.au');
    await db.query("UPDATE leads SET status = 'contacted', last_contacted_at = NOW() WHERE id = $1", [d]);
    const e = await newLead('enrichtest-e.com.au', { site: { quiet: true } });
    assert.equal((await api('POST', '/api/leads/enrich', { ids: [] })).status, 400);
    r = await api('POST', '/api/leads/enrich', { ids: [d, e, 999999] });
    assert.equal(r.data.queued, 2);
    assert.equal(r.data.finding.queued, 2);
    await enrich.runEnrichmentNow();
    assert.ok(hits.search.includes('enrichtest-d.com.au'));
    assert.ok(!hits.search.includes('enrichtest-e.com.au'), 'not asked about a site that asks not to be contacted');
    const pd = await panel(d);
    assert.equal(pd.lead.email, 'hello@enrichtest-d.com.au', 'already emailed: its address never moves');
    assert.equal(pd.lead.emails.find((x) => x.email === 'jane@enrichtest-d.com.au')?.verified, true, 'the checked address can still be picked by hand');
    const pe = await panel(e);
    assert.equal(pe.lead.no_solicit, true);
    assert.match(pe.lead.no_solicit_evidence, /We do not accept unsolicited emails/);
    assert.match(pe.enrichment.note, /The website asks not to be contacted/);
    assert.equal(pe.lead.email, 'hello@enrichtest-e.com.au');

    // 4. Asked again within 30 days: Hunter's earlier answer and checks are used, nothing is paid for twice.
    const counts = { search: hits.search.length, verify: hits.verify.length };
    await api('POST', `/api/leads/${a}/enrich`);
    await enrich.runEnrichmentNow();
    assert.deepEqual({ search: hits.search.length, verify: hits.verify.length }, counts);
    assert.equal((await panel(a)).lead.email, 'jane@enrichtest-a.com.au');

    // 5. A Hunter request whose answer was lost in a restart isn't sent again.
    const f = await newLead('enrichtest-f.com.au');
    await db.query(
      `INSERT INTO enrichment (lead_id, state, requested_by, steps) VALUES ($1, 'queued', 'lead', $2::jsonb)`,
      [f, JSON.stringify({ hunter: { started_at: new Date().toISOString() } })],
    );
    await enrich.runEnrichmentNow();
    assert.ok(!hits.search.includes('enrichtest-f.com.au'));
    const pf = await panel(f);
    assert.match(pf.enrichment.note, /Hunter’s answer was lost in a restart and not asked again/);
    // Jane's address is on her brand's own site and the verifier says valid, so emails go to her.
    assert.ok(hits.verify.includes('jane@enrichtest-f.com.au'));
    assert.equal(pf.lead.email, 'jane@enrichtest-f.com.au');

    // 6. A month's limit used up: the site is still read, Hunter isn't asked, and the lead panel says why.
    await api('PUT', '/api/settings', { scraper: { hunter_search_monthly_limit: 0, hunter_verify_monthly_limit: 0 } });
    const g = await newLead('enrichtest-g.com.au');
    const before6 = { search: hits.search.length, verify: hits.verify.length };
    await api('POST', `/api/leads/${g}/enrich`);
    await enrich.runEnrichmentNow();
    assert.deepEqual({ search: hits.search.length, verify: hits.verify.length }, before6);
    const pg = await panel(g);
    assert.deepEqual(pg.people.map((x) => x.full_name), ['Jane Smith', 'Tom Baker']);
    assert.match(pg.enrichment.note, /Hunter Domain Search: this month’s limit of 0 requests is used up\. It starts again next month/);
    assert.doesNotMatch(pg.enrichment.note, /this search/);
    assert.equal(pg.lead.email, 'hello@enrichtest-g.com.au');
    await api('PUT', '/api/settings', { scraper: { hunter_search_monthly_limit: 25, hunter_verify_monthly_limit: 50 } });

    // 7. It never makes a search wait: while one is queued or running, finding people holds back.
    const search = await db.one(`INSERT INTO scrape_jobs (status) VALUES ('queued') RETURNING id`);
    try {
      await enrich.queueEnrichment([g]);
      assert.equal(await enrich.enrichTick({ wait: true }), 'search_running');
      assert.equal((await db.one('SELECT state FROM enrichment WHERE lead_id = $1', [g])).state, 'queued');
    } finally {
      await db.query('DELETE FROM scrape_jobs WHERE id = $1', [search.id]);
    }
  } finally {
    Object.assign(config.enrich, { hunterKey: before.key, hunterBase: before.base });
    await api('PUT', '/api/settings', { scraper: { hunter_enabled: false, hunter_search_monthly_limit: 25, hunter_verify_monthly_limit: 50 } });
    await db.query("DELETE FROM api_usage WHERE source LIKE 'hunter%'");
    await db.query('DELETE FROM leads WHERE id = ANY($1)', [made]);
    await mods.settings.setState('contacts:backfill', null);
    for (const s of servers) { s.closeAllConnections?.(); s.close(); }
  }
});

test('change tracking: each lead’s own website is read again, and what changed becomes a dated "why now" sign', { skip }, async () => {
  await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' });
  const http = await import('node:http');
  const { allowTestOrigin } = await import('../src/scraper/crawl/fetcher.js');
  const { insertLead } = await import('../src/scraper/evaluate.js');
  const watch = await import('../src/watch/runner.js');
  const { db } = mods;
  const year = new Date().getFullYear();

  // A stand-in brand website on this machine (made up), changed between visits.
  const v = { platform: '<link rel="stylesheet" href="/wp-content/themes/x.css">', team: '', careers: '<p>There are no open positions right now.</p>',
    stockists: '', collections: '', about: '', journal: '<p>Our new journal is here.</p>', down: false };
  const pages = () => ({
    '/': `<html><head><title>Watchtest Atelier</title><meta name="viewport" content="width=device-width, initial-scale=1">${v.platform}</head><body><h1>Watchtest Atelier</h1>
      <p>Silk scarves made in Paddington, Sydney.</p>
      <nav><a href="/pages/our-team">Our Team</a> <a href="/about">About</a> <a href="/stockists">Stockists</a>
      <a href="/careers">Careers</a> <a href="/journal">Journal</a>
      <a href="/collections/new-arrivals">New Arrivals</a> <a href="/collections/sale">Sale</a>${v.collections}</nav></body></html>`,
    '/pages/our-team': `<html><body><h2>Our Team</h2>
      <div class="card"><p>Jane Smith</p><p>Founder &amp; Creative Director</p></div>${v.team}</body></html>`,
    '/about': `<html><body><h1>About</h1><p>Watchtest Atelier makes silk scarves in Paddington.</p>${v.about}</body></html>`,
    '/stockists': `<html><body><h1>Stockists</h1><p>Watchtest Atelier, 12 Oxford St, Paddington NSW 2021</p>
      <p>Harbour Store, 5 Bay St, Double Bay NSW 2028</p>${v.stockists}</body></html>`,
    '/careers': `<html><body><h1>Careers</h1><p>Join our small team in Paddington.</p>${v.careers}</body></html>`,
    '/journal': `<html><body><h1>Journal</h1>${v.journal}</body></html>`,
  });
  const server = http.createServer((req, res) => {
    if (v.down) return res.writeHead(503, { 'content-type': 'text/html' }).end('<html><body>Down</body></html>');
    const body = pages()[new URL(req.url, 'http://x').pathname];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(body || '<html><body>Not found</body></html>');
  });
  const url = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}/`)));
  allowTestOrigin(url);

  const id = await insertLead(db, {
    company: 'Watchtest Atelier', domain: 'watchtest-atelier.com.au', website_url: url, vertical: 'fashion', source: 'overture',
    email: 'hello@watchtest-atelier.com.au', email_role: 'general', email_status: 'mx_ok', quality_score: 60, tier: 'luxury',
    signals: ['luxury prices'], why_now: [],
  });
  const lead = async () => (await db.one('SELECT why_now, quality_score, signals, no_solicit FROM leads WHERE id = $1', [id]));
  const changes = async () => (await db.query('SELECT kind, title, source FROM lead_changes WHERE lead_id = $1 ORDER BY kind, title', [id])).rows;
  const visit = async () => {
    assert.equal((await api('POST', `/api/leads/${id}/watch`)).status, 200);
    return watch.runWatchNow({ fill: false });
  };

  try {
    // Settings: on by default, once every 7 to 90 days.
    assert.equal((await api('GET', '/api/watch')).data.enabled, true);
    assert.equal((await api('PUT', '/api/settings', { watch: { every_days: 3 } })).status, 200);
    assert.equal((await api('GET', '/api/watch')).data.every_days, 7);
    await api('PUT', '/api/settings', { watch: { every_days: 30 } });

    // A lead joins the list with its first visit within a week; one with no website can't be checked.
    await watch.fillWatchList(await mods.settings.getSettings({ fresh: true }));
    const first = await db.one('SELECT next_check_at FROM site_watch WHERE lead_id = $1', [id]);
    assert.ok(new Date(first.next_check_at) <= new Date(Date.now() + 7 * 86400000 + 60000));
    const bare = await insertLead(db, { company: 'Watchtest Bare', domain: null, website_url: null, vertical: 'fashion', source: 'import' });
    assert.equal((await api('POST', `/api/leads/${bare}/watch`)).status, 400);
    await db.query('DELETE FROM leads WHERE id = $1', [bare]);

    // The first visit only notes what's there: nothing is new yet.
    assert.equal(await visit(), 'checked 1');
    let row = await db.one('SELECT snapshot, checked_at, next_check_at, attempts FROM site_watch WHERE lead_id = $1', [id]);
    assert.ok(row.checked_at);
    assert.ok(new Date(row.next_check_at) > new Date(Date.now() + 26 * 86400000), 'next visit about a month later');
    assert.equal(row.snapshot.platform, 'wordpress');
    assert.deepEqual(row.snapshot.read, { home: 'ok', team: 'ok', about: 'ok', stockists: 'ok', careers: 'ok', news: 'ok' });
    assert.deepEqual(row.snapshot.places.map((p) => p.label), ['Paddington NSW 2021', 'Double Bay NSW 2028']);
    assert.deepEqual(await changes(), []);
    assert.deepEqual((await lead()).why_now, []);
    assert.equal((await lead()).quality_score, 60);

    // A month later: a new head of marketing, a job ad, a new stockist, a new collection, a new boutique, an
    // appointment on their journal, and a new website.
    Object.assign(v, {
      platform: '<script src="https://cdn.shopify.com/s/files/theme.js"></script>',
      team: '<div class="card"><p>Olivia Chen</p><p>Head of Marketing</p></div>',
      careers: '<h3>Social Media Manager</h3><p>Full time, Paddington. Apply with your portfolio.</p>',
      stockists: '<p>Shop 3, 1 Bondi Rd, Bondi Junction NSW 2022</p>',
      collections: ' <a href="/collections/autumn-winter-2027">Autumn Winter 2027</a>',
      about: '<p>Our second boutique opens in Mosman this March.</p>',
      journal: '<p>Our new journal is here.</p><p>Please welcome Grace Kim, our new Head of Content.</p>',
    });
    assert.equal(await visit(), 'checked 1');
    assert.deepEqual((await changes()).map((c) => [c.kind, c.title]), [
      ['hiring_content', 'Hiring a Social Media Manager'],
      ['new_collection', 'New collection on their site: Autumn Winter 2027'],
      ['new_location', 'Opening a new location'],
      ['new_marketing_lead', 'New Head of Content: Grace Kim'],
      ['new_marketing_lead', 'New Head of Marketing on their team: Olivia Chen'],
      ['new_stockist', 'New store or stockist listed: Bondi Junction NSW 2022'],
      ['new_website', 'New website'],
    ]);
    let l = await lead();
    const keys = l.why_now.map((s) => s.key).sort();
    assert.deepEqual(keys, ['hiring_content', 'new_collection', 'new_location', 'new_marketing_lead', 'new_stockist', 'new_website']);
    assert.ok(l.why_now.every((s) => s.seen_at), 'each change is dated');
    // At most 10 points for timing, as for a search's signs.
    assert.equal(l.quality_score, 70);
    assert.ok(l.signals.includes('luxury prices'));
    assert.equal(l.signals.filter((s) => /why now:/.test(s)).length, 2);
    // The new people are kept with the others the finder knows, from their own site.
    const people = (await db.query(`SELECT full_name, title, source FROM contacts WHERE lead_id = $1 ORDER BY full_name`, [id])).rows;
    assert.deepEqual(people.map((p) => [p.full_name, p.source]), [['Jane Smith', 'website'], ['Olivia Chen', 'website']]);
    // The lead panel shows the dates, and suggests a line from the strongest sign.
    const panel = (await api('GET', `/api/leads/${id}`)).data;
    assert.equal(panel.watch.watched, true);
    assert.equal(panel.watch.changes.length, 7);
    assert.ok(panel.watch.checked_at);
    assert.match(panel.draft.text, /^(I saw Watchtest Atelier has a new head of (marketing|content)\.|I saw the news about your second boutique\.) /);
    // The Leads page finds it as "changed recently", and Settings lists the newest changes.
    const list = (await api('GET', '/api/leads?why_now=changed&page_size=500')).data.rows.map((x) => x.id);
    assert.ok(list.includes(id));
    const status = (await api('GET', '/api/watch')).data;
    assert.ok(status.status.watched >= 1 && status.status.changes_30d >= 7);
    assert.ok(status.recent.some((c) => c.lead_id === id && c.company === 'Watchtest Atelier'));

    // Nothing changed since: nothing new is recorded, and the score stays.
    assert.equal(await visit(), 'checked 1');
    assert.equal((await changes()).length, 7);
    assert.equal((await lead()).quality_score, 70);

    // A rebuilt team page with a whole new list of names records nothing: they weren't all hired this month.
    v.team = ['Amy Lee', 'Ben Hart', 'Cleo Park', 'Dan Moss', 'Eve Hunt'].map((n) => `<div class="card"><p>${n}</p><p>Marketing Manager</p></div>`).join('');
    assert.equal(await visit(), 'checked 1');
    assert.equal((await changes()).length, 7);

    // A site that can't be read keeps its last snapshot and is tried again a week later.
    v.down = true;
    assert.equal(await visit(), 'checked 1');
    row = await db.one('SELECT snapshot, attempts, error, next_check_at FROM site_watch WHERE lead_id = $1', [id]);
    assert.equal(row.attempts, 1);
    assert.ok(row.error);
    assert.equal(row.snapshot.platform, 'shopify');
    const days = (new Date(row.next_check_at) - Date.now()) / 86400000;
    assert.ok(days > 6 && days < 8, `retried in about a week (${days})`);
    v.down = false;

    // A site that now asks not to be contacted is marked so, and is no longer watched.
    v.about = '<p>We do not accept unsolicited emails from agencies or vendors.</p>';
    assert.equal(await visit(), 'checked 1');
    l = await lead();
    assert.equal(l.no_solicit, true);
    await watch.fillWatchList(await mods.settings.getSettings({ fresh: true }));
    assert.equal(await db.one('SELECT lead_id FROM site_watch WHERE lead_id = $1', [id]), null);

    // Switched off, nothing is read.
    await api('PUT', '/api/settings', { watch: { enabled: false } });
    assert.equal(await watch.runWatchNow({ fill: false }), 'off');
  } finally {
    await api('PUT', '/api/settings', { watch: { enabled: true, every_days: 30 } });
    await db.query('DELETE FROM leads WHERE id = $1', [id]);
    server.closeAllConnections?.();
    server.close();
  }
});

test('trade press: a job move at a saved lead becomes a dated sign; the name is never a contact or an address', { skip }, async () => {
  await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' });
  const http = await import('node:http');
  const { allowTestOrigin } = await import('../src/scraper/crawl/fetcher.js');
  const { insertLead } = await import('../src/scraper/evaluate.js');
  const press = await import('../src/watch/press.js');
  const { db } = mods;
  const day = 864e5;
  const ago = (d) => new Date(Date.now() - d * day).toUTCString();

  // Stand-in trade press feeds on this machine (made up): RSS, Atom, one that's gone and one that's a web page.
  const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Trade test</title>
    <item><title>Presstest Atelier appoints Jane Example as head of marketing</title><link>https://trade.example/jane</link><pubDate>${ago(2)}</pubDate>
      <description>&lt;p&gt;The Paddington label has a new head of marketing.&lt;/p&gt;</description></item>
    <item><title>Noah Example joins Elsewhere Label as marketing manager</title><link>https://trade.example/noah</link><pubDate>${ago(1)}</pubDate></item>
    <item><title>Mia Example joins Pressgone Label as brand director</title><link>https://trade.example/mia</link><pubDate>${ago(1)}</pubDate></item>
    <item><title>Ella Example joins Presstest Atelier as content director</title><link>https://trade.example/ella</link><pubDate>${ago(60)}</pubDate></item>
    <item><title>Retail sales rose in November</title><link>https://trade.example/sales</link><pubDate>${ago(1)}</pubDate></item>
  </channel></rss>`;
  const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom test</title>
    <entry><title>Olivia Sample joins Pressdomain as managing director</title><link rel="alternate" href="https://atom.example/olivia"/>
      <id>tag:atom.example,2026:olivia</id><updated>${new Date(Date.now() - 3 * day).toISOString()}</updated></entry></feed>`;
  const server = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/feed/') return res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8' }).end(rss);
    if (path === '/atom') return res.writeHead(200, { 'content-type': 'application/atom+xml' }).end(atom);
    if (path === '/page') return res.writeHead(200, { 'content-type': 'text/html' }).end('<html><body>News</body></html>');
    return res.writeHead(404, { 'content-type': 'text/html' }).end('Not found');
  });
  const base = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
  allowTestOrigin(`${base}/`);
  const feeds = [`${base}/feed/`, `${base}/atom`, `${base}/missing`, `${base}/page`];

  const lead = (fields) => insertLead(db, {
    vertical: 'fashion', source: 'overture', email_role: 'general', email_status: 'mx_ok', quality_score: 60, tier: 'luxury',
    signals: ['luxury prices'], why_now: [], ...fields,
  });
  const a = await lead({ company: 'Presstest Atelier', domain: 'presstest-atelier.com.au', website_url: 'https://presstest-atelier.com.au/', email: 'hello@presstest-atelier.com.au' });
  const b = await lead({ company: 'PD Studio', domain: 'pressdomain.com.au', website_url: 'https://pressdomain.com.au/', email: 'info@pressdomain.com.au' });
  const c = await lead({ company: 'Pressgone Label', domain: 'pressgone.com.au', website_url: 'https://pressgone.com.au/', email: 'hello@pressgone.com.au' });
  await db.query("UPDATE leads SET status = 'unsubscribed' WHERE id = $1", [c]);
  const contactsBefore = (await db.one('SELECT COUNT(*)::int AS n FROM contacts')).n;

  try {
    // Feed addresses are checked when they're saved.
    assert.equal((await api('PUT', '/api/settings', { press: { feeds: ['not a feed address'] } })).status, 400);
    assert.equal((await api('PUT', '/api/settings', { press: { feeds: Array.from({ length: 13 }, (_, i) => `https://feed${i}.example.com/feed/`) } })).status, 400);
    assert.equal((await api('PUT', '/api/settings', { press: { enabled: false, feeds } })).status, 200);
    assert.equal(await press.pressTick({ force: true }), 'off');
    assert.equal((await api('POST', '/api/press/read')).status, 409, '"Read now" needs it switched on');
    await api('PUT', '/api/settings', { press: { enabled: true } });

    assert.equal(await press.pressTick({ force: true }), 'read 2 of 4');
    assert.equal(await press.pressTick(), 'not_due', 'the feeds are read every 6 hours, not every turn');

    // The move at a saved lead is a dated sign from the press, with the article; its score and first line follow.
    const changesOf = async (id) => (await db.query('SELECT kind, title, source, url, seen_at, detail FROM lead_changes WHERE lead_id = $1 ORDER BY id', [id])).rows;
    const [ca] = await changesOf(a);
    assert.equal((await changesOf(a)).length, 1, 'the 60-day-old move is too old to count');
    assert.deepEqual([ca.kind, ca.title, ca.source, ca.url], ['new_marketing_lead', 'New Head of Marketing: Jane Example', 'press', 'https://trade.example/jane']);
    assert.ok(Math.abs(new Date(ca.seen_at) - (Date.now() - 2 * day)) < 60_000, 'dated when the news came out');
    const leadA = await db.one('SELECT why_now, quality_score, email, first_name, contact_name FROM leads WHERE id = $1', [a]);
    const sign = leadA.why_now.find((s) => s.key === 'new_marketing_lead');
    assert.equal(sign.source, 'press');
    assert.equal(sign.url, 'https://trade.example/jane');
    assert.equal(leadA.quality_score, 68, 'a new marketing lead adds 8 timing points');
    assert.deepEqual([leadA.email, leadA.first_name, leadA.contact_name], ['hello@presstest-atelier.com.au', null, null], 'the address and greeting stay as they were');
    assert.equal((await db.one('SELECT COUNT(*)::int AS n FROM contacts')).n, contactsBefore, 'a name from the press is never saved as a contact');
    const panel = (await api('GET', `/api/leads/${a}`)).data;
    assert.match(panel.draft?.text || '', /has a new head of marketing/i);

    // Matched by its website when the name differs; a lead that unsubscribed gets nothing.
    assert.deepEqual((await changesOf(b)).map((x) => [x.kind, x.title, x.source]), [['new_leader', 'New Managing Director: Olivia Sample', 'press']]);
    assert.deepEqual(await changesOf(c), []);

    // Settings shows each feed's last read, and the newest moves, at saved leads or not.
    const { data } = await api('GET', '/api/press');
    assert.equal(data.enabled, true);
    const st = Object.fromEntries(data.status.feeds.map((f) => [f.url.slice(base.length), [f.ok, f.error, f.items, f.moves, f.matched]]));
    assert.deepEqual(st, {
      '/feed/': [true, null, 5, 3, 1],
      '/atom': [true, null, 1, 1, 1],
      '/missing': [false, 'http_404', 0, 0, 0],
      '/page': [false, 'not_a_feed', 0, 0, 0],
    });
    const recent = Object.fromEntries(data.status.recent.map((m) => [m.name, m.leads.map((l) => l.company)]));
    assert.deepEqual(recent, { 'Jane Example': ['Presstest Atelier'], 'Noah Example': [], 'Mia Example': [], 'Olivia Sample': ['PD Studio'] });
    assert.ok(data.status.matched_30d >= 2);

    // Reading again adds nothing twice; "Read now" reads in the background.
    assert.equal((await api('POST', '/api/press/read')).status, 202);
    for (let i = 0; i < 50 && press.pressReading(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(press.pressReading(), false);
    assert.equal((await changesOf(a)).length, 1);
    assert.equal((await changesOf(b)).length, 1);
    assert.equal((await api('GET', '/api/press')).data.status.recent.length, 4);
  } finally {
    await api('PUT', '/api/settings', { press: mods.settings.DEFAULT_SETTINGS.press });
    await mods.settings.setState('press_last_run', null);
    await new Promise((r) => server.close(r));
  }
});

test('agencies and distributors: found only by a search that picks them, kept only when their own site names luxury brands', { skip }, async () => {
  await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' });
  const http = await import('node:http');
  const { allowTestOrigin } = await import('../src/scraper/crawl/fetcher.js');
  const { runScrapeJob } = await import('../src/scraper/pipeline.js');
  const dir = await import('../src/scraper/directory.js');
  const { db } = mods;

  // Stand-in websites on this machine (made up): two agencies, a fashion label and the distributor it names.
  const sites = {};
  const listen = (name, pages) => new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      const body = pages(sites)[new URL(req.url, 'http://x').pathname];
      res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(body || '<html><body>Not found</body></html>');
    });
    s.listen(0, '127.0.0.1', () => {
      sites[name] = { server: s, url: `http://127.0.0.1:${s.address().port}/` };
      allowTestOrigin(sites[name].url);
      resolve();
    });
  });
  await listen('agency', () => ({
    '/': `<html><head><title>Testline Talent | Talent management and PR agency</title></head><body><h1>Testline Talent</h1>
      <p>A talent management and PR agency in Surry Hills, Sydney. We represent creators and talent for fashion and fragrance campaigns.</p>
      <nav><a href="/clients">Clients</a> <a href="/contact">Contact</a></nav>
      <footer>Studio 4, 12 Testline Lane, Surry Hills NSW 2010</footer></body></html>`,
    '/clients': `<html><body><h1>Our clients</h1><p>Influencer campaigns for Chanel and Le Labo.</p>
      <img src="/a.png" alt="gucci logo"><img src="/b.png" alt="Local Test Cafe"></body></html>`,
    '/contact': '<html><body><h1>Contact</h1><p>Studio 4, 12 Testline Lane, Surry Hills NSW 2010</p></body></html>',
  }));
  await listen('thin', () => ({
    '/': `<html><head><title>Testbrook Communications | PR agency</title></head><body><h1>Testbrook Communications</h1>
      <p>A PR agency for neighbourhood cafés. Our clients include the best local bakeries.</p>
      <footer>3 Testbrook St, Newtown NSW 2042</footer></body></html>`,
  }));
  await listen('distributor', () => ({
    '/': `<html><head><title>Luxe Test Brands | Exclusive Australian distributor of niche fragrance</title></head><body><h1>Luxe Test Brands</h1>
      <p>The brands we distribute in Australia: Byredo and Diptyque.</p>
      <footer>Level 2, 8 Testwell St, Alexandria NSW 2015</footer></body></html>`,
  }));
  await listen('label', (all) => ({
    '/': `<html><head><title>Maison Testé</title></head><body><h1>Maison Testé</h1>
      <p>Fine fragrance from Paris. Distributed in Australia and New Zealand by <a href="${all.distributor.url}">Luxe Test Brands</a> Pty Ltd.</p>
      <footer>Boutique: 1 Testé Arcade, Paddington NSW 2021</footer></body></html>`,
  }));
  const close = () => Promise.all(Object.values(sites).map((x) => new Promise((r) => { x.server.closeAllConnections?.(); x.server.close(() => r()); })));
  const newJob = (types, seeds) => db.one(
    `INSERT INTO scrape_jobs (verticals, lead_types, sources, seed_urls, target_count, min_score, require_email, status)
     VALUES ('{}', $1, '{manual}', $2, 5, 0, FALSE, 'running') RETURNING *`,
    [types, seeds],
  );
  // Runs a search to the end and returns its row.
  const run = async (types, seeds) => {
    const row = await newJob(types, seeds);
    const res = await runScrapeJob(row);
    return { res, job: await db.one('SELECT * FROM scrape_jobs WHERE id = $1', [row.id]) };
  };
  const leadAt = (url) => db.one('SELECT * FROM leads WHERE website_url LIKE $1 ORDER BY id DESC LIMIT 1', [`${url.replace(/\/$/, '')}%`]).catch(() => null);
  const made = [];

  try {
    await db.query(`UPDATE scrape_jobs SET status = 'cancelled' WHERE status IN ('queued', 'running')`);
    await db.query('DELETE FROM domain_cache');

    // 1. The directory offers agencies and distributors only to a search that picks them, and brands only to others.
    await db.query(
      `INSERT INTO place_index (domain, place_id, name, website, category, label, verticals, weight, chain, locations, lat, lng, suburb, postcode)
       VALUES ('testlinepr.invalid', 'tp1', 'Testline Fashion PR', 'http://testlinepr.invalid/', 'public_relations', 'PR agency', '{agency}', 40, FALSE, 1, -33.886, 151.21, 'Surry Hills', '2010'),
              ('testwellimports.invalid', 'tp2', 'Testwell Wine Imports', 'http://testwellimports.invalid/', 'wine_wholesaler', 'Wine merchant and importer', '{wine,distributor}', 30, FALSE, 1, -33.9, 151.19, 'Alexandria', '2015')`,
    );
    const names = async (job) => (await dir.directoryCandidates(job)).candidates.map((c) => c.name);
    assert.ok(!(await names({ verticals: ['fashion'], lead_types: [] })).includes('Testline Fashion PR'));
    const agencies = (await dir.directoryCandidates({ verticals: [], lead_types: ['agency'] })).candidates;
    assert.deepEqual(agencies.map((c) => [c.name, c.vertical, c.leadTypeHint]), [['Testline Fashion PR', null, 'agency']]);
    assert.deepEqual(await names({ verticals: ['wine'], lead_types: ['distributor'] }), ['Testwell Wine Imports'], 'a search for distributors alone gets no brands');
    assert.ok((await names({ verticals: ['wine'], lead_types: [] })).includes('Testwell Wine Imports'), 'a wine merchant that imports is still a wine merchant');
    await db.query(`DELETE FROM place_index WHERE place_id IN ('tp1', 'tp2')`);

    // 2. A search for agencies keeps the one whose own site names luxury clients, with them, and leaves out the other.
    const { res: j1, job: job1 } = await run(['agency'], [sites.agency.url, sites.thin.url]);
    assert.equal(j1.status, 'done', job1.error || job1.stage);
    assert.equal(job1.qualified, 1, JSON.stringify(job1.log.map((l) => l.msg)));
    assert.equal(job1.reject_stats.no_luxury_clients, 1, JSON.stringify(job1.reject_stats));
    const agency = await leadAt(sites.agency.url);
    made.push(agency.id);
    assert.equal(agency.lead_type, 'agency');
    assert.deepEqual(agency.vendors.slice().sort(), ['Chanel', 'Gucci', 'Le Labo']);
    assert.ok(['fashion', 'fragrance'].includes(agency.vertical), agency.vertical);
    assert.ok(agency.signals.some((s) => /works with/.test(s)), JSON.stringify(agency.signals));
    assert.ok(job1.log.some((l) => /Names no luxury clients or brands/.test(l.msg)), JSON.stringify(job1.log.map((l) => l.msg)));

    // The lead panel suggests a line from the brands it names; it's only used when chosen.
    const panel = await api('GET', `/api/leads/${agency.id}`);
    assert.equal(panel.data.draft.sign.key, 'clients');
    assert.match(panel.data.draft.text, /^I saw you work with /);
    assert.equal(panel.data.lead.personal_line || null, null);

    // 3. A brand search leaves the agency out.
    await db.query('DELETE FROM leads WHERE id = $1', [agency.id]);
    made.length = 0;
    await db.query('DELETE FROM domain_cache');
    const { job: job2 } = await run([], [sites.agency.url]);
    assert.equal(job2.qualified, 0);
    assert.equal(job2.reject_stats.off_type, 1, JSON.stringify(job2.reject_stats));
    // Remembered: a brand search skips it for a while (websites added by hand are always checked), a search for agencies doesn't.
    const cached = await db.one(`SELECT reason, data, crawled_at FROM domain_cache WHERE outcome = 'rejected'`);
    assert.equal(cached.reason, 'off_type');
    assert.deepEqual([cached.data.partner, cached.data.as, cached.data.leadType], ['agency', null, 'agency']);
    const { rejectStillApplies } = await import('../src/scraper/cache-rules.js');
    assert.equal(rejectStillApplies(cached, { lead_types: [] }), true);
    assert.equal(rejectStillApplies(cached, { lead_types: ['agency'] }), false);

    // 4. A search for distributors follows "distributed in Australia by" on a brand's own pages to the distributor.
    const { res: j4, job: job4 } = await run(['distributor', 'indie_brand', 'luxury_house'], [sites.label.url]);
    assert.equal(j4.status, 'done', job4.error || job4.stage);
    const distributor = await leadAt(sites.distributor.url);
    assert.ok(distributor, JSON.stringify(job4.log.map((l) => l.msg)));
    made.push(distributor.id);
    assert.equal(distributor.lead_type, 'distributor');
    assert.equal(distributor.source, 'distributor_line');
    assert.deepEqual(distributor.vendors.slice().sort(), ['Byredo', 'Diptyque']);
    assert.equal(distributor.vertical, 'fragrance');
    const label = await leadAt(sites.label.url);
    if (label) made.push(label.id);

    // 5. Their own starter sequence: offered as a starter cadence, and added once to an existing list of templates.
    const starters = (await api('GET', '/api/cadences')).data.templates;
    assert.ok(starters.some((t) => t.key === 'partners' && t.name === 'Agencies & distributors' && t.steps === 3), JSON.stringify(starters));
    await db.query(`DELETE FROM outreach_templates WHERE name = 'Agencies & distributors'`);
    const had = (await db.one('SELECT COUNT(*)::int AS n FROM outreach_templates')).n;
    await mods.settings.setState('outreach_templates_seeded', true); // seeded before the fourth starter existed
    const before = (await api('GET', '/api/outreach/templates')).data;
    assert.equal(before.filter((x) => x.name === 'Agencies & distributors').length, 1, 'added once');
    assert.equal(before.length, had + 1, 'the others are not added again');
    const again = (await api('GET', '/api/outreach/templates')).data;
    assert.equal(again.length, before.length);
  } finally {
    if (made.length) await db.query('DELETE FROM leads WHERE id = ANY($1)', [made]);
    await db.query(`DELETE FROM place_index WHERE place_id IN ('tp1', 'tp2')`);
    await db.query('DELETE FROM domain_cache');
    await close();
  }
});

// ---------------------------------------------------------------------------
// Files on outreach emails (src/email/attachments.js): PDFs and pictures, checked when they're added,
// sent as attachments after the words, and kept while an email that's due names them.
// ---------------------------------------------------------------------------
test('files on emails: checked when added, sent as attachments over SMTP and the Gmail API, and kept while emails need them', { skip }, async () => {
  const { db } = mods;
  const { setState } = mods.settings;
  await api('POST', '/api/auth/login', { username: 'studio', password: 'correct horse battery' });
  await api('PUT', '/api/settings', {
    sending: { days: [0, 1, 2, 3, 4, 5, 6], start_time: '00:00', end_time: '23:59', skip_public_holidays: false, quiet_enabled: false },
  });
  // A clean slate: nothing left in the queue from earlier tests, whose emails move out of today's limits.
  await db.query(`UPDATE campaign_leads SET status = 'cancelled' WHERE status IN ('pending', 'in_progress')`);
  await db.query(`UPDATE messages SET created_at = created_at - INTERVAL '3 days' WHERE direction = 'out'`);
  await setState('sender:guard_reset_at', new Date(Date.now() - 1000).toISOString());
  await api('POST', '/api/sending/resume');
  await passingDnsChecks();
  // Careful mode only when this test turns it on: earlier tests' opt-outs move out of the week it looks at.
  await db.query(`UPDATE suppressions SET created_at = created_at - INTERVAL '8 days' WHERE created_at > NOW() - INTERVAL '8 days'`);
  await db.query(`DELETE FROM messages WHERE kind = 'complaint'`);
  assert.ok(!(await api('GET', '/api/sending/status')).data.careful?.on);
  const { insertLead } = await import('../src/scraper/evaluate.js');
  const lead = async (n) => {
    const domain = `filetest${n}.com.au`;
    const id = await insertLead(db, {
      company: `Filetest ${n}`, domain, website_url: `https://${domain}/`, vertical: 'fashion', lead_type: 'indie_brand',
      email: `mia@${domain}`, email_role: 'personal', first_name: 'Mia', quality_score: 70, source: 'overture',
    });
    await db.query(`INSERT INTO mx_cache (domain, ok, detail) VALUES ($1, TRUE, 'test') ON CONFLICT (domain) DO UPDATE SET ok = TRUE`, [domain]);
    return id;
  };
  const upload = async (bytes, name) => {
    const form = new FormData();
    form.append('file', new Blob([bytes]), name);
    const res = await fetch(`${base}/api/attachments`, { method: 'POST', headers: { Cookie: cookieHeader() }, body: form });
    return { status: res.status, data: await res.json() };
  };
  const fileAt = (id, q = '') => fetch(`${base}/api/attachments/${id}/file${q}`, { headers: { Cookie: cookieHeader() } });
  const pdf = (content = '') => Buffer.from(
    `%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n3 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`,
    'latin1',
  );
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('a picture of the work, for the test')]);
  const deckBytes = pdf('BT /F1 24 Tf 72 720 Td (Human Studios) Tj ET');
  const sentTo = (n) => db.one(`SELECT attachments FROM messages WHERE direction = 'out' AND to_email = $1 ORDER BY id DESC LIMIT 1`, [`mia@filetest${n}.com.au`]);
  const PERSONAL_BODY = 'Hi {{first_name|there}},\n\n{{personal_line|I have been following your recent work.}}\n\nI run Human Studios, a creative studio here in Sydney, and had an idea for {{business}} I would love to show you over a coffee.\n\nWould next week suit?\n\n{{sender_first_name|Alex}}';

  try {
    // 1. Each file is checked by what's in it; one that can't go says what to attach instead, and isn't kept.
    let lib = (await api('GET', '/api/attachments')).data;
    assert.deepEqual(lib.files, []);
    assert.deepEqual(lib.limits, { max_file_bytes: 10 * 1024 * 1024, max_email_bytes: 10 * 1024 * 1024, max_files: 5, heavy_bytes: 5 * 1024 * 1024 });
    let r = await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'logo.svg');
    assert.equal(r.status, 415);
    assert.match(r.data.message, /SVG pictures can carry scripts/);
    r = await upload(pdf('<< /S /JavaScript /JS (app.alert(1)) >>'), 'deck.pdf');
    assert.equal(r.status, 415);
    assert.match(r.data.message, /^This PDF has scripts/);
    r = await upload(Buffer.concat([deckBytes, Buffer.alloc(10 * 1024 * 1024)]), 'huge.pdf');
    assert.equal(r.status, 413);
    assert.match(r.data.message, /over 10 MB/);
    assert.equal((await api('POST', '/api/attachments', { file: 'x' })).status, 400);
    assert.deepEqual((await api('GET', '/api/attachments')).data.files, [], 'nothing turned away is kept');

    // A PDF named in UTF-8; the same file again is the one already there; a PNG called .jpeg goes as .png.
    r = await upload(deckBytes, 'Human Studios – Deck.pdf');
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const deck = r.data.file;
    assert.deepEqual([deck.filename, deck.content_type, deck.kind, deck.size], ['Human Studios – Deck.pdf', 'application/pdf', 'pdf', deckBytes.length]);
    r = await upload(deckBytes, 'Human Studios – Deck.pdf');
    assert.equal(r.status, 200);
    assert.deepEqual([r.data.existing, r.data.file.id], [true, deck.id]);
    r = await upload(PNG, 'work.jpeg');
    assert.equal(r.status, 201);
    const work = r.data.file;
    assert.deepEqual([work.filename, work.content_type, work.kind], ['work.png', 'image/png', 'image']);

    // The file opens in the browser (a PDF in its viewer, which the app's CSP would block) or downloads, under its name.
    let res = await fileAt(deck.id);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/pdf');
    assert.equal(res.headers.get('content-disposition'), 'inline; filename="Human Studios _ Deck.pdf"; filename*=UTF-8\'\'Human%20Studios%20%E2%80%93%20Deck.pdf');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('content-security-policy'), null);
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(deckBytes));
    res = await fileAt(work.id, '?download=1');
    assert.match(res.headers.get('content-disposition'), /^attachment; filename="work\.png"/);
    assert.ok(res.headers.get('content-security-policy'), 'a picture keeps the CSP');
    assert.equal((await fetch(`${base}/api/attachments/${deck.id}/file`)).status, 401, 'files need a sign-in');
    r = await api('PATCH', `/api/attachments/${deck.id}`, { filename: 'Studio deck' });
    assert.equal(r.data.file.filename, 'Studio deck.pdf', 'renamed, it keeps its type’s extension');

    // 2. The preview and the inbox check show the files; the follow-up in the thread goes without them.
    const [l1, l2, l3, l4, l5, l6] = [await lead(1), await lead(2), await lead(3), await lead(4), await lead(5), await lead(6)];
    const WITH_FILES = { ...PLAIN, attachment_ids: [deck.id, work.id] };
    r = await api('POST', '/api/outreach/preview', { ...WITH_FILES, lead_id: l1 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data.attachments.map((f) => f.filename), ['Studio deck.pdf', 'work.png']);
    assert.ok(r.data.lint.issues.some((i) => i.code === 'attachments' && i.level === 'warn'), JSON.stringify(r.data.lint.issues));
    r = await api('POST', '/api/outreach/preview', { ...WITH_FILES, lead_id: l1, step: 2 });
    assert.deepEqual(r.data.attachments, []);
    r = await api('POST', '/api/outreach/send', { ...PLAIN, attachment_ids: [deck.id, 999999], lead_ids: [l1] });
    assert.equal(r.status, 400);
    assert.match(r.data.message, /deleted from the library/);
    r = await api('POST', '/api/outreach/send', { ...PLAIN, attachment_ids: [1, 2, 3, 4, 5, 6], lead_ids: [l1] });
    assert.equal(r.status, 400);
    assert.match(r.data.message, /up to 5 files/);

    // 3. "Send to N leads" with files: queued, and the deck can't be deleted while the email is due.
    r = await api('POST', '/api/outreach/send', { ...WITH_FILES, lead_ids: [l1] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.queued, 1);
    const { rows: steps } = await db.query('SELECT attachment_ids FROM campaign_steps WHERE campaign_id = $1 ORDER BY step_order', [r.data.campaign_id]);
    assert.deepEqual(steps.map((s) => s.attachment_ids), [[deck.id, work.id], []]);
    let h = (await api('GET', '/api/outreach/history?status=queued')).data;
    assert.equal(h.sends.find((x) => x.to_email === 'mia@filetest1.com.au').files, 2);
    r = await api('DELETE', `/api/attachments/${deck.id}`);
    assert.equal(r.status, 409);
    assert.match(r.data.message, /still attached to emails that are due to go/);
    assert.deepEqual(r.data.used_in.map((u) => [u.kind, u.step]), [['send', 1]]);

    // 4. Over SMTP: one email, the words first, then the files as attachments, exactly as added.
    assert.equal(await tick(), 'sent');
    const m = smtp.state.sent.at(-1);
    assert.deepEqual(m.envelope.to, ['mia@filetest1.com.au']);
    assert.match(unfold(m, 'Content-Type'), /^multipart\/mixed; boundary=/);
    assert.match(m.parsed.text, /^Hi Mia,/);
    assert.equal(m.parsed.html, false);
    assert.deepEqual(m.parsed.attachments.map((a) => [a.filename, a.contentType, a.contentDisposition, a.size]),
      [['Studio deck.pdf', 'application/pdf', 'attachment', deckBytes.length], ['work.png', 'image/png', 'attachment', PNG.length]]);
    assert.ok(m.parsed.attachments[0].content.equals(deckBytes));
    assert.deepEqual((await sentTo(1)).attachments, [
      { id: deck.id, name: 'Studio deck.pdf', size: deckBytes.length, type: 'application/pdf' },
      { id: work.id, name: 'work.png', size: PNG.length, type: 'image/png' },
    ]);
    h = (await api('GET', '/api/outreach/history')).data;
    const row = h.sends.find((x) => x.to_email === 'mia@filetest1.com.au');
    assert.equal(row.files, 2);
    const person = (await api('GET', `/api/outreach/people/${row.id}`)).data;
    assert.deepEqual(person.timeline.find((t) => t.type === 'email_out').attachments.map((f) => f.name), ['Studio deck.pdf', 'work.png']);
    const panel = (await api('GET', `/api/leads/${l1}`)).data;
    assert.deepEqual(panel.messages.find((x) => x.direction === 'out').attachments.map((f) => f.name), ['Studio deck.pdf', 'work.png']);
    lib = (await api('GET', '/api/attachments')).data;
    assert.deepEqual(lib.files.find((f) => f.id === deck.id).used_in, [], 'sent, and the follow-up has no files: nothing holds the deck now');

    // 5. A template keeps its files.
    r = await api('POST', '/api/outreach/templates', { name: 'With the picture', subject: 'A picture for {{business}}', body: PLAIN.body, attachment_ids: [work.id] });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const tmpl = r.data;
    assert.deepEqual([tmpl.attachment_ids, tmpl.attachments.map((f) => f.filename)], [[work.id], ['work.png']]);

    // 6. A cadence: version A carries the deck, version B doesn't.
    r = await api('POST', '/api/cadences', { template: 'brands', name: 'Files cadence' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const cadenceId = r.data.cadence.id;
    const first = r.data.steps[0];
    r = await api('PUT', `/api/cadences/${cadenceId}`, {
      name: 'Files cadence',
      steps: [{
        id: first.id, kind: 'email', delay_days: 0,
        variants: [
          { id: first.variants[0].id, subject: 'An idea for {{business}}', body_text: PERSONAL_BODY, attachment_ids: [deck.id], active: true },
          { subject: 'A thought for {{business}}', body_text: PERSONAL_BODY, active: true },
        ],
      }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data.steps[0].variants.map((v) => [v.label, v.attachment_ids]), [['A', [deck.id]], ['B', []]]);
    assert.equal(r.data.steps[0].variants[0].attachments[0].filename, 'Studio deck.pdf');
    const previewA = await api('POST', '/api/cadences/preview', { steps: r.data.steps, step_index: 0, variant_index: 0, lead_id: l2 });
    assert.deepEqual(previewA.data.attachments.map((f) => f.filename), ['Studio deck.pdf']);
    assert.equal((await api('DELETE', `/api/attachments/${deck.id}`)).status, 409, 'a cadence that hasn’t ended holds its files');

    // Careful mode (someone replied this week calling an email spam): first emails go only without files. The cadence's
    // person gets version B; an email whose only version carries a picture waits.
    for (const id of [l2, l3]) assert.equal((await api('PATCH', `/api/leads/${id}`, { personal_line: 'Loved the linen edit in your latest lookbook.' })).status, 200);
    await db.query(`INSERT INTO messages (direction, kind, from_email, to_email, subject, snippet)
      VALUES ('in', 'complaint', 'x@complain.test', 'hello@humanstudios.co', 'Re: x', 'this is spam')`);
    r = await api('POST', `/api/cadences/${cadenceId}/people`, { lead_ids: [l2] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal((await api('POST', `/api/cadences/${cadenceId}/start`)).status, 200);
    r = await api('POST', '/api/outreach/send', { ...PLAIN, body: PERSONAL_BODY, follow_up: { enabled: false }, attachment_ids: [work.id], lead_ids: [l3] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.data.warnings.some((w) => /^Careful mode is on.* and no files attached go out: 0 of these 1 can go now/.test(w)), JSON.stringify(r.data.warnings));
    const before = smtp.state.sent.length;
    assert.equal(await tick(), 'sent');
    assert.equal(await tick(), 'idle', 'the email with a picture waits while careful mode is on');
    assert.equal(smtp.state.sent.length, before + 1);
    const b = smtp.state.sent.at(-1);
    assert.deepEqual(b.envelope.to, ['mia@filetest2.com.au']);
    assert.equal(b.parsed.subject, 'A thought for Filetest 2', 'version B, the one without files');
    assert.deepEqual(b.parsed.attachments, []);
    assert.match(unfold(b, 'Content-Type'), /^text\/plain; charset=utf-8/i, 'without files, one text/plain part');
    assert.equal((await sentTo(2)).attachments, null);
    assert.equal((await api('GET', '/api/sending/status')).data.careful.heldFirstEmails, 1);
    // Careful mode over: the email with the picture goes.
    await db.query(`DELETE FROM messages WHERE kind = 'complaint'`);
    assert.equal(await tick(), 'sent');
    assert.deepEqual(smtp.state.sent.at(-1).envelope.to, ['mia@filetest3.com.au']);
    assert.deepEqual(smtp.state.sent.at(-1).parsed.attachments.map((a) => a.filename), ['work.png']);

    // 7. Through the Gmail API: a small email as JSON, a big one as the email itself through the upload address.
    if (!(await api('GET', '/api/gmail/status')).data.clientConfigured) {
      assert.equal((await api('POST', '/api/gmail/client', { client_id: mock.state.clientId, client_secret: mock.state.clientSecret })).status, 200);
    }
    const connect = new URL((await api('POST', '/api/gmail/connect')).data.url);
    const cb = await api('GET', `/api/gmail/oauth/callback?${new URLSearchParams({ state: connect.searchParams.get('state'), code: 'good-code' })}`);
    assert.equal(new URL(cb.headers.get('location'), 'https://x').searchParams.get('gmail'), 'connected');
    await setState('sender:next_send_after', null);
    r = await api('POST', `/api/leads/${l4}/send`, { subject: 'The picture', body_text: 'Hi Mia,\n\nHere is the picture of the shoot I mentioned.\n\nBest,', attachment_ids: [work.id] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.queued, undefined, 'sent at once');
    let g = mock.state.sent.at(-1);
    assert.equal(g.via, 'json');
    assert.match(header(g, 'Content-Type'), /^multipart\/mixed/);
    assert.match(g.body.replace(/\r\n[ \t]+/g, ' '), /Content-Disposition: attachment; filename=work\.png/);
    assert.equal((await sentTo(4)).attachments[0].name, 'work.png');

    const lookbook = pdf('0123456789abcdef\n'.repeat(250000)); // 4.25 MB: too big for Gmail's JSON send once base64'd
    r = await upload(lookbook, 'Lookbook.pdf');
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const big = r.data.file;
    await setState('sender:next_send_after', null);
    r = await api('POST', `/api/leads/${l5}/send`, { subject: 'The lookbook', body_text: 'Hi Mia,\n\nThe lookbook, as promised.\n\nBest,', attachment_ids: [big.id] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    g = mock.state.sent.at(-1);
    assert.equal(g.via, 'upload');
    assert.equal(g.askedThread, null);
    const part = g.body.split(/\r\n--[^\r\n]+\r\n/).find((p) => /filename=Lookbook\.pdf/.test(p.replace(/\r\n[ \t]+/g, ' ')));
    assert.ok(Buffer.from(part.split('\r\n\r\n')[1].replace(/\s+/g, ''), 'base64').equals(lookbook), 'the file arrives whole');
    assert.equal((await sentTo(5)).attachments[0].name, 'Lookbook.pdf');

    // 8. A file gone by the time its email is due (taken straight out of the database): the email fails rather than
    // going without it.
    r = await api('POST', '/api/outreach/send', { ...PLAIN, follow_up: { enabled: false }, attachment_ids: [big.id], lead_ids: [l6] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await db.query('DELETE FROM attachments WHERE id = $1', [big.id]);
    const sentCount = mock.state.sent.length;
    await tick();
    assert.equal(mock.state.sent.length, sentCount, 'nothing went');
    const failed = await db.one('SELECT status, error FROM campaign_leads WHERE campaign_id = $1', [r.data.campaign_id]);
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /deleted from the library, so it wasn’t sent/);

    // 9. Deleting: a template only loses the file; a cadence holds it until the cadence ends. Emails sent keep their record.
    r = await api('DELETE', `/api/attachments/${deck.id}`);
    assert.equal(r.status, 409);
    assert.deepEqual(r.data.used_in.map((u) => [u.kind, u.name, u.step, u.version]), [['cadence', 'Files cadence', 1, 'A']]);
    r = await api('DELETE', `/api/attachments/${work.id}`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data.removed_from, { templates: 1 });
    const t2 = (await api('GET', '/api/outreach/templates')).data.find((x) => x.id === tmpl.id);
    assert.deepEqual([t2.attachment_ids, t2.attachments], [[], []]);
    assert.equal((await sentTo(4)).attachments[0].name, 'work.png');
    assert.equal((await api('POST', `/api/cadences/${cadenceId}/end`)).status, 200);
    assert.equal((await api('DELETE', `/api/attachments/${deck.id}`)).status, 200);
    assert.deepEqual((await api('GET', '/api/attachments')).data.files, []);
    assert.equal((await fileAt(deck.id)).status, 404);

    // 10. Admin's "What works" splits the leads emailed by whether an email carried a file.
    const seg = (await api('GET', '/api/admin/segments')).data.segments.files;
    assert.ok(seg.find((x) => x.key === 'files')?.emailed >= 4, JSON.stringify(seg));
    assert.ok(seg.some((x) => x.key === 'none'));
  } finally {
    await db.query(`DELETE FROM messages WHERE kind = 'complaint'`);
    await db.query(`UPDATE campaign_leads SET status = 'cancelled' WHERE status IN ('pending', 'in_progress')`);
    if ((await api('GET', '/api/gmail/status')).data.connected) await api('POST', '/api/gmail/disconnect');
  }
});
