// The Outreach tab (laid out like RawLeads: Send Emails / Templates / History / Settings) on the
// Human Studios engine. "Send to N leads" doesn't blast them: it queues the emails, and the sender
// sends them one at a time inside Sydney business hours, under the daily cap and warm-up, and checks
// every opt-out again just before each email. Replies, bounces and opt-outs stop a lead's follow-up.
import { Router } from 'express';
import { idParam, pageNumber, toId } from '../utils/input.js';
import { config } from '../config.js';
import { query, one, tx } from '../db.js';
import { decrypt } from '../crypto.js';
import { getSettings, updateSettings, getState, setState } from '../settings.js';
import {
  getMailAccount, publicMailAccount, readMailForm, checkMailLogin, explainFailedCheck, saveMailAccount, disconnectMailAccount, markMailAccount, PROVIDERS,
  getMailbox,
} from '../email/mailbox.js';
import { connectionStatus } from '../email/gmail.js';
import { syncInbox } from '../email/inbox.js';
import { smtpReachability } from '../email/reachability.js';
import { renderStep, missingTagsFor, mergeData, asciiPunctuation, SAMPLE_LEAD, MERGE_TAGS } from '../email/compose.js';
import { renderMergeTags } from '../utils/text.js';
import { cleanBuilder, safeUrl, renderBuilderEmail, builderTemplates } from '../email/builder.js';
import { lintEmail, sameWordingWarning } from '../email/lint.js';
import { bookingFor, bookingLine } from '../email/signature.js';
import { composeAndSend, senderIdentity, senderStatus, sendStats, SENDABLE } from '../email/sender.js';
import { loadSuppressions } from '../email/suppress.js';
import { unsubscribeUrl } from '../email/unsubscribe.js';
import { effectiveDailyCap, estimateFinish } from '../email/policy.js';
import { TEMPLATES } from '../email/templates.js';
import { VERTICALS, LEAD_TYPES } from '../scraper/taxonomy.js';
import { LEAD_COLS, RECENT_DAYS, blockReason, parseIds } from '../email/recipients.js';
import { readAttachmentIds, filesFor, fileDetails } from '../email/attachments.js';
import { KIND_LABEL } from './cadences.js';

const r = Router();
r.param('id', idParam);

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const MAX_SEND = 1000;

// Where a lead came from, grouped the way RawLeads shows sources (map pin / globe), plus our own.
const SOURCE_GROUPS = {
  google_maps: { label: 'Google Maps', sources: ['google_places', 'serpapi_maps', 'osm'] },
  google_search: { label: 'Web & editorial', sources: ['serpapi', 'editorial', 'starter'] },
  manual: { label: 'Added by you', sources: ['manual', 'import'] },
};
const SOURCE_LABELS = {
  google_places: 'Google Maps', serpapi_maps: 'Google Maps', osm: 'OpenStreetMap', serpapi: 'Google Search', editorial: 'Editorial (Broadsheet, Urban List)',
  starter: 'Human Studios starter list', manual: 'Added by hand', import: 'CSV import',
  distributor_line: 'Named on a brand’s site as its distributor',
};
const srcGroup = (source) => Object.entries(SOURCE_GROUPS).find(([, g]) => g.sources.includes(source))?.[0] || 'google_search';

async function clearReconnectPause() {
  const settings = await getSettings({ fresh: true });
  if (/Gmail access stopped working|app password/.test(settings.sending.auto_paused_reason || '')) {
    await updateSettings({ sending: { paused: false, auto_paused_reason: '' } });
  }
}

// ---------------------------------------------------------------------------
// Settings: hello@'s Gmail, connected with an app password (SMTP sends, IMAP reads replies)
// ---------------------------------------------------------------------------
async function mailSetup() {
  const [row, settings, mailbox, gmail] = await Promise.all([getMailAccount(), getSettings({ fresh: true }), getMailbox(), connectionStatus()]);
  return {
    ...publicMailAccount(row, settings),
    active: mailbox.kind,
    ready: Boolean(mailbox.kind) && mailbox.connected,
    mailbox_email: mailbox.email,
    sync_error: mailbox.syncError || null,
    gmail_api: {
      connected: gmail.connected, status: gmail.status, email: gmail.email, client_configured: gmail.clientConfigured, last_error: gmail.lastError,
    },
  };
}

r.get('/outreach/smtp', async (_req, res) => res.json(await mailSetup()));

// A failed check, in plain words: a sending server that can't be reached at all (blocked email
// ports) is told apart from a wrong password, and the IMAP result says whether the password is right.
const failedCheck = (check, acct) => ({
  message: explainFailedCheck(check, acct),
  imap: check.imap,
  smtp_blocked: Boolean(check.smtp.blocked),
  password_ok: check.smtp.blocked ? check.imap.ok : null,
  railway: config.platform.railway,
});

// Can this server reach Gmail's sending server at all? (Railway blocks email ports below Pro.)
r.get('/outreach/smtp/reachability', async (req, res) => {
  const acct = await getMailAccount();
  const gmail = PROVIDERS.gmail.smtp_host;
  const host = acct?.smtp_host || gmail;
  const ports = host === gmail ? [587, 465] : [Number(acct.smtp_port) || 587];
  res.json(await smtpReachability({ host, ports, fresh: req.query.fresh === '1' }));
});

// "Save Settings": checks the app password with Google first, so a typo is never saved.
r.post('/outreach/smtp', async (req, res) => {
  const existing = await getMailAccount();
  const { values, error } = readMailForm(req.body || {}, existing);
  if (error) return res.status(400).json({ message: error });
  const check = await checkMailLogin(values, values.password);
  if (!check.smtp.ok) return res.status(400).json(failedCheck(check, values));
  await saveMailAccount(values, check);
  const fromName = req.body?.smtp_from_name ?? req.body?.from_name;
  if (fromName !== undefined) await updateSettings({ sender: { from_name: String(fromName || '') } });
  await clearReconnectPause();
  syncInbox().catch(() => {});
  res.json({
    ...(await mailSetup()),
    message: check.imap.ok
      ? `✓ Settings saved — ${values.username} is connected.`
      : `Saved. ${values.username} can send, but replies can’t be read yet: ${check.imap.error}`,
    warning: check.imap.ok ? null : check.imap.error,
  });
});

// "Test Connection": tests what's in the form (blank password = the saved one), or the saved settings.
r.post('/outreach/smtp/test', async (req, res) => {
  const existing = await getMailAccount();
  const b = req.body || {};
  let acct;
  let pass;
  if (b.smtp_user || b.smtp_host || b.smtp_pass) {
    const { values, error } = readMailForm(b, existing);
    if (error) return res.status(400).json({ message: error });
    acct = values;
    pass = values.password;
  } else {
    if (!existing?.password_enc) return res.status(400).json({ message: 'Save your email settings first, then test them.' });
    acct = existing;
    pass = decrypt(existing.password_enc);
  }
  const check = await checkMailLogin(acct, pass);
  if (!check.smtp.ok) return res.status(400).json(failedCheck(check, acct));
  const isSaved = Boolean(existing?.password_enc) && acct.username === existing.username && acct.smtp_host === existing.smtp_host
    && Number(acct.smtp_port) === Number(existing.smtp_port) && pass === decrypt(existing.password_enc);
  if (isSaved) {
    await markMailAccount({ status: 'connected', last_error: null, imap_error: check.imap.ok ? null : check.imap.error, verified_at: new Date() });
    await clearReconnectPause();
  }
  res.json({
    ok: true,
    saved: isSaved,
    message: check.imap.ok
      ? `✓ Connection successful! ${acct.username} can send, and replies will be read.${isSaved ? '' : ' Click Save Settings to use it.'}`
      : `Sending works, but replies can’t be read yet: ${check.imap.error}`,
    warning: check.imap.ok ? null : check.imap.error,
  });
});

r.delete('/outreach/smtp', async (_req, res) => {
  await disconnectMailAccount();
  res.json(await mailSetup());
});

// Everything the composer needs to show an email exactly as it will be sent.
r.get('/outreach/meta', async (_req, res) => {
  const [settings, mailbox] = await Promise.all([getSettings({ fresh: true }), getMailbox()]);
  const sender = senderIdentity(settings, mailbox);
  res.json({
    sender: { name: sender.name, email: sender.email, first_name: settings.sender.first_name || '' },
    signature: settings.sender.signature || '',
    // The "Book a call" link a first email gets ({ url, label, line }), or null (Settings → Sender & signature).
    booking: (() => { const b = bookingFor(settings.sender, { firstEmail: true }); return b && { ...b, line: bookingLine(b) }; })(),
    opt_out: settings.compliance.include_opt_out !== false ? settings.compliance.opt_out_text || '' : '',
    unsubscribe_link: Boolean(unsubscribeUrl(config.unsubscribeBaseUrl, 'x@example.com', null)),
    merge_tags: MERGE_TAGS,
    sample_lead: SAMPLE_LEAD,
    sectors: Object.entries(VERTICALS).map(([key, v]) => ({ key, label: v.label })),
    lead_types: Object.entries(LEAD_TYPES).map(([key, v]) => ({ key, label: v.label })),
    sources: Object.entries(SOURCE_GROUPS).map(([key, g]) => ({ key, label: g.label })),
    follow_up_default: TEMPLATES[0]?.steps?.[1]?.body_text || '',
  });
});

// ---------------------------------------------------------------------------
// Templates (RawLeads shape: { id, name, subject, body, builder_json }, plus the files attached:
// attachment_ids and their details in attachments)
// ---------------------------------------------------------------------------
async function templatesOut(rows) {
  const files = await fileDetails(rows.map((t) => t.attachment_ids || []));
  return rows.map((t) => ({
    ...t,
    builder_json: t.builder_json ? JSON.stringify(t.builder_json) : null,
    attachment_ids: (t.attachment_ids || []).filter((id) => files.has(id)),
    attachments: (t.attachment_ids || []).map((id) => files.get(id)).filter(Boolean),
  }));
}

function readTemplate(b = {}) {
  const name = String(b.name || '').trim().slice(0, 120);
  const subject = String(b.subject || '').trim().slice(0, 200);
  if (!name || !subject) return { error: 'Give the template a name and a subject.' };
  const files = readAttachmentIds(b.attachment_ids);
  if (files.error) return { error: files.error };
  let builder = null;
  if (b.builder_json) {
    builder = cleanBuilder(b.builder_json);
    const raw = typeof b.builder_json === 'string' ? (() => { try { return JSON.parse(b.builder_json); } catch { return null; } })() : b.builder_json;
    if (!builder && !raw?.rawMode) return { error: 'The design couldn’t be read. Try again.' };
  }
  return { values: { name, subject, body: String(b.body || '').slice(0, 20000), builder, attachment_ids: files.ids } };
}

// The plain-text starters written for Human Studios' leads (their first emails), each added once: all of them on
// first open into an empty list, and a starter added later (agencies and distributors) once into an existing list.
// The state lists the starters already added ('true' from before it did: the first three).
const FIRST_STARTERS = ['brands', 'stockists', 'civic'];
async function seedTemplates() {
  const state = await getState('outreach_templates_seeded');
  const done = new Set(Array.isArray(state) ? state : (state ? FIRST_STARTERS : []));
  if (TEMPLATES.every((t) => done.has(t.key))) return;
  await tx(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(72406)'); // one request seeds; the others wait, then find it done
    const now = (await db.query(`SELECT value FROM settings WHERE key = 'state:outreach_templates_seeded'`)).rows[0]?.value;
    const already = new Set(Array.isArray(now) ? now : (now ? FIRST_STARTERS : []));
    let todo = TEMPLATES.filter((t) => !already.has(t.key) && t.steps?.[0]);
    // First open: only into an empty list, never among templates you made yourself.
    if (!now && (await db.query('SELECT COUNT(*)::int AS n FROM outreach_templates')).rows[0].n) todo = [];
    for (const t of todo) {
      // eslint-disable-next-line no-await-in-loop
      await db.query('INSERT INTO outreach_templates (name, subject, body) VALUES ($1, $2, $3)', [t.name, t.steps[0].subject, t.steps[0].body_text]);
    }
    await db.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('state:outreach_templates_seeded', $1::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [JSON.stringify(TEMPLATES.map((t) => t.key))],
    );
  });
}

r.get('/outreach/templates', async (_req, res) => {
  await seedTemplates();
  const { rows } = await query('SELECT * FROM outreach_templates ORDER BY updated_at DESC, id DESC');
  res.json(await templatesOut(rows));
});

r.post('/outreach/templates', async (req, res) => {
  const { values, error } = readTemplate(req.body);
  if (error) return res.status(400).json({ message: error });
  // The files are held while the template is saved, so one can't be deleted from the library half-way.
  const row = await tx(async (db) => {
    await filesFor(values.attachment_ids, db, { lock: true });
    return (await db.query(
      'INSERT INTO outreach_templates (name, subject, body, builder_json, attachment_ids) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [values.name, values.subject, values.body, values.builder ? JSON.stringify(values.builder) : null, values.attachment_ids],
    )).rows[0];
  });
  res.status(201).json((await templatesOut([row]))[0]);
});

r.put('/outreach/templates/:id', async (req, res) => {
  const { values, error } = readTemplate(req.body);
  if (error) return res.status(400).json({ message: error });
  const row = await tx(async (db) => {
    await filesFor(values.attachment_ids, db, { lock: true });
    return (await db.query(
      `UPDATE outreach_templates SET name = $2, subject = $3, body = $4, builder_json = $5, attachment_ids = $6, updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [req.params.id, values.name, values.subject, values.body, values.builder ? JSON.stringify(values.builder) : null, values.attachment_ids],
    )).rows[0];
  });
  if (!row) return res.status(404).json({ message: 'Not found' });
  res.json((await templatesOut([row]))[0]);
});

r.delete('/outreach/templates/:id', async (req, res) => {
  await query('DELETE FROM outreach_templates WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Recipients: leads with an email, best first, each marked ready or with the reason it can't be emailed
// ---------------------------------------------------------------------------
function recipientOut(l, blocked) {
  return {
    id: l.id,
    business_name: l.company,
    contact_name: l.contact_name || null,
    first_name: l.first_name || null,
    email: l.email,
    email_role: l.email_role || null,
    source: srcGroup(l.source),
    source_label: SOURCE_LABELS[l.source] || l.source,
    location: l.suburb || l.city || null,
    sector: l.vertical,
    sector_label: VERTICALS[l.vertical]?.label || l.category || null,
    lead_type: l.lead_type,
    category: l.category,
    score: l.quality_score,
    tier: l.tier,
    status: l.status,
    last_contacted_at: l.last_contacted_at,
    has_personal_line: Boolean(String(l.personal_line || '').trim()),
    blocked,
    ready: !blocked,
  };
}

r.get('/outreach/recipients', async (req, res) => {
  const where = ['l.email IS NOT NULL'];
  const params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replaceAll('$?', `$${params.length}`)); };
  const q = req.query;
  if (q.search) add('(l.company ILIKE $? OR l.email ILIKE $? OR l.suburb ILIKE $? OR l.category ILIKE $? OR l.contact_name ILIKE $? OR l.domain ILIKE $?)', `%${String(q.search).trim()}%`);
  if (q.source && SOURCE_GROUPS[q.source]) add('l.source = ANY($?)', SOURCE_GROUPS[q.source].sources);
  if (q.sector) add('l.vertical = ANY($?)', String(q.sector).split(','));
  if (q.lead_type) add('l.lead_type = ANY($?)', String(q.lead_type).split(','));
  if (q.tier) add('l.tier = ANY($?)', String(q.tier).split(','));
  const include = parseIds(q.include);
  params.push(include);
  const includeParam = `$${params.length}`;
  const [{ rows }, settings, suppressions] = await Promise.all([
    query(
      `SELECT ${LEAD_COLS} FROM leads l WHERE ${where.join(' AND ')} OR l.id = ANY(${includeParam})
       ORDER BY (l.id = ANY(${includeParam})) DESC, l.quality_score DESC NULLS LAST, l.id DESC LIMIT 3000`,
      params,
    ),
    getSettings(),
    loadSuppressions(),
  ]);
  const now = Date.now();
  const all = rows.map((l) => recipientOut(l, blockReason(l, { suppressions, settings, now })));
  const ready = all.filter((l) => l.ready).length;
  const shown = q.show === 'all' ? all : all.filter((l) => l.ready || include.includes(l.id));
  res.json({ leads: shown.slice(0, 1000), total: all.length, ready, shown: shown.length });
});

// ---------------------------------------------------------------------------
// The email being sent: plain text (default) or the RawLeads builder (opt-in), plus an optional follow-up
// ---------------------------------------------------------------------------
function readEmail(b = {}) {
  const builderInput = b.builder ?? b.builder_json ?? null;
  // Files go with the first email; the follow-up is a short plain reply in the same thread.
  const files = readAttachmentIds(b.attachment_ids);
  if (files.error) return { error: files.error };
  const rawMode = b.mode ? b.mode !== 'builder' : (b.rawMode !== undefined ? Boolean(b.rawMode) : !builderInput);
  const subject = String(b.subject ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  const steps = [];
  if (rawMode) {
    const body = String(b.body ?? b.rawBody ?? '').replace(/\r\n/g, '\n').trim().slice(0, 10000);
    if (!subject) return { error: 'Add a subject line.' };
    if (!body) return { error: 'Write the email first.' };
    steps.push({ step_order: 1, delay_days: 0, subject, body_text: body, body_html: '', builder: null, attachment_ids: files.ids });
  } else {
    const builder = cleanBuilder(builderInput);
    if (!builder) return { error: 'The design couldn’t be read. Try again.' };
    const subj = subject || builder.subject;
    if (!subj) return { error: 'Add a subject line.' };
    if (!builder.blocks.some((x) => x.type === 'text' && x.content.trim())) return { error: 'Add some text to the email.' };
    for (const x of builder.blocks) {
      if (x.type === 'button' && !safeUrl(String(x.url || '').replace(/\{\{[^{}]*\}\}/g, 'x'))) {
        return { error: `The “${x.content || 'Button'}” button needs a full link starting with https://.` };
      }
      if (x.type === 'image' && x.src && !safeUrl(x.src, { images: true })) return { error: 'Images need a full https:// link.' };
    }
    builder.subject = subj;
    steps.push({ step_order: 1, delay_days: 0, subject: subj, body_text: '', body_html: '', builder, attachment_ids: files.ids });
  }
  const fu = b.follow_up || {};
  if (fu.enabled) {
    const body = String(fu.body || '').replace(/\r\n/g, '\n').trim().slice(0, 10000);
    if (!body) return { error: 'Write the follow-up, or switch it off.' };
    const delay = Math.min(30, Math.max(1, Number.parseInt(fu.delay_days, 10) || 3));
    // Follow-ups reply in the same thread, in plain text, with the first email quoted below.
    steps.push({ step_order: 2, delay_days: delay, subject: '', body_text: body, body_html: '', builder: null, attachment_ids: [] });
  }
  return { steps, mode: rawMode ? 'plain' : 'builder' };
}

/** readEmail, then the details of the first email's files (steps[0].files); a file that's gone is an error. */
async function readEmailWithFiles(b, db) {
  const read = readEmail(b);
  if (read.error) return read;
  try {
    read.steps[0].files = await filesFor(read.steps[0].attachment_ids, db);
  } catch (err) {
    if (err.status === 400) return { error: err.message };
    throw err;
  }
  return read;
}

const stepText = (s) => (s.builder ? builderTemplates(s.builder).join('\n\n') : s.body_text);

/** Pre-send checks on the template itself (errors block sending; warnings are shown). */
function lintSteps(steps, settings) {
  const issues = [];
  // Every email has to say it's from Human Studios: the signature is added to each one.
  const identity = { domain: config.sender.domain, signature: settings?.sender?.signature || '' };
  for (const s of steps) {
    // Judge the words as written, merge tags and all.
    const lint = lintEmail({
      subject: s.subject, text: stepText(s), html: '', format: s.builder ? 'html' : 'plain', isFollowUp: s.step_order > 1, templateMode: true, identity,
      booking: bookingFor(settings?.sender, { firstEmail: s.step_order <= 1 })?.url, attachments: s.files || [],
    });
    if (s.builder && renderBuilderEmail(s.builder, {}).images) {
      lint.issues.push({ level: 'warn', code: 'images', message: 'Images in a cold email push it towards Promotions/spam.' });
    }
    for (const i of lint.issues) issues.push({ ...i, step: s.step_order, message: s.step_order > 1 ? `Follow-up: ${i.message}` : i.message });
  }
  return issues;
}

async function pickLead(leadId) {
  const id = toId(leadId);
  if (id) {
    const lead = await one('SELECT * FROM leads WHERE id = $1', [id]);
    if (lead) return lead;
  }
  return SAMPLE_LEAD;
}

// Exactly what one lead would receive (subject, text, HTML), with the inbox checks.
r.post('/outreach/preview', async (req, res) => {
  const { steps, error } = await readEmailWithFiles(req.body || {});
  if (error) return res.status(400).json({ message: error });
  const stepOrder = Number(req.body?.step) === 2 && steps[1] ? 2 : 1;
  const lead = await pickLead(req.body?.lead_id);
  const [settings, mailbox] = await Promise.all([getSettings(), getMailbox()]);
  const sender = senderIdentity(settings, mailbox);
  const campaign = { format: 'plain', quote_previous: true }; // a builder step brings its own HTML; follow-ups stay plain
  const unsub = unsubscribeUrl(config.unsubscribeBaseUrl, lead.email || 'example@example.com', null);
  let previous = null;
  if (stepOrder === 2) {
    const first = renderStep({ step: steps[0], lead, campaign, settings, sender, unsubscribeUrl: unsub });
    previous = { text: first.text, sentAt: new Date(Date.now() - steps[1].delay_days * 86400000), subject: first.subject };
  }
  const step = steps[stepOrder - 1];
  const rendered = renderStep({ step, lead, campaign, settings, sender, previous, unsubscribeUrl: unsub });
  const lint = lintEmail({
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    format: rendered.html ? 'html' : 'plain',
    isFollowUp: stepOrder > 1,
    missingTags: rendered.missing,
    identity: { domain: config.sender.domain, signature: settings.sender.signature },
    booking: rendered.booking?.url,
    attachments: step.files || [],
  });
  res.json({
    from: `${sender.name} <${sender.email}>`, to: lead.email, lead: { id: lead.id, business_name: lead.company, sample: !lead.id },
    subject: rendered.subject, text: rendered.text, html: rendered.html, missing: rendered.missing, lint,
    attachments: step.files || [],
    template_issues: lintSteps(steps, settings),
  });
});

// "Send Test Email": the real thing (same rendering, same headers), to one address, marked [TEST].
r.post('/outreach/send-test', async (req, res) => {
  const b = req.body || {};
  const to = String(b.to_email || b.to || '').trim().toLowerCase();
  if (!EMAIL_RE.test(to)) return res.status(400).json({ message: 'Enter a valid email address to send the test to.' });
  const { steps, error } = await readEmailWithFiles(b);
  if (error) return res.status(400).json({ message: error });
  const mailbox = await getMailbox();
  if (!mailbox.kind || !mailbox.connected) return res.status(400).json({ message: 'Connect hello@humanstudios.co first: Outreach → Settings.' });
  const settings = await getSettings({ fresh: true });
  const lead = await pickLead(b.lead_id);
  const campaign = { format: 'plain', quote_previous: true };
  try {
    const sent = await composeAndSend({ step: steps[0], lead, campaign, settings, mailbox, to, kind: 'test', subjectPrefix: '[TEST] ' });
    await query(
      `INSERT INTO messages (lead_id, direction, kind, to_email, from_email, subject, snippet, gmail_message_id, gmail_thread_id, rfc_message_id, attachments)
       VALUES ($1, 'out', 'test', $2, $3, $4, $5, $6, $7, $8, $9)`,
      [null, to, mailbox.email, `[TEST] ${sent.rendered.subject}`, sent.rendered.text.slice(0, 300), sent.gmailId, sent.threadId, sent.rfcId,
        sent.attachments.length ? JSON.stringify(sent.attachments) : null],
    );
    res.json({ ok: true, to, as: lead.id ? lead.company : `${SAMPLE_LEAD.company} (sample)`, missing: sent.rendered.missing });
  } catch (err) {
    res.status(err.status && err.status < 500 ? err.status : 400).json({ message: err.message });
  }
});

function sydneyDateLabel(date, tz) {
  return new Intl.DateTimeFormat('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz }).format(date);
}

async function queueInfo(settings) {
  const stats = await sendStats(settings);
  const row = await one(
    // Waiting to go out: not paused by hand, and not at a cadence task (a call, a message) done by hand.
    `SELECT COUNT(*) FILTER (WHERE cl.status = 'pending')::int AS queued,
            COUNT(*) FILTER (WHERE cl.status = 'pending' AND c.origin = 'cadence')::int AS queued_cadence,
            COUNT(*) FILTER (WHERE cl.status = 'in_progress')::int AS follow_ups
     FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id WHERE c.status = 'active' AND ${SENDABLE}`,
  );
  const finish = estimateFinish(row.queued, settings.sending, stats);
  return {
    queued: row.queued,
    queued_cadence: row.queued_cadence, // first emails of cadences: "Cancel queued" leaves these (Cadences manages them)
    follow_ups: row.follow_ups,
    daily_cap: effectiveDailyCap(settings.sending, stats),
    sent_today: stats.sentToday,
    finish: finish ? { ...finish, label: sydneyDateLabel(new Date(`${finish.date}T12:00:00Z`), 'UTC') } : null,
  };
}

// "Send to N leads": checks every lead, then queues the ones that can be emailed.
r.post('/outreach/send', async (req, res) => {
  const b = req.body || {};
  const ids = parseIds(b.lead_ids).slice(0, MAX_SEND);
  if (!ids.length) return res.status(400).json({ message: 'Select at least one lead.' });
  const mailbox = await getMailbox();
  if (!mailbox.kind || !mailbox.connected) {
    return res.status(400).json({ message: 'Connect hello@humanstudios.co first: Outreach → Settings.', code: 'not_connected' });
  }
  let input = b;
  if (b.template_id && !b.subject && !b.body && !b.builder && !b.builder_json) {
    const t = await one('SELECT * FROM outreach_templates WHERE id = $1', [toId(b.template_id) || 0]);
    if (!t) return res.status(404).json({ message: 'That template no longer exists.' });
    input = {
      ...b, subject: t.subject, body: t.body, builder: t.builder_json, mode: t.builder_json ? 'builder' : 'plain',
      attachment_ids: b.attachment_ids ?? t.attachment_ids,
    };
  }
  const { steps, error } = await readEmailWithFiles(input);
  if (error) return res.status(400).json({ message: error });
  const [settings, suppressions] = await Promise.all([getSettings({ fresh: true }), loadSuppressions()]);
  const issues = lintSteps(steps, settings);
  const blocking = issues.filter((i) => i.level === 'error');
  if (blocking.length) return res.status(400).json({ message: blocking[0].message, issues });

  const sender = senderIdentity(settings, mailbox);
  const { rows: leads } = await query(`SELECT ${LEAD_COLS} FROM leads l WHERE l.id = ANY($1)`, [ids]);
  const byId = new Map(leads.map((l) => [l.id, l]));
  const skipped = {};
  const skip = (why) => { skipped[why] = (skipped[why] || 0) + 1; };
  const take = [];
  const seenEmails = new Set();
  const now = Date.now();
  for (const id of ids) {
    const l = byId.get(id);
    if (!l) { skip('Lead was deleted'); continue; }
    const blocked = blockReason(l, { suppressions, settings, now });
    if (blocked) { skip(blocked); continue; }
    const email = l.email.toLowerCase();
    if (seenEmails.has(email)) { skip('Same email as another selected lead'); continue; }
    const missing = [...new Set(steps.flatMap((s) => missingTagsFor(s, l, sender)))];
    if (missing.length) { skip(`No ${missing.map((t) => `{{${t}}}`).join(', ')} (add a fallback, e.g. {{${missing[0]}|there}})`); continue; }
    seenEmails.add(email);
    take.push(l);
  }
  const skippedList = Object.entries(skipped).map(([reason, count]) => ({ reason, count }));
  if (!take.length) {
    return res.status(400).json({ message: 'None of the selected leads can be emailed right now.', skipped: skippedList, queued: 0 });
  }

  const tz = settings.sending.timezone;
  const subjectName = steps[0].subject.replace(/\{\{\s*([a-z0-9_]+)\s*(\|[^{}]*)?\}\}/gi, '…').replace(/\s+/g, ' ').trim().slice(0, 60);
  const name = String(b.name || '').trim().slice(0, 120) || `${subjectName} · ${sydneyDateLabel(new Date(), tz)}`;
  let campaign;
  try {
    campaign = await tx(async (db) => {
      // The files are held until the emails are queued, so none can be deleted from the library half-way.
      await filesFor(steps[0].attachment_ids, db, { lock: true });
      const c = (await db.query(
        `INSERT INTO campaigns (name, format, status, origin, template_id, stop_on_reply, quote_previous, started_at)
         VALUES ($1, $2, 'active', 'outreach', $3, TRUE, TRUE, NOW()) RETURNING *`,
        // 'plain' even for a designed first email: that step carries its own HTML, and follow-ups are plain replies.
        [name, 'plain', toId(b.template_id)],
      )).rows[0];
      for (const s of steps) {
        // eslint-disable-next-line no-await-in-loop
        await db.query(
          `INSERT INTO campaign_steps (campaign_id, step_order, delay_days, subject, body_text, body_html, builder, attachment_ids)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [c.id, s.step_order, s.delay_days, s.subject, s.body_text, s.body_html, s.builder ? JSON.stringify(s.builder) : null, s.attachment_ids || []],
        );
      }
      await db.query(
        `INSERT INTO campaign_leads (campaign_id, lead_id, email)
         SELECT $1, x.id, x.email FROM UNNEST($2::int[], $3::text[]) AS x(id, email) ON CONFLICT DO NOTHING`,
        [c.id, take.map((l) => l.id), take.map((l) => l.email)],
      );
      return c;
    });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ message: err.message });
    throw err;
  }

  const status = await senderStatus();
  const queue = await queueInfo(settings);
  const warnings = issues.filter((i) => i.level === 'warn').map((i) => i.message);
  const sameWording = sameWordingWarning(`${steps[0].subject}\n${stepText(steps[0])}`, take);
  if (sameWording) warnings.push(sameWording);
  if (status.careful?.on && !status.paused) {
    // Careful mode (Reputation page): only first emails that carry the lead's personal line, and no files, go out.
    const usesLine = /\{\{\s*personal_line\b/i.test(`${steps[0].subject}\n${stepText(steps[0])}`);
    const hasFiles = steps[0].attachment_ids.length > 0;
    const can = usesLine && !hasFiles ? take.filter((l) => String(l.personal_line || '').trim()).length : 0;
    warnings.unshift(`Careful mode is on (see Reputation), so for now only emails with the lead’s own personal line${hasFiles ? ' and no files attached' : ''} go out: ${can} of these ${take.length} can go now, and the rest wait until it lifts.`);
  }
  if (status.authHold) warnings.unshift(`Sending is on hold: ${status.authHold.reason}`);
  if (status.dayOff) warnings.unshift(`No emails go out today: ${status.dayOff}.`);
  if (status.paused) warnings.unshift('Sending is paused, so nothing goes out until you resume it (History).');
  res.json({
    ok: true,
    campaign_id: campaign.id,
    queued: take.length,
    skipped: skippedList,
    skipped_total: ids.length - take.length,
    follow_up: steps[1] ? { delay_days: steps[1].delay_days } : null,
    warnings,
    queue,
    window_open: status.windowOpen,
    next_window_open: status.nextWindowOpen,
  });
});

// ---------------------------------------------------------------------------
// History: one row per lead per send, with where it's up to
// ---------------------------------------------------------------------------
function displayStatus(row) {
  switch (row.status) {
    case 'pending': return row.campaign_status === 'active' && !row.paused_at ? 'queued' : 'paused';
    case 'in_progress': return 'sent';
    case 'completed': return 'sent';
    case 'replied': return 'replied';
    case 'bounced': return 'bounced';
    case 'unsubscribed': return 'opted_out';
    case 'skipped': return 'skipped';
    case 'failed': return 'failed';
    case 'cancelled': return 'cancelled';
    default: return row.status;
  }
}

const HISTORY_FILTERS = {
  queued: "cl.status = 'pending'",
  sent: "cl.status IN ('in_progress', 'completed')",
  replied: "cl.status = 'replied'",
  bounced: "cl.status = 'bounced'",
  opted_out: "cl.status = 'unsubscribed'",
  problems: "cl.status IN ('failed', 'skipped')",
  cancelled: "cl.status = 'cancelled'",
};

r.get('/outreach/history', async (req, res) => {
  const page = pageNumber(req.query.page);
  const pageSize = 50;
  const where = [];
  const params = [];
  if (HISTORY_FILTERS[req.query.status]) where.push(HISTORY_FILTERS[req.query.status]);
  if (req.query.campaign) { params.push(toId(req.query.campaign) || 0); where.push(`cl.campaign_id = $${params.length}`); }
  if (req.query.search) {
    params.push(`%${String(req.query.search).trim()}%`);
    where.push(`(cl.email ILIKE $${params.length} OR l.company ILIKE $${params.length} OR cl.first_subject ILIKE $${params.length})`);
  }
  const sqlWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [{ rows }, total, counts, settings] = await Promise.all([
    query(
      `SELECT cl.id, cl.campaign_id, cl.lead_id, cl.email, cl.status, cl.next_step, cl.next_send_at, cl.last_sent_at, cl.added_at,
         cl.first_subject, cl.error, cl.paused_at, c.name AS campaign_name, c.status AS campaign_status, c.format, c.origin, ns.kind AS next_kind,
         l.company, l.first_name, l.suburb, l.city, l.vertical, l.category, l.domain, l.instagram, l.phone, l.address, l.personal_line,
         s1.subject AS step1_subject, s1.builder->>'subject' AS builder_subject, s1.builder IS NOT NULL AS designed,
         CARDINALITY(s1.attachment_ids) AS step1_files,
         (SELECT COUNT(*)::int FROM campaign_steps s WHERE s.campaign_id = c.id) AS steps,
         (SELECT COUNT(*)::int FROM messages m WHERE m.campaign_lead_id = cl.id AND m.direction = 'out' AND m.kind = 'campaign') AS sent_count,
         (SELECT COALESCE(SUM(jsonb_array_length(m.attachments)), 0)::int FROM messages m
            WHERE m.campaign_lead_id = cl.id AND m.direction = 'out' AND m.kind = 'campaign' AND jsonb_typeof(m.attachments) = 'array') AS files_sent,
         (SELECT json_build_object('kind', m.kind, 'snippet', m.snippet, 'at', m.created_at) FROM messages m
            WHERE m.campaign_lead_id = cl.id AND m.direction = 'in' ORDER BY m.created_at DESC LIMIT 1) AS last_in
       FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id LEFT JOIN leads l ON l.id = cl.lead_id
       LEFT JOIN campaign_steps s1 ON s1.campaign_id = c.id AND s1.step_order = 1
       LEFT JOIN campaign_steps ns ON ns.campaign_id = c.id AND ns.step_order = cl.next_step
       ${sqlWhere}
       ORDER BY COALESCE(cl.last_sent_at, cl.added_at) DESC, cl.id DESC
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params,
    ),
    one(`SELECT COUNT(*)::int AS n FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id LEFT JOIN leads l ON l.id = cl.lead_id ${sqlWhere}`, params),
    one(`SELECT
        COUNT(*) FILTER (WHERE cl.status = 'pending')::int AS queued,
        COUNT(*) FILTER (WHERE cl.status IN ('in_progress', 'completed'))::int AS sent,
        COUNT(*) FILTER (WHERE cl.status = 'replied')::int AS replied,
        COUNT(*) FILTER (WHERE cl.status = 'bounced')::int AS bounced,
        COUNT(*) FILTER (WHERE cl.status = 'unsubscribed')::int AS opted_out,
        COUNT(*) FILTER (WHERE cl.status IN ('failed', 'skipped'))::int AS problems,
        COUNT(*) FILTER (WHERE cl.status = 'cancelled')::int AS cancelled,
        COUNT(*)::int AS all
      FROM campaign_leads cl`),
    getSettings(),
  ]);
  const tz = settings.sending.timezone;
  // Not sent yet: show the subject as this lead will get it, not the template with its {{tags}}.
  const subjectFor = (x) => {
    if (x.first_subject) return x.first_subject;
    const template = x.step1_subject || x.builder_subject || '';
    if (!x.company) return template;
    const data = mergeData({ ...x, email: x.email }, { senderName: settings.sender.from_name, senderFirstName: settings.sender.first_name });
    return asciiPunctuation(renderMergeTags(template, data)).replace(/\s+/g, ' ').trim();
  };
  const sends = rows.map((x) => {
    const status = displayStatus(x);
    let detail = x.error || null;
    if (status === 'replied' && x.last_in?.snippet) detail = x.last_in.snippet;
    const cadence = x.origin === 'cadence';
    if (status === 'sent' && x.status === 'in_progress') {
      const when = sydneyDateLabel(new Date(x.next_send_at), tz);
      // A cadence's next step can be a call or a message done by hand (Outreach → Cadences).
      detail = x.next_kind && x.next_kind !== 'email'
        ? `${KIND_LABEL[x.next_kind] || 'Task'} due ${when}`
        : `${cadence ? 'Next email' : 'Follow-up'} ${when}, unless they reply`;
      if (x.paused_at) detail = 'Paused';
      else if (x.campaign_status !== 'active') detail = `${cadence ? 'Cadence' : 'Send'} paused`;
    }
    if (status === 'queued') detail = new Date(x.next_send_at) > new Date() ? `Not before ${sydneyDateLabel(new Date(x.next_send_at), tz)}` : 'Next in line';
    if (status === 'paused') {
      if (x.paused_at && x.campaign_status === 'active') detail = 'Paused';
      else if (x.campaign_status === 'draft') detail = cadence ? 'Cadence not started yet' : 'Never started';
      else detail = cadence ? 'Cadence paused' : 'Paused';
    }
    return {
      id: x.id,
      campaign_id: x.campaign_id,
      campaign_name: x.campaign_name,
      cadence: x.origin === 'cadence',
      lead_id: x.lead_id,
      business_name: x.company,
      to_email: x.email,
      subject: subjectFor(x),
      designed: x.designed,
      // Files that went with its emails, or (nothing sent yet) that go with the first.
      files: x.sent_count ? x.files_sent : x.step1_files || 0,
      status,
      detail,
      sent_at: x.last_sent_at,
      queued_at: x.added_at,
      next_send_at: ['pending', 'in_progress'].includes(x.status) ? x.next_send_at : null,
      sent_count: x.sent_count,
      steps: x.steps,
      can_cancel: ['pending', 'in_progress'].includes(x.status),
    };
  });
  res.json({ sends, total: total.n, page, pages: Math.max(1, Math.ceil(total.n / pageSize)), counts, queue: await queueInfo(settings) });
});

// Take one lead out of the queue (or stop its follow-up).
r.post('/outreach/history/:id/cancel', async (req, res) => {
  const row = await one(
    `UPDATE campaign_leads SET status = 'cancelled', error = NULL WHERE id = $1 AND status IN ('pending', 'in_progress') RETURNING id, next_step`,
    [req.params.id],
  );
  if (!row) return res.status(400).json({ message: 'That email has already gone out or was stopped.' });
  await query(`INSERT INTO cadence_events (campaign_lead_id, step_order, kind) VALUES ($1, $2, 'removed')`, [row.id, row.next_step]);
  res.json({ ok: true });
});

// Cancel everything still waiting to go out (sent emails and their replies are kept). Cadences
// aren't touched: they're paused, ended or have people removed in Outreach → Cadences.
r.post('/outreach/queue/clear', async (req, res) => {
  const includeFollowUps = req.body?.follow_ups === true;
  const { rowCount } = await query(
    `UPDATE campaign_leads SET status = 'cancelled', error = NULL WHERE status = ANY($1)
       AND campaign_id IN (SELECT id FROM campaigns WHERE origin <> 'cadence')`,
    [includeFollowUps ? ['pending', 'in_progress'] : ['pending']],
  );
  res.json({ ok: true, cancelled: rowCount });
});

r.get('/outreach/queue', async (_req, res) => {
  const [status, settings] = await Promise.all([senderStatus(), getSettings({ fresh: true })]);
  res.json({ ...(await queueInfo(settings)), status });
});

export default r;
