import { Router } from 'express';
import {
  httpError, idParam, intInRange, pageNumber, toId,
} from '../utils/input.js';
import { parseIds } from '../email/recipients.js';
import multer from 'multer';
import {
  query, one, tx, pool,
} from '../db.js';
import { parseCsv, stringifyCsv } from '../utils/csv.js';
import { cleanEmail } from '../scraper/crawl/extract.js';
import { classifyEmail } from '../scraper/score.js';
import { hostOf, rootDomain, normalizeWebsite } from '../scraper/filters.js';
import { VERTICALS, LEAD_TYPES } from '../scraper/taxonomy.js';
import { verifyEmail } from '../email/verify.js';
import { isSuppressed } from '../email/suppress.js';
import { getSettings } from '../settings.js';
import { getMailbox } from '../email/mailbox.js';
import {
  composeAndSend, renderAndCheck, sendNowBlocker, withSenderLock, spaceNextSend,
} from '../email/sender.js';
import {
  domainAuth, blocklistGuard, bounceGuard, complaintGuard,
} from '../email/guards.js';
import { googleSpamGuard, complaintReplyGuard } from '../email/reputation.js';
import { cleanCompanyName, cleanTag, cleanTags } from '../utils/text.js';
import { importLeads } from '../lead-import.js';
import { listContacts } from '../enrich/contacts.js';
import { draftFirstLine } from '../email/first-line.js';
import { queueEnrichment, enrichmentFor, enrichmentCounts } from '../enrich/runner.js';
import { hunterEnabled, hunterConfigured } from '../enrich/hunter.js';
import { watchFor } from '../watch/runner.js';
import { readAttachmentIds, filesFor } from '../email/attachments.js';

const r = Router();
r.param('id', idParam);
const MAX_IMPORT_MB = 5;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMPORT_MB * 1024 * 1024, files: 1 } });

// The import's one CSV file, with a clear answer when the upload is too big or isn't a single file called "file".
function csvUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ message: `The file is over ${MAX_IMPORT_MB} MB. Split it into smaller files and import each one.` });
    }
    if (err instanceof multer.MulterError) return res.status(400).json({ message: 'Upload one CSV file at a time.' });
    return next(err);
  });
}

const SORTS = {
  score: 'quality_score DESC NULLS LAST, created_at DESC',
  newest: 'created_at DESC',
  company: 'LOWER(company) ASC',
  suburb: 'suburb ASC NULLS LAST, quality_score DESC',
};

// The kind of address a lead's main email is (`email_role`, from classifyEmail), or 'none' for a lead without
// one. A hand-added address the finder would have skipped (jobs@, accounts@) counts as 'other'.
export const EMAIL_TYPES = ['personal', 'marketing', 'general', 'sales', 'support', 'other', 'third_party', 'none'];
const EMAIL_TYPE_SQL = `CASE WHEN email IS NULL THEN 'none'
  WHEN email_role IN ('personal', 'marketing', 'general', 'sales', 'support', 'third_party') THEN email_role ELSE 'other' END`;

// The People filter: what's known about the people at each lead's business (the contacts table, src/enrich/).
export const PERSON_FILTERS = {
  named: 'EXISTS (SELECT 1 FROM contacts c WHERE c.lead_id = leads.id)',
  verified: `EXISTS (SELECT 1 FROM contacts c WHERE c.lead_id = leads.id AND c.email IS NOT NULL AND c.verification IN ('valid', 'verified'))`,
  linkedin: 'EXISTS (SELECT 1 FROM contacts c WHERE c.lead_id = leads.id AND c.linkedin_url IS NOT NULL)',
  none: 'NOT EXISTS (SELECT 1 FROM contacts c WHERE c.lead_id = leads.id)',
  finding: `EXISTS (SELECT 1 FROM enrichment e WHERE e.lead_id = leads.id AND e.state IN ('queued', 'working'))`,
};

// The person shown for a lead in the export: the one its emails go to, else a checked address, else the most senior.
const EXPORT_PERSON = `(SELECT jsonb_build_object('name', c.full_name, 'title', c.title, 'linkedin', c.linkedin_url, 'email', c.email,
    'check', c.verification, 'seen_on', c.published_url, 'source', c.source)
  FROM contacts c WHERE c.lead_id = leads.id
  ORDER BY (c.email IS NOT NULL AND LOWER(c.email) = LOWER(leads.email)) DESC, (c.verification IN ('valid', 'verified')) DESC NULLS LAST,
    c.weight DESC, c.id LIMIT 1) AS person_`;
const PERSON_COLUMNS = [
  ['person_name', 'name'], ['person_title', 'title'], ['person_linkedin', 'linkedin'], ['person_email', 'email'],
  ['person_email_check', 'check'], ['person_email_seen_on', 'seen_on'], ['person_source', 'source'],
];

function buildFilter(q) {
  const where = [];
  const params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replaceAll('$?', `$${params.length}`)); };
  if (q.search) add(`(company ILIKE $? OR domain ILIKE $? OR email ILIKE $? OR suburb ILIKE $? OR category ILIKE $?)`, `%${String(q.search).trim()}%`);
  if (q.vertical) add('vertical = ANY($?)', String(q.vertical).split(','));
  if (q.lead_type) add('lead_type = ANY($?)', String(q.lead_type).split(','));
  if (q.tier) add('tier = ANY($?)', String(q.tier).split(','));
  if (q.status) add('status = ANY($?)', String(q.status).split(','));
  if (q.sydney) add('sydney_confidence = ANY($?)', String(q.sydney).split(','));
  if (q.job) {
    const job = toId(q.job);
    if (!job) throw httpError(400, 'That search number isn’t valid.');
    add('scrape_job_id = $?', job);
  }
  if (q.min_score) {
    const min = Number(q.min_score);
    if (!Number.isFinite(min) || min < 0 || min > 100) throw httpError(400, 'The minimum score must be a number from 0 to 100.');
    add('quality_score >= $?', Math.ceil(min));
  }
  if (q.has_email === 'true') where.push('email IS NOT NULL');
  if (q.has_email === 'false') where.push('email IS NULL');
  if (q.email_type) {
    const types = String(q.email_type).split(',').filter((t) => EMAIL_TYPES.includes(t));
    if (types.length) add(`${EMAIL_TYPE_SQL} = ANY($?)`, types);
  }
  if (q.not_in_campaign === 'true') where.push('NOT EXISTS (SELECT 1 FROM campaign_leads cl WHERE cl.lead_id = leads.id)');
  if (q.tag) add('$? = ANY(tags)', cleanTag(q.tag));
  if (q.why_now === 'true') where.push(`jsonb_array_length(why_now) > 0`);
  // Changed on their own site, or in the trade press, in the last 90 days (src/watch/).
  if (q.why_now === 'changed') {
    where.push(`EXISTS (SELECT 1 FROM lead_changes lc WHERE lc.lead_id = leads.id AND lc.seen_at > NOW() - INTERVAL '90 days')`);
  }
  if (q.person && PERSON_FILTERS[q.person]) where.push(PERSON_FILTERS[q.person]);
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

r.get('/leads', async (req, res) => {
  const { sql, params } = buildFilter(req.query);
  const pageSize = intInRange(req.query.page_size, { min: 10, max: 500, fallback: 50 });
  const page = pageNumber(req.query.page);
  const order = SORTS[req.query.sort] || SORTS.score;
  // How many leads of each kind of email the other filters leave, for the Email filter's choices.
  const others = buildFilter({ ...req.query, email_type: '' });
  const [{ rows }, total, types] = await Promise.all([
    query(
      `SELECT id, company, domain, website_url, email, email_role, email_status, contact_name, first_name, vertical, lead_type,
         category, suburb, phone, instagram, quality_score, tier, sydney_confidence, status, price_median, source, created_at,
         last_contacted_at, replied_at, booked_at, no_solicit, contact_form_url, tags, why_now,
         (SELECT COUNT(*)::int FROM contacts c WHERE c.lead_id = leads.id) AS people_count,
         (SELECT e.state FROM enrichment e WHERE e.lead_id = leads.id) AS finding
       FROM leads ${sql} ORDER BY ${order} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params,
    ),
    one(`SELECT COUNT(*)::int AS n FROM leads ${sql}`, params),
    query(`SELECT ${EMAIL_TYPE_SQL} AS type, COUNT(*)::int AS n FROM leads ${others.sql} GROUP BY 1`, others.params),
  ]);
  const emailTypes = Object.fromEntries(EMAIL_TYPES.map((t) => [t, types.rows.find((x) => x.type === t)?.n || 0]));
  res.json({ rows, total: total.n, page, pageSize, email_types: emailTypes, finding: await enrichmentCounts() });
});

// Sent in pieces of EXPORT_CHUNK leads read through a cursor, so a big export never sits in memory whole.
const EXPORT_CHUNK = 1000;
const drainedOrClosed = (res) => new Promise((resolve) => {
  const done = () => { res.off('drain', done); res.off('close', done); resolve(); };
  res.on('drain', done);
  res.on('close', done);
});

r.get('/leads/export.csv', async (req, res) => {
  const { sql, params } = buildFilter(req.query);
  const timeZone = (await getSettings()).sending.timezone; // dates in the file are in the studio's time
  const client = await pool.connect();
  let open = false;
  try {
    await client.query('BEGIN READ ONLY');
    open = true;
    await client.query(
      `DECLARE lead_export NO SCROLL CURSOR FOR
       SELECT company, email, email_role, contact_name, first_name, website_url, domain, vertical, lead_type, category, suburb, postcode,
         phone, instagram, linkedin, quality_score, tier, sydney_confidence, sydney_evidence, price_median, status, source, email_source_url,
         contact_form_url, notes, array_to_string(tags, '; ') AS tags,
         (SELECT string_agg(s->>'label', '; ') FROM jsonb_array_elements(why_now) s) AS why_now, created_at, ${EXPORT_PERSON}
       FROM leads ${sql} ORDER BY quality_score DESC NULLS LAST, id`,
      params,
    );
    let columns = null;
    while (!res.destroyed) {
      // eslint-disable-next-line no-await-in-loop
      const { rows, fields } = await client.query(`FETCH ${EXPORT_CHUNK} FROM lead_export`);
      if (!columns) {
        columns = [...fields.map((f) => f.name).filter((c) => c !== 'person_'), ...PERSON_COLUMNS.map(([c]) => c)];
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="sydney-leads-${new Date().toISOString().slice(0, 10)}.csv"`);
        res.write(stringifyCsv([], columns));
      }
      if (!rows.length) break;
      const out = rows.map(({ person_: p, ...rest }) => ({ ...rest, ...Object.fromEntries(PERSON_COLUMNS.map(([c, k]) => [c, p?.[k] ?? null])) }));
      // eslint-disable-next-line no-await-in-loop
      if (!res.write(stringifyCsv(out, columns, { header: false, timeZone }))) await drainedOrClosed(res);
    }
    await client.query('CLOSE lead_export');
    await client.query('COMMIT');
    open = false;
    res.end();
  } catch (err) {
    if (open) await client.query('ROLLBACK').catch(() => {});
    if (!res.headersSent) throw err;
    console.error('[export] stopped part-way:', err.message);
    res.destroy(err); // cut short: the download fails instead of looking complete
  } finally {
    client.release();
  }
});

// Every tag in use, most used first (for the tag filter and the bulk "Tag" menu).
r.get('/leads/tags', async (_req, res) => {
  const { rows } = await query(`SELECT t AS tag, COUNT(*)::int AS n FROM leads, unnest(tags) AS t GROUP BY t ORDER BY n DESC, t LIMIT 200`);
  res.json({ tags: rows });
});

// Adds and/or removes tags on many leads at once. A lead keeps at most 20 tags.
r.post('/leads/bulk-tag', async (req, res) => {
  const ids = parseIds(req.body?.ids).slice(0, 5000);
  const add = cleanTags(req.body?.add || []);
  const remove = cleanTags(req.body?.remove || []);
  if (!ids.length) return res.status(400).json({ message: 'No leads selected.' });
  if (!add.length && !remove.length) return res.status(400).json({ message: 'Name a tag to add or remove.' });
  const { rowCount } = await query(
    `UPDATE leads SET tags = ARRAY(
       SELECT t FROM (SELECT DISTINCT unnest(tags || $2::text[]) AS t) x WHERE NOT (t = ANY($3::text[])) ORDER BY t LIMIT 20
     ), updated_at = NOW()
     WHERE id = ANY($1)`,
    [ids, add, remove],
  );
  res.json({ updated: rowCount, add, remove });
});

// "Find people" on the selected leads: each goes in the queue the enrichment loop works through (src/enrich/runner.js).
r.post('/leads/enrich', async (req, res) => {
  const ids = parseIds(req.body?.ids).slice(0, 5000);
  if (!ids.length) return res.status(400).json({ message: 'No leads selected.' });
  const queued = await queueEnrichment(ids, { requestedBy: 'bulk' });
  res.json({ queued, finding: await enrichmentCounts() });
});

// "Find people" on one lead: it goes to the front of the queue.
r.post('/leads/:id/enrich', async (req, res) => {
  const queued = await queueEnrichment([req.params.id], { priority: 1, requestedBy: 'lead' });
  if (!queued) return res.status(404).json({ message: 'Not found' });
  res.json({ enrichment: await enrichmentFor(req.params.id) });
});

r.get('/leads/:id', async (req, res) => {
  const lead = await one('SELECT * FROM leads WHERE id = $1', [req.params.id]);
  if (!lead) return res.status(404).json({ message: 'Not found' });
  const [{ rows: messages }, { rows: campaigns }, people, enrichment, settings, watch] = await Promise.all([
    query(`SELECT id, direction, kind, subject, snippet, to_email, from_email, step_order, campaign_id, attachments, created_at
           FROM messages WHERE lead_id = $1 ORDER BY created_at DESC LIMIT 100`, [lead.id]),
    query(`SELECT cl.id, cl.status, cl.next_step, cl.next_send_at, cl.error, cl.paused_at, c.id AS campaign_id, c.name, c.status AS campaign_status, c.origin
           FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id WHERE cl.lead_id = $1 ORDER BY cl.added_at DESC`, [lead.id]),
    listContacts(lead.id),
    enrichmentFor(lead.id),
    getSettings(),
    watchFor(lead.id),
  ]);
  res.json({
    lead,
    messages,
    campaigns,
    people,
    enrichment: enrichment ? { ...enrichment, steps: undefined } : null,
    // The monthly check of their own website: when it was read, when it's next read, and what changed (src/watch/).
    watch: { ...watch, enabled: Boolean(settings.watch?.enabled) },
    finder: { hunter: hunterEnabled(settings), hunter_key: hunterConfigured() },
    suppressed: lead.email ? await isSuppressed(lead.email) : false,
    // A suggested personal line from what's new at the brand and the closest published project. Only shown:
    // it becomes the personal line when the owner chooses it.
    draft: draftFirstLine(lead, settings.first_lines),
  });
});

const EDITABLE = ['company', 'email', 'contact_name', 'first_name', 'personal_line', 'notes', 'status', 'tags', 'vertical', 'lead_type', 'phone', 'suburb', 'category'];

r.patch('/leads/:id', async (req, res) => {
  const b = req.body || {};
  const fields = {};
  for (const k of EDITABLE) if (k in b) fields[k] = b[k];
  if ('email' in fields) {
    if (fields.email) {
      const v = await verifyEmail(fields.email);
      if (!v.email) return res.status(400).json({ message: 'That email address isn’t valid.' });
      if (v.status === 'no_mx') return res.status(400).json({ message: `That domain can’t receive email (${v.detail}).` });
      const lead = await one('SELECT domain, emails FROM leads WHERE id = $1', [req.params.id]);
      const c = classifyEmail(v.email, lead?.domain);
      // One of the lead's own saved addresses keeps the kind it was saved as (an imported person at the company's
      // other domain stays a person, not "another company").
      const saved = (lead?.emails || []).find((e) => e.email === v.email && e.role && e.role !== 'blocked');
      fields.email = v.email;
      fields.email_role = saved ? saved.role : c.role;
      fields.email_status = v.status === 'ok' ? 'mx_ok' : 'unchecked';
      fields.email_source_url = null;
      if (!('first_name' in fields) && c.firstName) fields.first_name = c.firstName;
    } else {
      fields.email = null;
    }
  }
  if ('vertical' in fields && !VERTICALS[fields.vertical]) delete fields.vertical;
  if ('lead_type' in fields && !LEAD_TYPES[fields.lead_type]) delete fields.lead_type;
  if ('status' in fields && !['new', 'contacted', 'replied', 'booked', 'bounced', 'unsubscribed'].includes(fields.status)) delete fields.status;
  if ('tags' in fields) fields.tags = cleanTags(fields.tags || []).slice(0, 20);
  for (const k of ['personal_line', 'notes']) if (k in fields) fields[k] = fields[k] ? String(fields[k]).slice(0, 2000) : null;
  // Where the personal line came from, to compare replies (Admin): the suggestion the owner chose, or typed by hand.
  if ('personal_line' in fields) {
    fields.personal_line_source = String(fields.personal_line || '').trim() ? (b.personal_line_source === 'drafted' ? 'drafted' : 'written') : null;
  }
  const keys = Object.keys(fields);
  if (!keys.length) return res.status(400).json({ message: 'Nothing to update.' });
  const lead = await one(
    `UPDATE leads SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING *`,
    [req.params.id, ...keys.map((k) => fields[k])],
  );
  if (!lead) return res.status(404).json({ message: 'Not found' });
  res.json({ lead });
});

r.delete('/leads/:id', async (req, res) => {
  await query('DELETE FROM leads WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
});

r.post('/leads/bulk-delete', async (req, res) => {
  const ids = parseIds(req.body?.ids);
  if (!ids.length) return res.status(400).json({ message: 'No leads selected.' });
  const { rowCount } = await query('DELETE FROM leads WHERE id = ANY($1)', [ids]);
  res.json({ deleted: rowCount });
});

async function upsertManualLead(input, source) {
  const email = input.email ? cleanEmail(input.email) : null;
  const website = normalizeWebsite(input.website || input.website_url || (email && !/gmail|outlook|hotmail|icloud|yahoo/.test(email) ? email.split('@')[1] : ''));
  const domain = website ? rootDomain(hostOf(website)) : null;
  const company = cleanCompanyName(input.company || input.name || input.business || (domain ? domain.split('.')[0] : '') || email || '');
  if (!company) return { skipped: 'missing company name' };
  if (!email && !domain) return { skipped: 'needs an email or website' };
  const c = email ? classifyEmail(email, domain) : null;
  const vertical = VERTICALS[input.vertical] ? input.vertical : null;
  const { rows } = await query(
    `INSERT INTO leads (company, domain, website_url, email, email_role, first_name, contact_name, phone, suburb, vertical, category,
       instagram, notes, source, sydney_confidence, state, city)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'manual', 'NSW', 'Sydney')
     ON CONFLICT (domain) WHERE domain IS NOT NULL DO NOTHING RETURNING id`,
    [company, domain, website, email, c?.role || null, input.first_name || c?.firstName || null, input.contact_name || c?.contactName || null,
      input.phone || null, input.suburb || null, vertical, input.category || null, input.instagram || null, input.notes || null, source],
  );
  return rows[0] ? { id: rows[0].id } : { skipped: 'already in your leads' };
}

r.post('/leads', async (req, res) => {
  const result = await upsertManualLead(req.body || {}, 'manual');
  if (!result.id) return res.status(400).json({ message: `Not added: ${result.skipped}.` });
  res.status(201).json({ lead: await one('SELECT * FROM leads WHERE id = $1', [result.id]) });
});

// A CSV of leads: the app's own columns, or an export from Apollo or a similar tool. A row for a business that's
// already a lead adds its new people and details to that lead (lead-import.js) instead of being skipped.
r.post('/leads/import', csvUpload, async (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'Upload a CSV file.' });
  let rows;
  try {
    rows = parseCsv(req.file.buffer.toString('utf8'));
  } catch (err) {
    return res.status(400).json({ message: `Couldn’t read that CSV: ${err.message}` });
  }
  if (!rows.length) return res.status(400).json({ message: 'That CSV has no rows under its header.' });
  res.json(await importLeads(rows));
});

// One-off email to a single lead. It follows the paced sender's rules (email/sender.js): when one of them
// says not now (outside sending hours, a day off, today's or this hour's limit, the limit per company,
// Gmail's own limit, or another email going out this moment), it waits in the queue and goes first at
// the next chance. The same compliance checks and pauses apply either way.
r.post('/leads/:id/send', async (req, res) => {
  const lead = await one('SELECT * FROM leads WHERE id = $1', [req.params.id]);
  if (!lead?.email) return res.status(400).json({ message: 'This lead has no email address.' });
  if (await isSuppressed(lead.email)) return res.status(400).json({ message: 'This address has unsubscribed or bounced, so it can’t be emailed.' });
  const settings = await getSettings({ fresh: true });
  if (lead.no_solicit) {
    return res.status(400).json({ message: 'Their website asks not to receive unsolicited email (Spam Act).' });
  }
  // The same reputation checks as the paced sender: a paused or held mailbox sends nothing.
  if (settings.sending.paused) {
    return res.status(400).json({ message: settings.sending.auto_paused_reason || 'Sending is paused. Resume it in Settings → Sending first.' });
  }
  const auth = await domainAuth({ settings });
  if (auth.hold) return res.status(400).json({ message: auth.hold.reason });
  if (await bounceGuard(settings) || await complaintGuard(settings)
    || await blocklistGuard() || await googleSpamGuard() || await complaintReplyGuard()) {
    return res.status(400).json({ message: (await getSettings({ fresh: true })).sending.auto_paused_reason });
  }
  const mailbox = await getMailbox();
  if (!mailbox.kind || !mailbox.connected) return res.status(400).json({ message: 'Connect hello@humanstudios.co first (Outreach → Settings).' });
  const subject = String(req.body?.subject || '').trim();
  const body = String(req.body?.body_text || '').trim();
  if (!subject || !body) return res.status(400).json({ message: 'Add a subject and a message.' });
  const picked = readAttachmentIds(req.body?.attachment_ids);
  if (picked.error) return res.status(400).json({ message: picked.error });
  const files = await filesFor(picked.ids);
  const step = { step_order: 1, subject, body_text: body, attachment_ids: picked.ids };
  const campaign = { format: 'plain' };
  // Check the words now, so an email that has to wait can't fail later for something fixable here.
  const { errors } = renderAndCheck({ step, lead, campaign, settings, mailbox, to: lead.email, attachments: files });
  if (errors.length) return res.status(400).json({ message: errors.map((e) => e.message).join(' ') });

  const tz = settings.sending.timezone;
  const queued = async (reason, notBefore) => {
    await queueOneOff(lead, step);
    const when = notBefore ? ` (${whenLabel(notBefore, tz)})` : '';
    return res.json({
      ok: true,
      queued: true,
      message: `${reason}, so this email is queued to go first at the next chance${when}. It’s in Outreach → History.`,
    });
  };

  let attempt = null;
  try {
    const out = await withSenderLock(async () => {
      const wait = await sendNowBlocker(settings, lead.email);
      if (wait) return { wait };
      const sent = await composeAndSend({
        step, lead, campaign, settings, mailbox, to: lead.email, kind: 'direct',
        // Noted before Gmail has it: if Gmail's answer gets lost, the queue looks in Sent before sending again.
        beforeDeliver: ({ messageId, subject: sentSubject, text, attachments }) => {
          attempt = {
            started_at: new Date().toISOString(), message_id: messageId, subject: sentSubject, text: text.slice(0, 20000), variant_id: null, attachments,
          };
        },
      });
      await query(
        `INSERT INTO messages (lead_id, direction, kind, to_email, from_email, subject, snippet, gmail_message_id, gmail_thread_id, rfc_message_id, attachments)
         VALUES ($1, 'out', 'direct', $2, $3, $4, $5, $6, $7, $8, $9)`,
        [lead.id, lead.email, mailbox.email, sent.rendered.subject, sent.rendered.text.slice(0, 300), sent.gmailId, sent.threadId, sent.rfcId,
          sent.attachments.length ? JSON.stringify(sent.attachments) : null],
      );
      await query(`UPDATE leads SET status = CASE WHEN status = 'new' THEN 'contacted' ELSE status END, last_contacted_at = NOW() WHERE id = $1`, [lead.id]);
      await spaceNextSend(settings);
      return { sent };
    });
    if (!out.locked) return queued('Another email is going out right now', null);
    if (out.value.wait) return queued(out.value.wait.reason, out.value.wait.notBefore);
    res.json({ ok: true });
  } catch (err) {
    // Gmail may have taken it without the answer arriving: queue it with what was sent. In 30 minutes
    // (time for Gmail to file it) the paced sender looks in Sent, and sends it only if it isn't there.
    if (err.outcomeUnknown && attempt) {
      await queueOneOff(lead, step, { sendAttempt: attempt, notBefore: new Date(Date.now() + 30 * 60000) });
      return res.json({
        ok: true,
        queued: true,
        message: 'Gmail didn’t answer, so it isn’t known yet whether this went. In 30 minutes the app looks for it in Sent, and sends it only if it isn’t there. It’s in Outreach → History.',
      });
    }
    res.status(400).json({ message: err.message });
  }
});

/** "Thu 17 Dec, 8:30am" in the sending time zone. */
function whenLabel(date, tz) {
  const d = new Date(date);
  const day = new Intl.DateTimeFormat('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz }).format(d).replace(',', '');
  const time = new Intl.DateTimeFormat('en-AU', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tz }).format(d).replace(/\s/g, '').toLowerCase();
  return `${day}, ${time}`;
}

/**
 * A one-off email that has to wait: a campaign of its own (origin 'direct') with one step, which the
 * paced sender sends before anything else at the next chance. sendAttempt, when Gmail may already have
 * it, makes the sender look in Sent first.
 */
function queueOneOff(lead, step, { sendAttempt = null, notBefore = null } = {}) {
  return tx(async (db) => {
    await filesFor(step.attachment_ids, db, { lock: true }); // held, so none can be deleted while it's queued
    const c = (await db.query(
      `INSERT INTO campaigns (name, format, status, origin, stop_on_reply, quote_previous, started_at)
       VALUES ($1, 'plain', 'active', 'direct', TRUE, FALSE, NOW()) RETURNING id`,
      [`Email to ${lead.company || lead.email}`.slice(0, 120)],
    )).rows[0];
    await db.query(
      'INSERT INTO campaign_steps (campaign_id, step_order, delay_days, subject, body_text, attachment_ids) VALUES ($1, 1, 0, $2, $3, $4)',
      [c.id, step.subject, step.body_text, step.attachment_ids || []],
    );
    return (await db.query(
      `INSERT INTO campaign_leads (campaign_id, lead_id, email, send_attempt, next_send_at)
       VALUES ($1, $2, $3, $4, COALESCE($5, NOW())) RETURNING *`,
      [c.id, lead.id, lead.email, sendAttempt ? JSON.stringify(sendAttempt) : null, notBefore],
    )).rows[0];
  });
}

export default r;
