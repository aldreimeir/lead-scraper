// Outreach → Cadences: Salesloft-style sequences of emails and tasks done by hand (a call, a LinkedIn
// or Instagram message, anything else). People are added over time and each moves through the steps on
// their own clock: emails go out through the paced sender like every other email (Sydney hours,
// warm-up, caps, every opt-out checked again just before sending), and a task waits under "Tasks due"
// until it's marked done or skipped. A reply, bounce or opt-out takes the person out of the cadence.
//
// An email step can have up to four versions (A to D). The sender splits people evenly between the
// versions switched on (email/variants.js), and the results credit each reply to the email it
// answered. Results count replies, never opens or clicks: our emails carry no tracking pixel or
// tracked link, because tracking pushes cold email into Promotions or spam.
//
// Each person's progress (GET /outreach/people/:clId) works for every send, cadence or not: it's what
// opens when an email is clicked in History, in a cadence's People list or on a lead.
import { Router } from 'express';
import { idParam, pageNumber, toId } from '../utils/input.js';
import { config } from '../config.js';
import { query, one, tx } from '../db.js';
import { getSettings } from '../settings.js';
import { getMailbox } from '../email/mailbox.js';
import { renderStep, missingTagsFor, SAMPLE_LEAD } from '../email/compose.js';
import { lintEmail, sameWordingWarning } from '../email/lint.js';
import { bookingFor } from '../email/signature.js';
import {
  composeAndSend, senderIdentity, senderStatus, LOCK_KEY,
} from '../email/sender.js';
import { loadSuppressions } from '../email/suppress.js';
import { unsubscribeUrl } from '../email/unsubscribe.js';
import { followUpTime, zonedParts, zonedTimeToUtc } from '../email/policy.js';
import { TEMPLATES } from '../email/templates.js';
import { LEAD_COLS, blockReason, parseIds } from '../email/recipients.js';
import {
  readAttachmentIds, filesFor, fileDetails, checkEmailFiles,
} from '../email/attachments.js';

const r = Router();
for (const p of ['id', 'clId', 'stepId']) {
  r.param(p, idParam);
}

export const STEP_KINDS = ['email', 'call', 'linkedin', 'instagram', 'task'];
export const KIND_LABEL = { email: 'Email', call: 'Call', linkedin: 'LinkedIn message', instagram: 'Instagram message', task: 'Task' };
const MAX_STEPS = 12;
const MAX_VERSIONS = 4;
const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
export const MIN_SENDS_PER_VERSION = 30; // each version needs this many emails sent before a leader is named
const MAX_ADD = 1000;
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const ACTIVE = "('pending', 'in_progress')";
const STOPPED = "('bounced', 'unsubscribed', 'cancelled', 'failed', 'skipped')";

const positiveInt = toId;
const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

function dayBounds(tz, now = new Date()) {
  const p = zonedParts(now, tz);
  return { start: zonedTimeToUtc(p.year, p.month, p.day, 0, 0, tz), end: zonedTimeToUtc(p.year, p.month, p.day, 23, 59, tz) };
}

// While steps are renumbered or someone is moved on by hand, wait for the email being sent (if any)
// to finish, so the sender never reads half a change. The sender takes the same lock for each email.
async function lockSender(db) {
  await db.query("SET LOCAL lock_timeout = '20s'");
  try {
    await db.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
  } catch (err) {
    if (err.code === '55P03') throw httpError(409, 'An email is being sent right now. Try again in a moment.');
    throw err;
  }
}

const logEvent = (db, clId, kind, { stepId = null, stepOrder = null, note = null } = {}) => db.query(
  'INSERT INTO cadence_events (campaign_lead_id, step_id, step_order, kind, note) VALUES ($1, $2, $3, $4, $5)',
  [clId, stepId, stepOrder, kind, note],
);

// ---------------------------------------------------------------------------
// Steps and their versions
// ---------------------------------------------------------------------------

/**
 * Reads the steps the editor sends: [{ id?, kind, delay_days, new_thread, notes, variants: [{ id?,
 * subject, body_text, active, attachment_ids }] }]. Returns { steps } or { error }. The words aren't judged
 * here (lintCadence does that): a draft can be saved half-written. Each version carries its own files.
 */
export function readSteps(input) {
  if (!Array.isArray(input) || !input.length) return { error: 'A cadence needs at least one step.' };
  if (input.length > MAX_STEPS) return { error: `A cadence can have up to ${MAX_STEPS} steps.` };
  const steps = [];
  for (const [i, raw] of input.entries()) {
    const order = i + 1;
    const kind = STEP_KINDS.includes(raw?.kind) ? raw.kind : 'email';
    if (order === 1 && kind !== 'email') {
      return { error: 'The first step has to be an email: it starts the conversation that the later steps follow up.' };
    }
    let delay = Number.parseInt(raw?.delay_days, 10);
    if (!Number.isFinite(delay)) delay = 3;
    // An email waits at least a day after the step before it; a call or message can be the same day.
    delay = order === 1 ? 0 : Math.min(60, Math.max(kind === 'email' ? 1 : 0, delay));
    const newThread = order > 1 && kind === 'email' && Boolean(raw?.new_thread);
    const ownSubject = order === 1 || newThread;
    const step = {
      id: positiveInt(raw?.id), kind, step_order: order, delay_days: delay, new_thread: newThread,
      notes: String(raw?.notes || '').replace(/\r\n/g, '\n').trim().slice(0, 2000), variants: [],
    };
    if (kind === 'email') {
      for (const v of (Array.isArray(raw?.variants) ? raw.variants : [])) {
        const files = readAttachmentIds(v?.attachment_ids);
        if (files.error) return { error: `Step ${order}: ${files.error.charAt(0).toLowerCase()}${files.error.slice(1)}` };
        step.variants.push({
          id: positiveInt(v?.id),
          subject: ownSubject ? String(v?.subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200) : '',
          body_text: String(v?.body_text || '').replace(/\r\n/g, '\n').trim().slice(0, 10000),
          active: v?.active !== false,
          attachment_ids: files.ids,
        });
      }
      if (!step.variants.length) return { error: `Step ${order}: write the email.` };
      if (step.variants.length > MAX_VERSIONS) return { error: `Step ${order}: an email can have up to ${MAX_VERSIONS} versions (A to D).` };
      if (!step.variants.some((v) => v.active)) return { error: `Step ${order}: switch on at least one version of the email.` };
    }
    steps.push(step);
  }
  return { steps };
}

/**
 * A cadence's steps in order, each with its versions (A first), how many emails each has sent, and the
 * details of each version's files (files: the ones still in the library).
 */
export async function loadSteps(campaignId, db = { query }) {
  const { rows: steps } = await db.query(
    `SELECT id, step_order, kind, delay_days, new_thread, notes, subject, body_text, attachment_ids
     FROM campaign_steps WHERE campaign_id = $1 ORDER BY step_order`,
    [campaignId],
  );
  if (!steps.length) return [];
  const { rows: variants } = await db.query(
    `SELECT v.id, v.step_id, v.label, v.subject, v.body_text, v.attachment_ids, v.active, v.started_at, v.removed_at,
       (SELECT COUNT(*)::int FROM messages m WHERE m.variant_id = v.id AND m.direction = 'out') AS sent
     FROM step_variants v WHERE v.step_id = ANY($1) ORDER BY v.label, v.id`,
    [steps.map((s) => s.id)],
  );
  const files = await fileDetails(variants.map((v) => v.attachment_ids || []), db);
  for (const v of variants) v.files = (v.attachment_ids || []).map((id) => files.get(id)).filter(Boolean);
  return steps.map((s) => ({
    ...s,
    variants: variants.filter((v) => v.step_id === s.id && !v.removed_at),
    removed: variants.filter((v) => v.step_id === s.id && v.removed_at),
  }));
}

async function saveVariants(db, step) {
  const { rows: existing } = await db.query(
    `SELECT v.id, v.label, v.removed_at, EXISTS (SELECT 1 FROM messages m WHERE m.variant_id = v.id) AS sent
     FROM step_variants v WHERE v.step_id = $1`,
    [step.id],
  );
  const byId = new Map(existing.map((v) => [v.id, v]));
  // A new version gets the first letter never used in this step, so results never mix two "B"s.
  const used = new Set(existing.map((v) => v.label));
  const kept = new Set();
  const saved = [];
  if (step.kind === 'email') {
    for (const v of step.variants) {
      const cur = v.id ? byId.get(v.id) : null;
      if (cur && !cur.removed_at && !kept.has(cur.id)) {
        kept.add(cur.id);
        // Switched back on: the even split counts from now (see email/variants.js).
        // eslint-disable-next-line no-await-in-loop
        await db.query(
          `UPDATE step_variants SET subject = $2, body_text = $3, active = $4, attachment_ids = $5,
             started_at = CASE WHEN $4 AND NOT active THEN NOW() ELSE started_at END WHERE id = $1`,
          [cur.id, v.subject, v.body_text, v.active, v.attachment_ids || []],
        );
        saved.push({ ...v, id: cur.id, label: cur.label });
      } else {
        const label = LETTERS.find((l) => !used.has(l)) || `V${existing.length + saved.length + 1}`;
        used.add(label);
        // eslint-disable-next-line no-await-in-loop
        const { rows: [row] } = await db.query(
          'INSERT INTO step_variants (step_id, label, subject, body_text, active, attachment_ids) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
          [step.id, label, v.subject, v.body_text, v.active, v.attachment_ids || []],
        );
        kept.add(row.id);
        saved.push({ ...v, id: row.id, label });
      }
    }
  }
  // Versions taken out: kept (switched off) for the results once they've been sent, otherwise deleted.
  for (const v of existing) {
    if (kept.has(v.id) || v.removed_at) continue;
    // eslint-disable-next-line no-await-in-loop
    if (v.sent) await db.query('UPDATE step_variants SET active = FALSE, removed_at = NOW() WHERE id = $1', [v.id]);
    // eslint-disable-next-line no-await-in-loop
    else await db.query('DELETE FROM step_variants WHERE id = $1', [v.id]);
  }
  // The step's own words (and files) are its first version switched on: what the older screens and checks read.
  const first = saved.filter((v) => v.active).sort((a, b) => a.label.localeCompare(b.label))[0];
  await db.query(
    'UPDATE campaign_steps SET subject = $2, body_text = $3, attachment_ids = $4 WHERE id = $1',
    [step.id, first?.subject || '', first?.body_text || '', first?.attachment_ids || []],
  );
}

/**
 * Checks every version's files are still in the library and fit in one email, and holds them until the
 * transaction ends so none can be deleted while the cadence is saved.
 */
async function checkStepFiles(db, steps) {
  for (const s of steps) {
    if (s.kind !== 'email') continue;
    for (const v of s.variants) {
      // eslint-disable-next-line no-await-in-loop
      await filesFor(v.attachment_ids, db, { lock: true, where: `Step ${s.step_order}` });
    }
  }
}

/** Writes the steps (from readSteps) over a cadence's, keeping the ids of the ones that stay. */
export async function saveSteps(db, campaignId, steps) {
  const { rows: old } = await db.query('SELECT id FROM campaign_steps WHERE campaign_id = $1', [campaignId]);
  const oldIds = new Set(old.map((s) => s.id));
  const seen = new Set();
  for (const s of steps) {
    if (!s.id || !oldIds.has(s.id) || seen.has(s.id)) s.id = null;
    if (s.id) seen.add(s.id);
  }
  const removed = [...oldIds].filter((id) => !seen.has(id));
  if (removed.length) await db.query('DELETE FROM campaign_steps WHERE id = ANY($1)', [removed]);
  // Step numbers are unique within a cadence: move the kept steps out of the way before renumbering.
  if (seen.size) await db.query('UPDATE campaign_steps SET step_order = -id WHERE id = ANY($1)', [[...seen]]);
  for (const s of steps) {
    if (s.id) {
      // eslint-disable-next-line no-await-in-loop
      await db.query(
        'UPDATE campaign_steps SET step_order = $2, kind = $3, delay_days = $4, new_thread = $5, notes = $6 WHERE id = $1',
        [s.id, s.step_order, s.kind, s.delay_days, s.new_thread, s.notes],
      );
    } else {
      // eslint-disable-next-line no-await-in-loop
      const { rows: [row] } = await db.query(
        `INSERT INTO campaign_steps (campaign_id, step_order, kind, delay_days, new_thread, notes)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [campaignId, s.step_order, s.kind, s.delay_days, s.new_thread, s.notes],
      );
      s.id = row.id;
    }
    // eslint-disable-next-line no-await-in-loop
    await saveVariants(db, s);
  }
}

/**
 * After the steps change, moves everyone still in the cadence to the right step: the one after the
 * last step they've done that's still there (a new step added after it is theirs next; one added
 * before it isn't). The wait is worked out again when their next step or its delay changed. People
 * already finished stay finished.
 */
export async function remapPeople(db, campaignId, oldSteps, settings) {
  const { rows: steps } = await db.query(
    'SELECT id, step_order, delay_days FROM campaign_steps WHERE campaign_id = $1 ORDER BY step_order',
    [campaignId],
  );
  const position = new Map(steps.map((s) => [s.id, s.step_order]));
  const oldAt = new Map(oldSteps.map((s) => [s.step_order, s]));
  const { rows: people } = await db.query(
    `SELECT id, status, next_step, next_send_at, last_step_at, last_sent_at, added_at
     FROM campaign_leads WHERE campaign_id = $1 AND status IN ${ACTIVE}`,
    [campaignId],
  );
  for (const p of people) {
    const done = oldSteps.filter((s) => s.step_order < p.next_step).map((s) => position.get(s.id)).filter(Boolean);
    // Someone whose first email has gone is never sent a "first email" again.
    let next = done.length ? Math.max(...done) + 1 : 1;
    if (p.status === 'in_progress') next = Math.max(next, 2);
    if (next > steps.length) {
      // eslint-disable-next-line no-await-in-loop
      await db.query(`UPDATE campaign_leads SET status = 'completed', next_step = $2 WHERE id = $1`, [p.id, next]);
      continue;
    }
    const was = oldAt.get(p.next_step);
    const now = steps[next - 1];
    const sameStep = was && was.id === now.id && was.delay_days === now.delay_days;
    if (next === p.next_step && sameStep) continue;
    const due = p.status === 'in_progress' && !sameStep
      ? followUpTime(new Date(p.last_step_at || p.last_sent_at || p.added_at), now.delay_days, settings.sending)
      : p.next_send_at;
    // eslint-disable-next-line no-await-in-loop
    await db.query('UPDATE campaign_leads SET next_step = $2, next_send_at = $3 WHERE id = $1', [p.id, next, due]);
  }
}

/** The checks on a cadence's words: errors block starting it (and saving it while it runs). */
export function lintCadence(steps, settings) {
  const identity = { domain: config.sender.domain, signature: settings?.sender?.signature || '' };
  const issues = [];
  steps.forEach((s, i) => {
    const order = i + 1;
    if (s.kind !== 'email') return;
    const live = (s.variants || []).filter((v) => v.active);
    for (const v of live) {
      const lint = lintEmail({
        subject: v.subject, text: v.body_text, html: '', format: 'plain',
        isFollowUp: order > 1 && !s.new_thread, templateMode: true, identity,
        booking: bookingFor(settings?.sender, { firstEmail: order === 1 })?.url,
        attachments: v.files || (v.attachment_ids || []).map((id) => ({ id, size: 0 })),
      });
      const where = `Step ${order}${live.length > 1 && v.label ? `, version ${v.label}` : ''}`;
      for (const x of lint.issues) issues.push({ ...x, step: order, version: v.label || null, message: `${where}: ${x.message}` });
    }
  });
  const emails = steps.filter((s) => s.kind === 'email').length;
  if (emails > 4) {
    issues.push({
      level: 'warn', code: 'many_emails', step: null, version: null,
      message: `${emails} emails to someone who hasn't replied is a lot. Three or four is usually enough; more starts to feel like spam, and spam reports hurt every email from hello@.`,
    });
  }
  return issues;
}

const versionOut = (v) => ({
  id: v.id, label: v.label, subject: v.subject, body_text: v.body_text, active: v.active, sent: v.sent || 0,
  attachment_ids: (v.files || []).map((f) => f.id), attachments: v.files || [],
});
const stepOut = (s) => ({
  id: s.id, step_order: s.step_order, kind: s.kind, delay_days: s.delay_days, new_thread: s.new_thread, notes: s.notes,
  variants: s.kind === 'email' ? s.variants.map(versionOut) : [],
  removed_versions: (s.removed || []).map((v) => ({ id: v.id, label: v.label, sent: v.sent || 0 })),
});

// ---------------------------------------------------------------------------
// Cadences
// ---------------------------------------------------------------------------
async function getCadence(id, db = { query }) {
  const { rows: [c] } = await db.query(`SELECT * FROM campaigns WHERE id = $1 AND origin = 'cadence'`, [id]);
  return c || null;
}

async function cadenceCounts(ids, tz) {
  if (!ids.length) return new Map();
  const { end } = dayBounds(tz);
  const [{ rows }, { rows: sent }] = await Promise.all([
    query(
      `SELECT c.id,
         COUNT(cl.id)::int AS people,
         COUNT(cl.id) FILTER (WHERE cl.status IN ${ACTIVE} AND cl.paused_at IS NULL)::int AS active,
         COUNT(cl.id) FILTER (WHERE cl.status IN ${ACTIVE} AND cl.paused_at IS NOT NULL)::int AS paused,
         COUNT(cl.id) FILTER (WHERE cl.status = 'completed')::int AS finished,
         COUNT(cl.id) FILTER (WHERE cl.status = 'replied')::int AS replied,
         COUNT(cl.id) FILTER (WHERE cl.status IN ${STOPPED})::int AS stopped,
         COUNT(cl.id) FILTER (WHERE cl.last_sent_at IS NOT NULL)::int AS contacted,
         COUNT(cl.id) FILTER (WHERE cl.status IN ${ACTIVE} AND cl.paused_at IS NULL AND cl.next_send_at <= $2 AND EXISTS (
           SELECT 1 FROM campaign_steps s WHERE s.campaign_id = c.id AND s.step_order = cl.next_step AND s.kind <> 'email'))::int AS tasks_due
       FROM campaigns c LEFT JOIN campaign_leads cl ON cl.campaign_id = c.id
       WHERE c.id = ANY($1) GROUP BY c.id`,
      [ids, end],
    ),
    query(
      `SELECT campaign_id, COUNT(*)::int AS n FROM messages
       WHERE direction = 'out' AND kind = 'campaign' AND campaign_id = ANY($1) GROUP BY 1`,
      [ids],
    ),
  ]);
  const sentBy = new Map(sent.map((x) => [x.campaign_id, x.n]));
  return new Map(rows.map((x) => [x.id, { ...x, emails_sent: sentBy.get(x.id) || 0 }]));
}

async function stepSummaries(ids) {
  if (!ids.length) return new Map();
  const { rows } = await query(
    `SELECT s.campaign_id, s.kind, s.delay_days,
       (SELECT COUNT(*)::int FROM step_variants v WHERE v.step_id = s.id AND v.active AND v.removed_at IS NULL) AS versions
     FROM campaign_steps s WHERE s.campaign_id = ANY($1) ORDER BY s.campaign_id, s.step_order`,
    [ids],
  );
  const out = new Map();
  for (const s of rows) {
    if (!out.has(s.campaign_id)) out.set(s.campaign_id, []);
    out.get(s.campaign_id).push({ kind: s.kind, delay_days: s.delay_days, versions: s.versions });
  }
  return out;
}

function cadenceOut(c, counts = {}, steps = []) {
  const n = { people: 0, active: 0, paused: 0, finished: 0, replied: 0, stopped: 0, contacted: 0, tasks_due: 0, emails_sent: 0, ...counts };
  delete n.id;
  return {
    id: c.id,
    name: c.name,
    status: c.status,
    created_at: c.created_at,
    started_at: c.started_at,
    ended_at: c.status === 'completed' ? c.completed_at : null,
    steps,
    days: 1 + steps.reduce((sum, s, i) => sum + (i ? s.delay_days : 0), 0),
    ab_test: steps.some((s) => s.versions > 1),
    counts: n,
    reply_rate: n.contacted ? n.replied / n.contacted : null,
  };
}

async function cadenceDetail(id) {
  const c = await getCadence(id);
  if (!c) return null;
  const settings = await getSettings();
  const [steps, counts] = await Promise.all([loadSteps(c.id), cadenceCounts([c.id], settings.sending.timezone)]);
  const summary = steps.map((s) => ({ kind: s.kind, delay_days: s.delay_days, versions: s.variants.filter((v) => v.active).length }));
  return { cadence: cadenceOut(c, counts.get(c.id), summary), steps: steps.map(stepOut), issues: lintCadence(steps, settings) };
}

r.get('/cadences', async (_req, res) => {
  const settings = await getSettings();
  const { rows } = await query(`SELECT * FROM campaigns WHERE origin = 'cadence' ORDER BY (status = 'completed'), created_at DESC, id DESC`);
  const ids = rows.map((c) => c.id);
  const [counts, steps] = await Promise.all([cadenceCounts(ids, settings.sending.timezone), stepSummaries(ids)]);
  res.json({
    cadences: rows.map((c) => cadenceOut(c, counts.get(c.id), steps.get(c.id))),
    templates: TEMPLATES.map((t) => ({ key: t.key, name: t.name, description: t.description, steps: t.steps.length })),
    kinds: STEP_KINDS.map((k) => ({ key: k, label: KIND_LABEL[k] })),
    min_sends: MIN_SENDS_PER_VERSION,
  });
});

// Tasks done by hand that are due by the end of today (Sydney), oldest first: across every running
// cadence, or one (?cadence=id).
r.get('/cadences/tasks', async (req, res) => {
  const settings = await getSettings();
  const { start, end } = dayBounds(settings.sending.timezone);
  const params = [end];
  let only = '';
  const cid = positiveInt(req.query.cadence);
  if (cid) { params.push(cid); only = `AND c.id = $${params.length}`; }
  const { rows } = await query(
    `SELECT cl.id, cl.campaign_id, c.name AS cadence_name, cl.lead_id, cl.email, cl.next_step, cl.next_send_at,
       s.id AS step_id, s.kind, s.notes, l.company, l.contact_name, l.first_name, l.phone, l.instagram, l.linkedin, l.domain, l.suburb, l.city
     FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id
     JOIN campaign_steps s ON s.campaign_id = cl.campaign_id AND s.step_order = cl.next_step
     LEFT JOIN leads l ON l.id = cl.lead_id
     WHERE c.origin = 'cadence' AND c.status = 'active' AND cl.status IN ${ACTIVE} AND cl.paused_at IS NULL
       AND s.kind <> 'email' AND cl.next_send_at <= $1 ${only}
     ORDER BY cl.next_send_at, cl.id LIMIT 300`,
    params,
  );
  res.json({
    tasks: rows.map((t) => ({
      id: t.id, cadence_id: t.campaign_id, cadence_name: t.cadence_name, lead_id: t.lead_id, email: t.email,
      business_name: t.company, contact_name: t.contact_name || t.first_name || null, location: t.suburb || t.city || null,
      step: t.next_step, step_id: t.step_id, kind: t.kind, kind_label: KIND_LABEL[t.kind] || 'Task', notes: t.notes,
      due_at: t.next_send_at, overdue: new Date(t.next_send_at) < start,
      phone: t.phone || null, instagram: t.instagram || null, linkedin: t.linkedin || null, website: t.domain || null,
    })),
  });
});

// A new cadence (a draft): from a starter sequence (template key, or 'blank'), or a copy of another.
r.post('/cadences', async (req, res) => {
  const b = req.body || {};
  let name = String(b.name || '').trim().slice(0, 120);
  let steps;
  const copyOf = positiveInt(b.copy_of);
  if (copyOf) {
    const src = await getCadence(copyOf);
    if (!src) return res.status(404).json({ message: 'That cadence no longer exists.' });
    steps = (await loadSteps(src.id)).map((s) => ({
      kind: s.kind, delay_days: s.delay_days, new_thread: s.new_thread, notes: s.notes,
      variants: s.variants.map((v) => ({
        subject: v.subject, body_text: v.body_text, active: v.active, attachment_ids: (v.files || []).map((f) => f.id),
      })),
    }));
    name = name || `Copy of ${src.name}`.slice(0, 120);
  } else if (b.template === 'blank') {
    steps = [{ kind: 'email', delay_days: 0, variants: [{ subject: '', body_text: '', active: true }] }];
    name = name || 'New cadence';
  } else {
    const t = TEMPLATES.find((x) => x.key === b.template) || TEMPLATES[0];
    steps = t.steps.map((s) => ({ kind: 'email', delay_days: s.delay_days, variants: [{ subject: s.subject, body_text: s.body_text, active: true }] }));
    name = name || t.name;
  }
  const read = readSteps(steps);
  if (read.error) return res.status(400).json({ message: read.error });
  const id = await tx(async (db) => {
    await checkStepFiles(db, read.steps);
    const { rows: [c] } = await db.query(
      `INSERT INTO campaigns (name, format, status, origin, stop_on_reply, quote_previous)
       VALUES ($1, 'plain', 'draft', 'cadence', TRUE, TRUE) RETURNING id`,
      [name],
    );
    await saveSteps(db, c.id, read.steps);
    return c.id;
  });
  res.status(201).json(await cadenceDetail(id));
});

r.get('/cadences/:id', async (req, res) => {
  const detail = await cadenceDetail(req.params.id);
  if (!detail) return res.status(404).json({ message: 'Not found' });
  res.json(detail);
});

// Rename, and/or save the steps. A running cadence can't be saved with an error in it (an email
// with no words, a missing sender name): the sender would refuse to send it.
r.put('/cadences/:id', async (req, res) => {
  const b = req.body || {};
  const c = await getCadence(req.params.id);
  if (!c) return res.status(404).json({ message: 'Not found' });
  if (c.status === 'completed') return res.status(400).json({ message: 'This cadence has ended. Copy it to change it and use it again.' });
  const name = b.name !== undefined ? String(b.name).trim().slice(0, 120) : c.name;
  if (!name) return res.status(400).json({ message: 'Give the cadence a name.' });
  let read = null;
  if (b.steps !== undefined) {
    read = readSteps(b.steps);
    if (read.error) return res.status(400).json({ message: read.error });
  }
  const settings = await getSettings({ fresh: true });
  try {
    await tx(async (db) => {
      await db.query('UPDATE campaigns SET name = $2, updated_at = NOW() WHERE id = $1', [c.id, name]);
      if (!read) return;
      await lockSender(db);
      await checkStepFiles(db, read.steps);
      const { rows: old } = await db.query('SELECT id, step_order, delay_days FROM campaign_steps WHERE campaign_id = $1', [c.id]);
      await saveSteps(db, c.id, read.steps);
      await remapPeople(db, c.id, old, settings);
      const { rows: [now] } = await db.query('SELECT status FROM campaigns WHERE id = $1', [c.id]);
      if (now.status === 'active') {
        const errors = lintCadence(await loadSteps(c.id, db), settings).filter((i) => i.level === 'error');
        if (errors.length) throw httpError(400, `${errors[0].message} This cadence is running: fix it, or pause the cadence first.`, { issues: errors });
      }
    });
  } catch (err) {
    if (err.status && err.status < 500) return res.status(err.status).json({ message: err.message, issues: err.issues });
    throw err;
  }
  res.json(await cadenceDetail(c.id));
});

r.post('/cadences/:id/start', async (req, res) => {
  const c = await getCadence(req.params.id);
  if (!c) return res.status(404).json({ message: 'Not found' });
  if (c.status === 'completed') return res.status(400).json({ message: 'This cadence has ended. Copy it to run it again.' });
  const [settings, steps, mailbox] = await Promise.all([getSettings({ fresh: true }), loadSteps(c.id), getMailbox()]);
  const problems = [];
  if (!steps.length) problems.push('Add at least one step.');
  else if (steps[0].kind !== 'email') problems.push('The first step has to be an email.');
  problems.push(...lintCadence(steps, settings).filter((i) => i.level === 'error').map((i) => i.message));
  if (!mailbox.kind || !mailbox.connected) problems.push('Connect hello@humanstudios.co first: Outreach → Settings.');
  if (problems.length) return res.status(400).json({ message: problems[0], problems });
  await query(
    `UPDATE campaigns SET status = 'active', paused_reason = NULL, started_at = COALESCE(started_at, NOW()), updated_at = NOW() WHERE id = $1`,
    [c.id],
  );
  res.json(await cadenceDetail(c.id));
});

r.post('/cadences/:id/pause', async (req, res) => {
  const c = await getCadence(req.params.id);
  if (!c) return res.status(404).json({ message: 'Not found' });
  await query(`UPDATE campaigns SET status = 'paused', updated_at = NOW() WHERE id = $1 AND status = 'active'`, [c.id]);
  res.json(await cadenceDetail(c.id));
});

// End a cadence: everyone still in it stops, and it moves to "Ended" (kept for its history and results).
r.post('/cadences/:id/end', async (req, res) => {
  const c = await getCadence(req.params.id);
  if (!c) return res.status(404).json({ message: 'Not found' });
  await tx(async (db) => {
    await lockSender(db);
    const { rows } = await db.query(
      `UPDATE campaign_leads SET status = 'cancelled', error = NULL WHERE campaign_id = $1 AND status IN ${ACTIVE} RETURNING id`,
      [c.id],
    );
    if (rows.length) {
      await db.query(
        `INSERT INTO cadence_events (campaign_lead_id, kind, note) SELECT UNNEST($1::int[]), 'removed', 'The cadence was ended'`,
        [rows.map((x) => x.id)],
      );
    }
    await db.query(`UPDATE campaigns SET status = 'completed', completed_at = NOW(), updated_at = NOW() WHERE id = $1`, [c.id]);
  });
  res.json(await cadenceDetail(c.id));
});

// Only a cadence that hasn't sent anything can be deleted: one that has stays for History and results.
r.delete('/cadences/:id', async (req, res) => {
  const c = await getCadence(req.params.id);
  if (!c) return res.status(404).json({ message: 'Not found' });
  const sent = await one(`SELECT COUNT(*)::int AS n FROM messages WHERE campaign_id = $1 AND direction = 'out' AND kind = 'campaign'`, [c.id]);
  if (sent.n) {
    return res.status(400).json({ message: 'This cadence has sent emails, so it’s kept for History and its results. End it instead: everyone still in it stops.' });
  }
  await query('DELETE FROM campaigns WHERE id = $1', [c.id]);
  res.json({ ok: true });
});

// Pick the winning version of an A/B test: it carries on alone, the others are switched off.
r.post('/cadences/:id/steps/:stepId/winner', async (req, res) => {
  const c = await getCadence(req.params.id);
  if (!c) return res.status(404).json({ message: 'Not found' });
  const variantId = positiveInt(req.body?.variant_id);
  const v = await one(
    `SELECT v.* FROM step_variants v JOIN campaign_steps s ON s.id = v.step_id
     WHERE v.id = $1 AND v.step_id = $2 AND s.campaign_id = $3 AND v.removed_at IS NULL`,
    [variantId, req.params.stepId, c.id],
  );
  if (!v) return res.status(404).json({ message: 'That version no longer exists.' });
  await tx(async (db) => {
    await db.query(
      `UPDATE step_variants SET active = (id = $2), started_at = CASE WHEN id = $2 AND NOT active THEN NOW() ELSE started_at END
       WHERE step_id = $1 AND removed_at IS NULL`,
      [v.step_id, v.id],
    );
    await db.query('UPDATE campaign_steps SET subject = $2, body_text = $3, attachment_ids = $4 WHERE id = $1', [v.step_id, v.subject, v.body_text, v.attachment_ids || []]);
  });
  res.json(await cadenceDetail(c.id));
});

// ---------------------------------------------------------------------------
// People in a cadence
// ---------------------------------------------------------------------------
r.post('/cadences/:id/people', async (req, res) => {
  const c = await getCadence(req.params.id);
  if (!c) return res.status(404).json({ message: 'Not found' });
  if (c.status === 'completed') return res.status(400).json({ message: 'This cadence has ended. Copy it to use it again.' });
  const ids = parseIds(req.body?.lead_ids).slice(0, MAX_ADD);
  if (!ids.length) return res.status(400).json({ message: 'Select at least one lead.' });
  const [settings, suppressions, mailbox, steps] = await Promise.all([getSettings({ fresh: true }), loadSuppressions(), getMailbox(), loadSteps(c.id)]);
  const sender = senderIdentity(settings, mailbox);
  // Every version of every email has to work for the lead: any of them might be the one they get.
  const versions = steps.filter((s) => s.kind === 'email')
    .flatMap((s) => s.variants.filter((v) => v.active).map((v) => ({ subject: v.subject, body_text: v.body_text, body_html: '' })));
  const { rows: leads } = await query(
    `SELECT ${LEAD_COLS}, EXISTS (SELECT 1 FROM campaign_leads x WHERE x.lead_id = l.id AND x.campaign_id = $2) AS already
     FROM leads l WHERE l.id = ANY($1)`,
    [ids, c.id],
  );
  const byId = new Map(leads.map((l) => [l.id, l]));
  const skipped = {};
  const skip = (why) => { skipped[why] = (skipped[why] || 0) + 1; };
  const take = [];
  const seen = new Set();
  const now = Date.now();
  for (const id of ids) {
    const l = byId.get(id);
    if (!l) { skip('Lead was deleted'); continue; }
    if (l.already) { skip('Already in this cadence'); continue; }
    const blocked = blockReason(l, { suppressions, now });
    if (blocked) { skip(blocked); continue; }
    const email = l.email.toLowerCase();
    if (seen.has(email)) { skip('Same email as another selected lead'); continue; }
    const missing = [...new Set(versions.flatMap((v) => missingTagsFor(v, l, sender)))];
    if (missing.length) { skip(`No ${missing.map((t) => `{{${t}}}`).join(', ')} (add a fallback, e.g. {{${missing[0]}|there}})`); continue; }
    seen.add(email);
    take.push(l);
  }
  const skippedList = Object.entries(skipped).map(([reason, count]) => ({ reason, count }));
  if (!take.length) return res.status(400).json({ message: 'None of the selected leads can be added right now.', skipped: skippedList, added: 0 });
  await tx(async (db) => {
    const { rows } = await db.query(
      `INSERT INTO campaign_leads (campaign_id, lead_id, email)
       SELECT $1, x.id, x.email FROM UNNEST($2::int[], $3::text[]) AS x(id, email) ON CONFLICT DO NOTHING RETURNING id`,
      [c.id, take.map((l) => l.id), take.map((l) => l.email)],
    );
    if (rows.length) {
      await db.query(`INSERT INTO cadence_events (campaign_lead_id, kind) SELECT UNNEST($1::int[]), 'added'`, [rows.map((x) => x.id)]);
    }
  });

  const status = await senderStatus();
  const warnings = [];
  const firstWords = (steps[0]?.variants || []).filter((v) => v.active).map((v) => `${v.subject}\n${v.body_text}`).join('\n');
  const sameWording = sameWordingWarning(firstWords, take);
  if (sameWording) warnings.push(sameWording);
  if (status.careful?.on && !status.paused) {
    warnings.unshift('Careful mode is on (see Reputation): for now only first emails with the lead’s own personal line and no files attached go out, and later emails wait until it lifts. Tasks carry on as usual.');
  }
  if (status.paused) warnings.unshift('Sending is paused, so no emails go out until you resume it (History).');
  if (c.status === 'draft') warnings.unshift('Nothing happens until you start the cadence.');
  else if (c.status === 'paused') warnings.unshift('The cadence is paused, so nothing happens until you resume it.');
  const detail = await cadenceDetail(c.id);
  res.json({ ok: true, added: take.length, skipped: skippedList, skipped_total: ids.length - take.length, warnings, cadence: detail.cadence });
});

function personState(x, end) {
  if (['pending', 'in_progress'].includes(x.status)) {
    if (x.paused_at) return 'paused';
    if (x.next_kind && x.next_kind !== 'email') return new Date(x.next_send_at) <= end ? 'task_due' : 'waiting';
    return 'waiting';
  }
  return { completed: 'finished', replied: 'replied', bounced: 'bounced', unsubscribed: 'opted_out', cancelled: 'removed', failed: 'failed', skipped: 'skipped' }[x.status] || x.status;
}

r.get('/cadences/:id/people', async (req, res) => {
  const c = await getCadence(req.params.id);
  if (!c) return res.status(404).json({ message: 'Not found' });
  const settings = await getSettings();
  const { end } = dayBounds(settings.sending.timezone);
  const page = pageNumber(req.query.page);
  const pageSize = 50;
  const params = [c.id];
  const p = (v) => { params.push(v); return `$${params.length}`; };
  const views = {
    active: () => `cl.status IN ${ACTIVE} AND cl.paused_at IS NULL`,
    tasks: (ph) => `cl.status IN ${ACTIVE} AND cl.paused_at IS NULL AND s.kind <> 'email' AND cl.next_send_at <= ${ph(end)}`,
    paused: () => `cl.status IN ${ACTIVE} AND cl.paused_at IS NOT NULL`,
    finished: () => `cl.status = 'completed'`,
    replied: () => `cl.status = 'replied'`,
    stopped: () => `cl.status IN ${STOPPED}`,
  };
  const where = ['cl.campaign_id = $1'];
  if (views[req.query.view]) where.push(views[req.query.view](p));
  const search = String(req.query.search || '').trim();
  if (search) {
    const s = p(`%${search}%`);
    where.push(`(cl.email ILIKE ${s} OR l.company ILIKE ${s} OR l.contact_name ILIKE ${s})`);
  }
  const from = `FROM campaign_leads cl LEFT JOIN leads l ON l.id = cl.lead_id
    LEFT JOIN campaign_steps s ON s.campaign_id = cl.campaign_id AND s.step_order = cl.next_step`;
  const countParams = [c.id];
  const cp = (v) => { countParams.push(v); return `$${countParams.length}`; };
  const [{ rows }, total, counts, stepCount] = await Promise.all([
    query(
      `SELECT cl.id, cl.lead_id, cl.email, cl.status, cl.next_step, cl.next_send_at, cl.paused_at, cl.last_sent_at, cl.added_at, cl.error,
         l.company, l.contact_name, l.first_name, l.suburb, l.city, s.kind AS next_kind,
         (SELECT COUNT(*)::int FROM messages m WHERE m.campaign_lead_id = cl.id AND m.direction = 'out' AND m.kind = 'campaign') AS sent_count,
         (SELECT json_build_object('kind', m.kind, 'at', m.created_at, 'snippet', m.snippet) FROM messages m
            WHERE m.campaign_lead_id = cl.id AND m.direction = 'in' ORDER BY m.created_at DESC LIMIT 1) AS last_in
       ${from} WHERE ${where.join(' AND ')}
       ORDER BY (cl.status IN ${ACTIVE}) DESC, CASE WHEN cl.status IN ${ACTIVE} THEN cl.next_send_at END ASC,
         COALESCE(cl.last_sent_at, cl.added_at) DESC, cl.id DESC
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params,
    ),
    one(`SELECT COUNT(*)::int AS n ${from} WHERE ${where.join(' AND ')}`, params),
    one(
      `SELECT COUNT(*)::int AS all, ${Object.entries(views).map(([k, sql]) => `COUNT(*) FILTER (WHERE ${sql(cp)})::int AS ${k}`).join(', ')}
       ${from} WHERE cl.campaign_id = $1`,
      countParams,
    ),
    one('SELECT COUNT(*)::int AS n FROM campaign_steps WHERE campaign_id = $1', [c.id]),
  ]);
  res.json({
    people: rows.map((x) => ({
      id: x.id, lead_id: x.lead_id, email: x.email, business_name: x.company, contact_name: x.contact_name || x.first_name || null,
      location: x.suburb || x.city || null, state: personState(x, end), status: x.status,
      step: x.next_step, steps: stepCount.n, next_kind: x.next_kind || null,
      due_at: ['pending', 'in_progress'].includes(x.status) ? x.next_send_at : null,
      paused: Boolean(x.paused_at), sent_count: x.sent_count, last_sent_at: x.last_sent_at, added_at: x.added_at,
      last_in: x.last_in, error: x.error,
    })),
    total: total.n, page, pages: Math.max(1, Math.ceil(total.n / pageSize)), counts,
  });
});

// ---------------------------------------------------------------------------
// Results: per step and per A/B version. Each reply, "no thanks" and bounce is credited to the last
// email the person got before it. An opt-out by link (no reply) is credited to their last email.
// ---------------------------------------------------------------------------
const RESULTS_SQL = `
WITH outs AS (
  SELECT m.campaign_lead_id, m.step_id, m.variant_id, m.created_at,
    LEAD(m.created_at) OVER (PARTITION BY m.campaign_lead_id ORDER BY m.created_at, m.id) AS next_at
  FROM messages m
  WHERE m.campaign_id = $1 AND m.direction = 'out' AND m.kind = 'campaign'
), ins AS (
  SELECT m.campaign_lead_id, m.kind, m.created_at FROM messages m
  JOIN campaign_leads cl ON cl.id = m.campaign_lead_id
  WHERE cl.campaign_id = $1 AND m.direction = 'in' AND m.kind IN ('reply', 'negative', 'unsubscribe', 'complaint', 'bounce')
), scored AS (
  SELECT o.step_id, o.variant_id, cl.status, o.next_at IS NULL AS last_email,
    EXISTS (SELECT 1 FROM ins i WHERE i.campaign_lead_id = o.campaign_lead_id AND i.kind = 'reply'
      AND i.created_at >= o.created_at AND (o.next_at IS NULL OR i.created_at < o.next_at)) AS replied,
    EXISTS (SELECT 1 FROM ins i WHERE i.campaign_lead_id = o.campaign_lead_id AND i.kind IN ('negative', 'unsubscribe', 'complaint')
      AND i.created_at >= o.created_at AND (o.next_at IS NULL OR i.created_at < o.next_at)) AS declined,
    EXISTS (SELECT 1 FROM ins i WHERE i.campaign_lead_id = o.campaign_lead_id AND i.kind = 'bounce'
      AND i.created_at >= o.created_at AND (o.next_at IS NULL OR i.created_at < o.next_at)) AS bounced,
    EXISTS (SELECT 1 FROM ins i WHERE i.campaign_lead_id = o.campaign_lead_id AND i.kind IN ('negative', 'unsubscribe', 'complaint')) AS ever_declined,
    EXISTS (SELECT 1 FROM ins i WHERE i.campaign_lead_id = o.campaign_lead_id AND i.kind = 'bounce') AS ever_bounced
  FROM outs o JOIN campaign_leads cl ON cl.id = o.campaign_lead_id
)
SELECT step_id, variant_id, COUNT(*)::int AS sent,
  COUNT(*) FILTER (WHERE replied)::int AS replies,
  COUNT(*) FILTER (WHERE declined OR (last_email AND status = 'unsubscribed' AND NOT ever_declined))::int AS no_thanks,
  COUNT(*) FILTER (WHERE bounced OR (last_email AND status = 'bounced' AND NOT ever_bounced))::int AS bounced
FROM scored GROUP BY step_id, variant_id`;

// Standard normal CDF (Abramowitz & Stegun 7.1.26).
function normalCdf(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/**
 * Which version gets more replies, and how sure we can be: a two-proportion z-test between the two
 * best versions switched on. "Too early" until each has had MIN_SENDS_PER_VERSION emails.
 * versions: [{ label, sent, replies, live }]. Returns null with fewer than two live versions.
 */
export function abVerdict(versions, minSends = MIN_SENDS_PER_VERSION) {
  const live = versions.filter((v) => v.live);
  if (live.length < 2) return null;
  const short = live.filter((v) => v.sent < minSends);
  if (short.length) {
    return { state: 'too_early', min_sends: minSends, message: `Too early to tell: each version needs at least ${minSends} emails sent (${short.map((v) => `${v.label} has ${v.sent}`).join(', ')}).` };
  }
  const rate = (v) => (v.sent ? v.replies / v.sent : 0);
  const [best, second] = [...live].sort((a, b) => rate(b) - rate(a) || b.sent - a.sent);
  const pooled = (best.replies + second.replies) / (best.sent + second.sent);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / best.sent + 1 / second.sent));
  const z = se > 0 ? (rate(best) - rate(second)) / se : 0;
  const confidence = Math.max(0, 2 * normalCdf(Math.abs(z)) - 1);
  const pct = Math.round(confidence * 100);
  if (rate(best) === rate(second)) {
    return { state: 'no_difference', leader: null, confidence: 0, message: 'No difference so far: the versions get the same share of replies.' };
  }
  if (confidence >= 0.95) {
    return { state: 'winner', leader: best.label, confidence, message: `Version ${best.label} gets more replies (${pct}% sure it isn't chance).` };
  }
  return { state: 'no_difference', leader: best.label, confidence, message: `No clear winner yet: ${best.label} is ahead, but it could still be chance (${pct}% sure).` };
}

r.get('/cadences/:id/results', async (req, res) => {
  const c = await getCadence(req.params.id);
  if (!c) return res.status(404).json({ message: 'Not found' });
  const [steps, { rows }, { rows: taskRows }, { rows: atStep }, totals] = await Promise.all([
    loadSteps(c.id),
    query(RESULTS_SQL, [c.id]),
    query(
      `SELECT e.step_id, COUNT(*) FILTER (WHERE e.kind = 'task_done')::int AS done,
         COUNT(*) FILTER (WHERE e.kind = 'step_skipped')::int AS skipped
       FROM cadence_events e JOIN campaign_leads cl ON cl.id = e.campaign_lead_id
       WHERE cl.campaign_id = $1 AND e.step_id IS NOT NULL GROUP BY 1`,
      [c.id],
    ),
    query(
      `SELECT s.id AS step_id, COUNT(cl.id)::int AS n FROM campaign_leads cl
       JOIN campaign_steps s ON s.campaign_id = cl.campaign_id AND s.step_order = cl.next_step
       WHERE cl.campaign_id = $1 AND cl.status IN ${ACTIVE} GROUP BY 1`,
      [c.id],
    ),
    one(
      `SELECT COUNT(*) FILTER (WHERE last_sent_at IS NOT NULL)::int AS contacted,
         COUNT(*) FILTER (WHERE status = 'replied')::int AS replied
       FROM campaign_leads WHERE campaign_id = $1`,
      [c.id],
    ),
  ]);
  const zero = { sent: 0, replies: 0, no_thanks: 0, bounced: 0 };
  const add = (a, b) => ({ sent: a.sent + b.sent, replies: a.replies + b.replies, no_thanks: a.no_thanks + b.no_thanks, bounced: a.bounced + b.bounced });
  const tasksBy = new Map(taskRows.map((x) => [x.step_id, x]));
  const atBy = new Map(atStep.map((x) => [x.step_id, x.n]));
  let emailsSent = 0;
  const out = steps.map((s) => {
    const mine = rows.filter((x) => x.step_id === s.id);
    const step = {
      id: s.id, step_order: s.step_order, kind: s.kind, delay_days: s.delay_days, new_thread: s.new_thread,
      at_step: atBy.get(s.id) || 0, done: tasksBy.get(s.id)?.done || 0, skipped: tasksBy.get(s.id)?.skipped || 0,
    };
    if (s.kind !== 'email') return step;
    const all = [...s.variants, ...s.removed];
    const versions = all.map((v) => {
      const n = mine.filter((x) => x.variant_id === v.id).reduce(add, zero);
      return {
        id: v.id, label: v.label, subject: v.subject, active: v.active && !v.removed_at, removed: Boolean(v.removed_at), live: v.active && !v.removed_at,
        ...n, reply_rate: n.sent ? n.replies / n.sent : null,
      };
    });
    const totalsForStep = mine.reduce(add, zero);
    emailsSent += totalsForStep.sent;
    return {
      ...step, ...totalsForStep, reply_rate: totalsForStep.sent ? totalsForStep.replies / totalsForStep.sent : null,
      versions, verdict: abVerdict(versions),
    };
  });
  res.json({
    steps: out,
    totals: { emails_sent: emailsSent, contacted: totals.contacted, replied: totals.replied, reply_rate: totals.contacted ? totals.replied / totals.contacted : null },
    min_sends: MIN_SENDS_PER_VERSION,
  });
});

// ---------------------------------------------------------------------------
// Preview and test send of one version of one step, as the editor has it (saved or not)
// ---------------------------------------------------------------------------
async function pickLead(leadId) {
  const id = positiveInt(leadId);
  if (id) {
    const lead = await one('SELECT * FROM leads WHERE id = $1', [id]);
    if (lead) return lead;
  }
  return SAMPLE_LEAD;
}

/**
 * Renders steps[index] (version variantIndex) for a lead, the way the sender will: a later email
 * replies in the thread ("Re: …", with the last email quoted below) unless it starts a new thread.
 * filesById holds the details of the files the versions name (fileDetails).
 */
function renderDraft({ steps, index, variantIndex, lead, settings, sender, filesById = new Map() }) {
  const step = steps[index];
  if (!step || step.kind !== 'email') throw httpError(400, 'Pick an email step to preview.');
  const version = step.variants[variantIndex] || step.variants.find((v) => v.active) || step.variants[0];
  const campaign = { format: 'plain', quote_previous: true };
  const unsub = unsubscribeUrl(config.unsubscribeBaseUrl, lead.email || 'example@example.com', null);
  const first = (s) => s.variants.find((v) => v.active) || s.variants[0];
  let previous = null;
  if (step.step_order > 1 && !step.new_thread) {
    // The last email before this one (quoted), and the email that started the thread (its subject).
    let last = null;
    let starter = null;
    let days = step.delay_days;
    for (let j = index - 1; j >= 0; j -= 1) {
      const s = steps[j];
      if (s.kind === 'email' && first(s)) {
        if (!last) last = { step: s, version: first(s), days };
        if (s.step_order === 1 || s.new_thread) { starter = { step: s, version: first(s) }; break; }
      }
      if (!last) days += s.delay_days;
    }
    if (last) {
      const as = (x) => ({ ...x.step, subject: x.version.subject, body_text: x.version.body_text, body_html: '', builder: null });
      const lastText = renderStep({ step: { ...as(last), step_order: 1 }, lead, campaign, settings, sender }).text;
      const starterSubject = starter ? renderStep({ step: { ...as(starter), step_order: 1 }, lead, campaign, settings, sender }).subject : '';
      previous = { text: lastText, sentAt: new Date(Date.now() - last.days * 86400000), subject: starterSubject };
    }
  }
  const files = checkEmailFiles(version.attachment_ids || [], filesById);
  const toRender = {
    ...step, subject: step.step_order === 1 || step.new_thread ? version.subject : '', body_text: version.body_text, body_html: '', builder: null,
    attachment_ids: version.attachment_ids || [],
  };
  const rendered = renderStep({ step: toRender, lead, campaign, settings, sender, previous, unsubscribeUrl: unsub });
  const lint = lintEmail({
    subject: rendered.subject, text: rendered.text, html: '', format: 'plain',
    isFollowUp: step.step_order > 1 && !step.new_thread, missingTags: rendered.missing,
    identity: { domain: config.sender.domain, signature: settings.sender.signature }, booking: rendered.booking?.url,
    attachments: files,
  });
  return { step: toRender, version, previous, rendered, lint, files };
}

/** The details of every file the draft's versions name. */
const draftFiles = (draft) => fileDetails(draft.steps.flatMap((s) => s.variants.map((v) => v.attachment_ids || [])));

function readDraft(b) {
  const read = readSteps(b?.steps);
  if (read.error) throw httpError(400, read.error);
  const index = Math.max(0, Math.min(read.steps.length - 1, Number.parseInt(b?.step_index, 10) || 0));
  return { steps: read.steps, index, variantIndex: Math.max(0, Number.parseInt(b?.variant_index, 10) || 0) };
}

r.post('/cadences/preview', async (req, res) => {
  try {
    const draft = readDraft(req.body);
    const [lead, settings, mailbox, filesById] = await Promise.all([pickLead(req.body?.lead_id), getSettings(), getMailbox(), draftFiles(draft)]);
    const sender = senderIdentity(settings, mailbox);
    const p = renderDraft({ ...draft, lead, settings, sender, filesById });
    res.json({
      from: `${sender.name} <${sender.email}>`, to: lead.email, lead: { id: lead.id, business_name: lead.company, sample: !lead.id },
      subject: p.rendered.subject, text: p.rendered.text, missing: p.rendered.missing, lint: p.lint, attachments: p.files,
      thread: p.step.step_order > 1 && !p.step.new_thread ? 'reply' : 'new',
    });
  } catch (err) {
    if (err.status && err.status < 500) return res.status(err.status).json({ message: err.message });
    throw err;
  }
});

r.post('/cadences/test', async (req, res) => {
  const to = String(req.body?.to || '').trim().toLowerCase();
  if (!EMAIL_RE.test(to)) return res.status(400).json({ message: 'Enter a valid email address to send the test to.' });
  const mailbox = await getMailbox();
  if (!mailbox.kind || !mailbox.connected) return res.status(400).json({ message: 'Connect hello@humanstudios.co first: Outreach → Settings.' });
  try {
    const draft = readDraft(req.body);
    const [lead, settings, filesById] = await Promise.all([pickLead(req.body?.lead_id), getSettings({ fresh: true }), draftFiles(draft)]);
    const sender = senderIdentity(settings, mailbox);
    const p = renderDraft({ ...draft, lead, settings, sender, filesById });
    const sent = await composeAndSend({
      step: p.step, lead, campaign: { format: 'plain', quote_previous: true }, settings, mailbox, to, previous: p.previous, kind: 'test', subjectPrefix: '[TEST] ',
    });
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

// ---------------------------------------------------------------------------
// One person's progress (any send: a cadence or "Send to N leads"), and moving them on by hand
// ---------------------------------------------------------------------------
async function loadPerson(clId, db = { query }) {
  const { rows: [cl] } = await db.query(
    `SELECT cl.*, c.name AS campaign_name, c.status AS campaign_status, c.origin
     FROM campaign_leads cl JOIN campaigns c ON c.id = cl.campaign_id WHERE cl.id = $1`,
    [clId],
  );
  return cl || null;
}

function stepName(s, steps) {
  if (!s) return 'Email';
  const label = KIND_LABEL[s.kind] || 'Task';
  if (s.kind !== 'email') return label;
  const n = steps.filter((x) => x.kind === 'email' && x.step_order <= s.step_order).length;
  return `Email ${n}`;
}

r.get('/outreach/people/:clId', async (req, res) => {
  const cl = await loadPerson(req.params.clId);
  if (!cl) return res.status(404).json({ message: 'Not found' });
  const settings = await getSettings();
  const tz = settings.sending.timezone;
  const { start, end } = dayBounds(tz);
  const [lead, steps, { rows: messages }, { rows: events }] = await Promise.all([
    one('SELECT * FROM leads WHERE id = $1', [cl.lead_id]),
    loadSteps(cl.campaign_id),
    query(
      `SELECT id, campaign_lead_id, step_id, step_order, variant_id, direction, kind, subject, snippet, body_text, to_email, from_email, attachments, created_at
       FROM messages WHERE campaign_lead_id = $1 OR (campaign_lead_id IS NULL AND lead_id = $2 AND direction = 'in' AND created_at >= $3)
       ORDER BY created_at, id`,
      [cl.id, cl.lead_id, cl.added_at],
    ),
    query('SELECT id, step_id, step_order, kind, note, created_at FROM cadence_events WHERE campaign_lead_id = $1 ORDER BY created_at, id', [cl.id]),
  ]);
  const byId = new Map(steps.map((s) => [s.id, s]));
  const versionLabel = new Map(steps.flatMap((s) => [...s.variants, ...s.removed].map((v) => [v.id, v.label])));
  const abSteps = new Set(steps.filter((s) => s.variants.length + s.removed.length > 1).map((s) => s.id));
  const stepOf = (x) => (x.step_id && byId.get(x.step_id)) || (!x.step_id && x.step_order ? steps.find((s) => s.step_order === x.step_order) : null);
  const active = ['pending', 'in_progress'].includes(cl.status);

  // Where each step is up to for this person. Later steps are dated the way the sender will schedule them
  // (followUpTime): each one's wait after the step before, moved past weekends, holidays and the Christmas
  // break, at a set time of day so the dates hold still. The step they're on can't happen before now.
  let estimate = active ? new Date(Math.max(new Date(cl.next_send_at).getTime() || 0, Date.now())) : null;
  const stepRows = steps.map((s) => {
    const out = messages.find((m) => m.direction === 'out' && m.kind === 'campaign' && stepOf(m)?.id === s.id);
    const ev = [...events].reverse().find((e) => stepOf(e)?.id === s.id && ['task_done', 'step_skipped'].includes(e.kind));
    const row = {
      id: s.id, step_order: s.step_order, kind: s.kind, name: stepName(s, steps), notes: s.notes, delay_days: s.delay_days,
      ab_test: s.variants.filter((v) => v.active).length > 1,
    };
    if (s.step_order < cl.next_step) {
      if (out) return { ...row, state: 'sent', at: out.created_at, subject: out.subject, version: abSteps.has(s.id) ? versionLabel.get(out.variant_id) || null : null };
      if (ev) return { ...row, state: ev.kind === 'task_done' ? 'done' : 'skipped', at: ev.created_at, note: ev.note };
      return { ...row, state: 'passed' };
    }
    if (!active) return { ...row, state: 'not_reached' };
    if (s.step_order === cl.next_step) {
      const due = new Date(cl.next_send_at);
      return {
        ...row, state: 'current', at: cl.next_send_at, paused: Boolean(cl.paused_at),
        due_today: due <= end, overdue: s.kind !== 'email' && due < start,
      };
    }
    estimate = estimate ? followUpTime(estimate, s.delay_days, settings.sending, () => 0.5) : null;
    return { ...row, state: 'upcoming', at: estimate };
  });

  const timeline = [];
  timeline.push({ type: 'event', kind: 'added', at: cl.added_at, note: null });
  for (const m of messages) {
    const s = stepOf(m);
    if (m.direction === 'out') {
      timeline.push({
        type: 'email_out', kind: m.kind, at: m.created_at, subject: m.subject, body: m.body_text || m.snippet || '', full: Boolean(m.body_text),
        step: s ? stepName(s, steps) : null, version: s && abSteps.has(s.id) ? versionLabel.get(m.variant_id) || null : null, to: m.to_email,
        attachments: Array.isArray(m.attachments) ? m.attachments : [],
      });
    } else {
      timeline.push({ type: 'email_in', kind: m.kind, at: m.created_at, subject: m.subject, body: m.snippet || '', from: m.from_email });
    }
  }
  for (const e of events) {
    if (e.kind === 'added') continue;
    const s = stepOf(e);
    timeline.push({ type: 'event', kind: e.kind, at: e.created_at, note: e.note, step: s ? stepName(s, steps) : null });
  }
  timeline.sort((a, b) => new Date(a.at) - new Date(b.at));

  const current = active ? steps.find((s) => s.step_order === cl.next_step) : null;
  res.json({
    person: {
      id: cl.id, lead_id: cl.lead_id, email: cl.email, business_name: lead?.company || null,
      contact_name: lead?.contact_name || lead?.first_name || null, email_role: lead?.email_role || null,
      phone: lead?.phone || null, instagram: lead?.instagram || null, linkedin: lead?.linkedin || null, website: lead?.domain || null,
      location: lead?.suburb || lead?.city || null, personal_line: lead?.personal_line || null,
    },
    campaign: { id: cl.campaign_id, name: cl.campaign_name, status: cl.campaign_status, origin: cl.origin },
    status: cl.status,
    state: personState({ ...cl, next_kind: current?.kind }, end),
    paused: Boolean(cl.paused_at),
    error: cl.error,
    step: cl.next_step,
    steps: stepRows,
    timeline,
    actions: {
      pause: active && !cl.paused_at,
      resume: active && Boolean(cl.paused_at),
      skip: active && cl.next_step > 1 && Boolean(current),
      done: active && Boolean(current) && current.kind !== 'email',
      remove: active,
    },
  });
});

// Moves someone past their current step: their next step is due after its wait.
async function advance(db, cl, settings, now = new Date()) {
  const { rows: [next] } = await db.query(
    'SELECT step_order, delay_days FROM campaign_steps WHERE campaign_id = $1 AND step_order > $2 ORDER BY step_order LIMIT 1',
    [cl.campaign_id, cl.next_step],
  );
  await db.query(
    `UPDATE campaign_leads SET status = $2, next_step = $3, next_send_at = $4, last_step_at = $5, attempts = 0, error = NULL WHERE id = $1`,
    [cl.id, next ? 'in_progress' : 'completed', next ? next.step_order : cl.next_step + 1, next ? followUpTime(now, next.delay_days, settings.sending) : now, now],
  );
}

r.post('/outreach/people/:clId/:action', async (req, res) => {
  const { action } = req.params;
  if (!['pause', 'resume', 'skip', 'done', 'remove'].includes(action)) return res.status(404).json({ message: 'Not found' });
  const settings = await getSettings({ fresh: true });
  try {
    await tx(async (db) => {
      if (['skip', 'done', 'remove'].includes(action)) await lockSender(db);
      const cl = await loadPerson(req.params.clId, db);
      if (!cl) throw httpError(404, 'Not found');
      if (!['pending', 'in_progress'].includes(cl.status)) throw httpError(400, 'They’re no longer in this sequence.');
      const { rows: [step] } = await db.query('SELECT id, step_order, kind FROM campaign_steps WHERE campaign_id = $1 AND step_order = $2', [cl.campaign_id, cl.next_step]);
      const at = { stepId: step?.id || null, stepOrder: cl.next_step };
      if (action === 'pause') {
        if (cl.paused_at) return;
        await db.query('UPDATE campaign_leads SET paused_at = NOW() WHERE id = $1', [cl.id]);
        await logEvent(db, cl.id, 'paused', at);
      } else if (action === 'resume') {
        if (!cl.paused_at) return;
        await db.query('UPDATE campaign_leads SET paused_at = NULL WHERE id = $1', [cl.id]);
        await logEvent(db, cl.id, 'resumed', at);
      } else if (action === 'remove') {
        await db.query(`UPDATE campaign_leads SET status = 'cancelled', error = NULL WHERE id = $1`, [cl.id]);
        await logEvent(db, cl.id, 'removed', at);
      } else if (action === 'skip') {
        if (cl.next_step <= 1 || !step) throw httpError(400, 'The first email can’t be skipped. Remove them instead.');
        await logEvent(db, cl.id, 'step_skipped', at);
        await advance(db, cl, settings);
      } else if (action === 'done') {
        if (!step || step.kind === 'email') throw httpError(400, 'Their next step is an email: it goes out by itself.');
        await logEvent(db, cl.id, 'task_done', { ...at, note: String(req.body?.note || '').trim().slice(0, 1000) || null });
        await advance(db, cl, settings);
      }
    });
  } catch (err) {
    if (err.status && err.status < 500) return res.status(err.status).json({ message: err.message });
    throw err;
  }
  res.json({ ok: true });
});

export default r;
