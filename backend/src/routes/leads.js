import { Router } from 'express';
import multer from 'multer';
import { query, one } from '../db.js';
import { parseCsv, stringifyCsv } from '../utils/csv.js';
import { cleanEmail } from '../scraper/crawl/extract.js';
import { classifyEmail } from '../scraper/score.js';
import { hostOf, rootDomain, normalizeWebsite } from '../scraper/filters.js';
import { VERTICALS, LEAD_TYPES } from '../scraper/taxonomy.js';
import { verifyEmail } from '../email/verify.js';
import { isSuppressed } from '../email/suppress.js';
import { getSettings } from '../settings.js';
import { getMailbox } from '../email/mailbox.js';
import { composeAndSend } from '../email/sender.js';
import { domainAuth, blocklistGuard } from '../email/guards.js';
import { googleSpamGuard, complaintReplyGuard } from '../email/reputation.js';
import { cleanCompanyName, cleanTag, cleanTags } from '../utils/text.js';

const r = Router();
r.param('id', (req, res, next, id) => (/^\d+$/.test(id) ? next() : res.status(404).json({ message: 'Not found' })));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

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
  if (q.job) add('scrape_job_id = $?', Number(q.job));
  if (q.min_score) add('quality_score >= $?', Number(q.min_score));
  if (q.has_email === 'true') where.push('email IS NOT NULL');
  if (q.has_email === 'false') where.push('email IS NULL');
  if (q.email_type) {
    const types = String(q.email_type).split(',').filter((t) => EMAIL_TYPES.includes(t));
    if (types.length) add(`${EMAIL_TYPE_SQL} = ANY($?)`, types);
  }
  if (q.not_in_campaign === 'true') where.push('NOT EXISTS (SELECT 1 FROM campaign_leads cl WHERE cl.lead_id = leads.id)');
  if (q.tag) add('$? = ANY(tags)', cleanTag(q.tag));
  if (q.why_now === 'true') where.push(`jsonb_array_length(why_now) > 0`);
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

r.get('/leads', async (req, res) => {
  const { sql, params } = buildFilter(req.query);
  const pageSize = Math.min(500, Math.max(10, Number(req.query.page_size) || 50));
  const page = Math.max(1, Number(req.query.page) || 1);
  const order = SORTS[req.query.sort] || SORTS.score;
  // How many leads of each kind of email the other filters leave, for the Email filter's choices.
  const others = buildFilter({ ...req.query, email_type: '' });
  const [{ rows }, total, types] = await Promise.all([
    query(
      `SELECT id, company, domain, website_url, email, email_role, email_status, contact_name, first_name, vertical, lead_type,
         category, suburb, phone, instagram, quality_score, tier, sydney_confidence, status, price_median, source, created_at,
         last_contacted_at, replied_at, booked_at, no_solicit, contact_form_url, tags, why_now
       FROM leads ${sql} ORDER BY ${order} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params,
    ),
    one(`SELECT COUNT(*)::int AS n FROM leads ${sql}`, params),
    query(`SELECT ${EMAIL_TYPE_SQL} AS type, COUNT(*)::int AS n FROM leads ${others.sql} GROUP BY 1`, others.params),
  ]);
  const emailTypes = Object.fromEntries(EMAIL_TYPES.map((t) => [t, types.rows.find((x) => x.type === t)?.n || 0]));
  res.json({ rows, total: total.n, page, pageSize, email_types: emailTypes });
});

r.get('/leads/export.csv', async (req, res) => {
  const { sql, params } = buildFilter(req.query);
  const { rows } = await query(
    `SELECT company, email, email_role, contact_name, first_name, website_url, domain, vertical, lead_type, category, suburb, postcode,
       phone, instagram, linkedin, quality_score, tier, sydney_confidence, sydney_evidence, price_median, status, source, email_source_url,
       contact_form_url, notes, array_to_string(tags, '; ') AS tags,
       (SELECT string_agg(s->>'label', '; ') FROM jsonb_array_elements(why_now) s) AS why_now, created_at
     FROM leads ${sql} ORDER BY quality_score DESC NULLS LAST`,
    params,
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="sydney-leads-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(stringifyCsv(rows));
});

// Every tag in use, most used first (for the tag filter and the bulk "Tag" menu).
r.get('/leads/tags', async (_req, res) => {
  const { rows } = await query(`SELECT t AS tag, COUNT(*)::int AS n FROM leads, unnest(tags) AS t GROUP BY t ORDER BY n DESC, t LIMIT 200`);
  res.json({ tags: rows });
});

// Adds and/or removes tags on many leads at once. A lead keeps at most 20 tags.
r.post('/leads/bulk-tag', async (req, res) => {
  const ids = (req.body?.ids || []).map(Number).filter(Boolean).slice(0, 5000);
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

r.get('/leads/:id', async (req, res) => {
  const lead = await one('SELECT * FROM leads WHERE id = $1', [req.params.id]);
  if (!lead) return res.status(404).json({ message: 'Not found' });
  const [{ rows: messages }, { rows: campaigns }] = await Promise.all([
    query(`SELECT id, direction, kind, subject, snippet, to_email, from_email, step_order, campaign_id, created_at
           FROM messages WHERE lead_id = $1 ORDER BY created_at DESC LIMIT 100`, [lead.id]),
    query(`SELECT cl.id, cl.status, cl.next_step, cl.next_send_at, cl.error, cl.paused_at, c.id AS campaign_id, c.name, c.status AS campaign_status, c.origin
           FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id WHERE cl.lead_id = $1 ORDER BY cl.added_at DESC`, [lead.id]),
  ]);
  res.json({ lead, messages, campaigns, suppressed: lead.email ? await isSuppressed(lead.email) : false });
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
      const lead = await one('SELECT domain FROM leads WHERE id = $1', [req.params.id]);
      const c = classifyEmail(v.email, lead?.domain);
      fields.email = v.email;
      fields.email_role = c.role;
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
  const ids = (req.body?.ids || []).map(Number).filter(Boolean);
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

r.post('/leads/import', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'Upload a CSV file.' });
  let rows;
  try {
    rows = parseCsv(req.file.buffer.toString('utf8'));
  } catch (err) {
    return res.status(400).json({ message: `Couldn’t read that CSV: ${err.message}` });
  }
  let added = 0;
  const skipped = {};
  for (const row of rows.slice(0, 5000)) {
    // eslint-disable-next-line no-await-in-loop
    const result = await upsertManualLead({
      company: row.company || row.company_name || row.business_name || row.name,
      email: row.email || row.email_address,
      website: row.website || row.url || row.domain,
      first_name: row.first_name || row.firstname,
      contact_name: row.contact_name || row.contact,
      phone: row.phone,
      suburb: row.suburb || row.city,
      vertical: row.vertical || row.sector,
      category: row.category,
      instagram: row.instagram,
      notes: row.notes,
    }, 'import');
    if (result.id) added += 1;
    else skipped[result.skipped] = (skipped[result.skipped] || 0) + 1;
  }
  res.json({ added, skipped, total: rows.length });
});

// One-off email to a single lead (counts towards the daily cap; same compliance checks).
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
  if (await blocklistGuard() || await googleSpamGuard() || await complaintReplyGuard()) {
    return res.status(400).json({ message: (await getSettings({ fresh: true })).sending.auto_paused_reason });
  }
  const mailbox = await getMailbox();
  if (!mailbox.kind || !mailbox.connected) return res.status(400).json({ message: 'Connect hello@humanstudios.co first (Outreach → Settings).' });
  const subject = String(req.body?.subject || '').trim();
  const body = String(req.body?.body_text || '').trim();
  if (!subject || !body) return res.status(400).json({ message: 'Add a subject and a message.' });
  try {
    const sent = await composeAndSend({
      step: { step_order: 1, subject, body_text: body }, lead, campaign: { format: 'plain' }, settings, mailbox, to: lead.email, kind: 'direct',
    });
    await query(
      `INSERT INTO messages (lead_id, direction, kind, to_email, from_email, subject, snippet, gmail_message_id, gmail_thread_id, rfc_message_id)
       VALUES ($1, 'out', 'direct', $2, $3, $4, $5, $6, $7, $8)`,
      [lead.id, lead.email, mailbox.email, sent.rendered.subject, sent.rendered.text.slice(0, 300), sent.gmailId, sent.threadId, sent.rfcId],
    );
    await query(`UPDATE leads SET status = CASE WHEN status = 'new' THEN 'contacted' ELSE status END, last_contacted_at = NOW() WHERE id = $1`, [lead.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

export default r;
