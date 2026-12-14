import { Router } from 'express';
import { query, one, tx } from '../db.js';
import { getSettings } from '../settings.js';
import { getMailbox } from '../email/mailbox.js';
import { renderStep, MERGE_TAGS, SAMPLE_LEAD } from '../email/compose.js';
import { lintEmail } from '../email/lint.js';
import { TEMPLATES } from '../email/templates.js';
import { composeAndSend, senderIdentity } from '../email/sender.js';
import { loadSuppressions } from '../email/suppress.js';
import { unsubscribeUrl } from '../email/unsubscribe.js';
import { config } from '../config.js';

const r = Router();
r.param('id', (req, res, next, id) => (/^\d+$/.test(id) ? next() : res.status(404).json({ message: 'Not found' })));
r.param('clId', (req, res, next, id) => (/^\d+$/.test(id) ? next() : res.status(404).json({ message: 'Not found' })));

function cleanSteps(steps) {
  return (Array.isArray(steps) ? steps : []).slice(0, 6).map((s, i) => ({
    step_order: i + 1,
    delay_days: i === 0 ? 0 : Math.min(60, Math.max(1, Number(s.delay_days) || 3)),
    subject: String(s.subject || '').slice(0, 200),
    body_text: String(s.body_text || '').slice(0, 10000),
    body_html: String(s.body_html || '').slice(0, 50000),
  }));
}

async function campaignStats(ids) {
  if (!ids.length) return new Map();
  const { rows } = await query(
    `SELECT c.id,
       COUNT(cl.id)::int AS leads,
       COUNT(cl.id) FILTER (WHERE cl.status IN ('pending'))::int AS pending,
       COUNT(cl.id) FILTER (WHERE cl.status = 'in_progress')::int AS in_progress,
       COUNT(cl.id) FILTER (WHERE cl.status = 'completed')::int AS completed,
       COUNT(cl.id) FILTER (WHERE cl.status = 'replied')::int AS replied,
       COUNT(cl.id) FILTER (WHERE cl.status = 'bounced')::int AS bounced,
       COUNT(cl.id) FILTER (WHERE cl.status = 'unsubscribed')::int AS unsubscribed,
       COUNT(cl.id) FILTER (WHERE cl.status IN ('failed', 'skipped'))::int AS failed,
       COUNT(cl.id) FILTER (WHERE cl.last_sent_at IS NOT NULL)::int AS contacted,
       (SELECT COUNT(*)::int FROM messages m WHERE m.campaign_id = c.id AND m.direction = 'out' AND m.kind = 'campaign') AS sent
     FROM campaigns c LEFT JOIN campaign_leads cl ON cl.campaign_id = c.id
     WHERE c.id = ANY($1) GROUP BY c.id`,
    [ids],
  );
  return new Map(rows.map((x) => [x.id, x]));
}

r.get('/templates', (_req, res) => res.json({ templates: TEMPLATES, mergeTags: MERGE_TAGS }));

r.post('/lint', (req, res) => {
  const b = req.body || {};
  res.json(lintEmail({ subject: b.subject, text: b.body_text, html: b.body_html, format: b.format, isFollowUp: Number(b.step_order) > 1, templateMode: true }));
});

r.get('/campaigns', async (_req, res) => {
  const { rows } = await query('SELECT * FROM campaigns ORDER BY created_at DESC');
  const stats = await campaignStats(rows.map((c) => c.id));
  res.json({ campaigns: rows.map((c) => ({ ...c, stats: stats.get(c.id) || {} })) });
});

r.post('/campaigns', async (req, res) => {
  const b = req.body || {};
  const template = TEMPLATES.find((t) => t.key === b.template) || TEMPLATES[0];
  const steps = cleanSteps(b.steps?.length ? b.steps : template.steps);
  const campaign = await tx(async (db) => {
    const c = (await db.query(
      `INSERT INTO campaigns (name, format, daily_limit, stop_on_reply, quote_previous, branding)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [String(b.name || template.name).slice(0, 120), b.format === 'html' ? 'html' : 'plain', Number(b.daily_limit) || null,
        b.stop_on_reply !== false, b.quote_previous !== false, JSON.stringify(b.branding || {})],
    )).rows[0];
    for (const s of steps) {
      // eslint-disable-next-line no-await-in-loop
      await db.query('INSERT INTO campaign_steps (campaign_id, step_order, delay_days, subject, body_text, body_html) VALUES ($1, $2, $3, $4, $5, $6)',
        [c.id, s.step_order, s.delay_days, s.subject, s.body_text, s.body_html]);
    }
    return c;
  });
  res.status(201).json({ campaign });
});

r.get('/campaigns/:id', async (req, res) => {
  const campaign = await one('SELECT * FROM campaigns WHERE id = $1', [req.params.id]);
  if (!campaign) return res.status(404).json({ message: 'Not found' });
  const [{ rows: steps }, { rows: leads }, stats] = await Promise.all([
    query('SELECT * FROM campaign_steps WHERE campaign_id = $1 ORDER BY step_order', [campaign.id]),
    query(
      `SELECT cl.id, cl.lead_id, cl.email, cl.status, cl.next_step, cl.next_send_at, cl.last_sent_at, cl.error,
         l.company, l.suburb, l.vertical, l.quality_score, l.first_name
       FROM campaign_leads cl JOIN leads l ON l.id = cl.lead_id
       WHERE cl.campaign_id = $1 ORDER BY cl.last_sent_at DESC NULLS LAST, cl.id LIMIT 1000`,
      [campaign.id],
    ),
    campaignStats([campaign.id]),
  ]);
  res.json({ campaign: { ...campaign, stats: stats.get(campaign.id) || {} }, steps, leads });
});

r.put('/campaigns/:id', async (req, res) => {
  const b = req.body || {};
  const existing = await one('SELECT * FROM campaigns WHERE id = $1', [req.params.id]);
  if (!existing) return res.status(404).json({ message: 'Not found' });
  // A cadence's steps carry A/B versions and people mid-way: they're edited in Outreach → Cadences.
  if (existing.origin === 'cadence' && Array.isArray(b.steps)) return res.status(400).json({ message: 'Edit cadences in Outreach → Cadences.' });
  await tx(async (db) => {
    await db.query(
      `UPDATE campaigns SET name = $2, format = $3, daily_limit = $4, stop_on_reply = $5, quote_previous = $6, branding = $7, updated_at = NOW() WHERE id = $1`,
      [existing.id, String(b.name ?? existing.name).slice(0, 120), (b.format ?? existing.format) === 'html' ? 'html' : 'plain',
        b.daily_limit === undefined ? existing.daily_limit : (Number(b.daily_limit) || null),
        b.stop_on_reply ?? existing.stop_on_reply, b.quote_previous ?? existing.quote_previous, JSON.stringify(b.branding ?? existing.branding ?? {})],
    );
    if (Array.isArray(b.steps)) {
      const steps = cleanSteps(b.steps);
      if (!steps.length) throw Object.assign(new Error('A campaign needs at least one email.'), { status: 400 });
      await db.query('DELETE FROM campaign_steps WHERE campaign_id = $1', [existing.id]);
      for (const s of steps) {
        // eslint-disable-next-line no-await-in-loop
        await db.query('INSERT INTO campaign_steps (campaign_id, step_order, delay_days, subject, body_text, body_html) VALUES ($1, $2, $3, $4, $5, $6)',
          [existing.id, s.step_order, s.delay_days, s.subject, s.body_text, s.body_html]);
      }
      // Anyone past the (new) last step is finished.
      await db.query(`UPDATE campaign_leads SET status = 'completed' WHERE campaign_id = $1 AND status IN ('pending', 'in_progress') AND next_step > $2`, [existing.id, steps.length]);
    }
  });
  res.json({ ok: true });
});

r.delete('/campaigns/:id', async (req, res) => {
  await query('DELETE FROM campaigns WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
});

r.post('/campaigns/:id/leads', async (req, res) => {
  const campaign = await one('SELECT * FROM campaigns WHERE id = $1', [req.params.id]);
  if (!campaign) return res.status(404).json({ message: 'Not found' });
  const ids = (req.body?.lead_ids || []).map(Number).filter(Boolean);
  if (!ids.length) return res.status(400).json({ message: 'Select some leads first.' });
  const settings = await getSettings();
  const suppressions = await loadSuppressions();
  const { rows: leads } = await query(
    `SELECT l.*,
       EXISTS (SELECT 1 FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id
               WHERE cl.lead_id = l.id AND cl.campaign_id <> $2 AND cl.status IN ('pending', 'in_progress') AND c.status <> 'completed') AS busy,
       EXISTS (SELECT 1 FROM campaign_leads cl WHERE cl.lead_id = l.id AND cl.campaign_id = $2) AS already
     FROM leads l WHERE l.id = ANY($1)`,
    [ids, campaign.id],
  );
  const skipped = {};
  const skip = (why) => { skipped[why] = (skipped[why] || 0) + 1; };
  let added = 0;
  for (const l of leads) {
    if (!l.email) { skip('no email'); continue; }
    if (l.already) { skip('already in this campaign'); continue; }
    if (['unsubscribed', 'bounced'].includes(l.status) || suppressions.has(l.email)) { skip('unsubscribed or bounced'); continue; }
    if (l.no_solicit) { skip('website asks for no unsolicited email'); continue; }
    if (l.busy) { skip('already in another running campaign'); continue; }
    if (l.booked_at) { skip('booked a call'); continue; }
    if (l.replied_at) { skip('already replied'); continue; }
    if (l.email_status === 'no_mx' || l.email_status === 'bounced') { skip('email can’t receive mail'); continue; }
    // eslint-disable-next-line no-await-in-loop
    await query('INSERT INTO campaign_leads (campaign_id, lead_id, email) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [campaign.id, l.id, l.email]);
    added += 1;
  }
  res.json({ added, skipped });
});

r.delete('/campaigns/:id/leads/:clId', async (req, res) => {
  await query(`DELETE FROM campaign_leads WHERE id = $1 AND campaign_id = $2 AND last_sent_at IS NULL`, [req.params.clId, req.params.id]);
  res.json({ ok: true });
});

async function readinessProblems(campaign) {
  const problems = [];
  const { rows: steps } = await query('SELECT * FROM campaign_steps WHERE campaign_id = $1 ORDER BY step_order', [campaign.id]);
  if (!steps.length) problems.push('Add at least one email.');
  const settings = await getSettings();
  const identity = { domain: config.sender.domain, signature: settings.sender.signature };
  for (const s of steps) {
    const lint = lintEmail({
      subject: s.subject, text: s.body_text, html: s.body_html, format: campaign.format, isFollowUp: s.step_order > 1, templateMode: true, identity,
    });
    for (const i of lint.issues.filter((x) => x.level === 'error')) problems.push(`Email ${s.step_order}: ${i.message}`);
  }
  const mailbox = await getMailbox();
  if (!mailbox.kind || !mailbox.connected) problems.push('Connect hello@humanstudios.co (Outreach → Settings) before starting.');
  const n = await one(`SELECT COUNT(*)::int AS n FROM campaign_leads WHERE campaign_id = $1 AND status IN ('pending', 'in_progress')`, [campaign.id]);
  if (!n.n) problems.push('Add leads to the campaign.');
  return problems;
}

r.post('/campaigns/:id/start', async (req, res) => {
  const campaign = await one('SELECT * FROM campaigns WHERE id = $1', [req.params.id]);
  if (!campaign) return res.status(404).json({ message: 'Not found' });
  const problems = await readinessProblems(campaign);
  if (problems.length) return res.status(400).json({ message: problems[0], problems });
  await query(`UPDATE campaigns SET status = 'active', paused_reason = NULL, started_at = COALESCE(started_at, NOW()), updated_at = NOW() WHERE id = $1`, [campaign.id]);
  res.json({ ok: true });
});

r.post('/campaigns/:id/pause', async (req, res) => {
  await query(`UPDATE campaigns SET status = 'paused', updated_at = NOW() WHERE id = $1 AND status = 'active'`, [req.params.id]);
  res.json({ ok: true });
});

/**
 * Renders one email of the sequence for one lead. `draft` lets the editor preview unsaved
 * changes: { format, quote_previous, steps: [{ subject, body_text, body_html, delay_days }] }.
 */
async function previewFor(campaign, stepOrder, leadId, draft = null) {
  const saved = (await query('SELECT * FROM campaign_steps WHERE campaign_id = $1 ORDER BY step_order', [campaign.id])).rows;
  const steps = Array.isArray(draft?.steps) && draft.steps.length ? cleanSteps(draft.steps) : saved;
  const camp = {
    ...campaign,
    ...(draft?.format ? { format: draft.format === 'html' ? 'html' : 'plain' } : {}),
    ...(typeof draft?.quote_previous === 'boolean' ? { quote_previous: draft.quote_previous } : {}),
  };
  const step = steps.find((s) => s.step_order === stepOrder);
  if (!step) throw Object.assign(new Error('That email doesn’t exist.'), { status: 404 });
  let lead = leadId ? await one('SELECT * FROM leads WHERE id = $1', [leadId]) : null;
  if (!lead) lead = await one('SELECT l.* FROM campaign_leads cl JOIN leads l ON l.id = cl.lead_id WHERE cl.campaign_id = $1 ORDER BY cl.id LIMIT 1', [campaign.id]);
  if (!lead) lead = SAMPLE_LEAD;
  const settings = await getSettings();
  const mailbox = await getMailbox();
  const sender = senderIdentity(settings, mailbox);
  let previous = null;
  if (step.step_order > 1) {
    // Follow-ups reply in the same thread: "Re: <first subject>" with the previous email quoted below.
    const plain = { ...camp, format: 'plain' };
    const first = renderStep({ step: steps[0], lead, campaign: plain, settings, sender });
    const prevStep = steps.find((s) => s.step_order === step.step_order - 1) || steps[0];
    const prev = prevStep === steps[0] ? first : renderStep({ step: prevStep, lead, campaign: plain, settings, sender });
    previous = { text: prev.text, sentAt: new Date(Date.now() - (step.delay_days || 3) * 86400000), subject: first.subject };
  }
  const rendered = renderStep({
    step, lead, campaign: camp, settings, sender, previous,
    unsubscribeUrl: unsubscribeUrl(config.unsubscribeBaseUrl, lead.email || 'example@example.com', null),
  });
  const lint = lintEmail({
    subject: rendered.subject, text: rendered.text, html: rendered.html, format: camp.format, isFollowUp: step.step_order > 1, missingTags: rendered.missing,
    identity: { domain: config.sender.domain, signature: settings.sender.signature }, booking: rendered.booking?.url,
  });
  return { step, lead, sender, rendered, lint, previous };
}

r.post('/campaigns/:id/preview', async (req, res) => {
  const campaign = await one('SELECT * FROM campaigns WHERE id = $1', [req.params.id]);
  if (!campaign) return res.status(404).json({ message: 'Not found' });
  try {
    const p = await previewFor(campaign, Number(req.body?.step_order) || 1, req.body?.lead_id, req.body?.draft);
    res.json({
      from: `${p.sender.name} <${p.sender.email}>`, to: p.lead.email, lead: { id: p.lead.id, company: p.lead.company, sample: !p.lead.id },
      subject: p.rendered.subject, text: p.rendered.text, html: p.rendered.html, missing: p.rendered.missing, lint: p.lint,
    });
  } catch (err) {
    res.status(err.status || 400).json({ message: err.message });
  }
});

r.post('/campaigns/:id/test', async (req, res) => {
  const campaign = await one('SELECT * FROM campaigns WHERE id = $1', [req.params.id]);
  if (!campaign) return res.status(404).json({ message: 'Not found' });
  const mailbox = await getMailbox();
  if (!mailbox.kind || !mailbox.connected) return res.status(400).json({ message: 'Connect hello@humanstudios.co first (Outreach → Settings).' });
  const to = String(req.body?.to || mailbox.email).trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return res.status(400).json({ message: 'Enter a valid email address.' });
  try {
    const p = await previewFor(campaign, Number(req.body?.step_order) || 1, req.body?.lead_id, req.body?.draft);
    const settings = await getSettings();
    const draftFormat = req.body?.draft?.format;
    const camp = draftFormat ? { ...campaign, format: draftFormat === 'html' ? 'html' : 'plain' } : campaign;
    const sent = await composeAndSend({
      step: p.step, lead: p.lead, campaign: camp, settings, mailbox, to, kind: 'test', subjectPrefix: '[Test] ',
      previous: p.previous,
    });
    await query(
      `INSERT INTO messages (campaign_id, direction, kind, to_email, from_email, subject, snippet, gmail_message_id, gmail_thread_id, rfc_message_id)
       VALUES ($1, 'out', 'test', $2, $3, $4, $5, $6, $7, $8)`,
      [campaign.id, to, mailbox.email, `[Test] ${sent.rendered.subject}`, sent.rendered.text.slice(0, 300), sent.gmailId, sent.threadId, sent.rfcId],
    );
    res.json({ ok: true, to });
  } catch (err) {
    res.status(err.status || 400).json({ message: err.message });
  }
});

export default r;
