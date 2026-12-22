import { Router } from 'express';
import { idParam, intInRange } from '../utils/input.js';
import { query, one } from '../db.js';
import { VERTICALS, LEAD_TYPES } from '../scraper/taxonomy.js';
import { AREAS } from '../scraper/sydney.js';
import { sourceStatus } from '../scraper/discovery.js';
import { directoryStatus, rebuildDirectory } from '../scraper/directory.js';
import { REJECT_LABELS } from '../scraper/pipeline.js';
import { enqueueJob, cancelJob, LATEST_MANUAL_SEARCH } from '../jobs/runner.js';
import { DEFAULT_TZ, nightlyWindow, cleanNightlySearch } from '../jobs/nightly.js';
import { normalizeWebsite } from '../scraper/filters.js';
import { getSettings, getState, updateSettings } from '../settings.js';

const r = Router();
r.param('id', idParam);
const pick = (arr, allowed) => (Array.isArray(arr) ? arr.filter((x) => allowed.includes(x)) : []);

r.get('/scrape/options', async (_req, res) => {
  res.json({
    verticals: Object.entries(VERTICALS).map(([key, v]) => ({ key, label: v.label, hint: v.hint })),
    leadTypes: Object.entries(LEAD_TYPES).map(([key, v]) => ({ key, label: v.label, hint: v.hint })),
    areas: Object.entries(AREAS).map(([key, a]) => ({ key, label: a.label })),
    sources: sourceStatus(),
    directory: await directoryStatus(),
    rejectLabels: REJECT_LABELS,
    defaults: { target_count: 50, min_score: 40, require_email: true, strict_hq: false, refresh_only: false, find_people: false },
    maxTarget: 500,
  });
});

// The Sydney business directory (Overture Maps): status, and a manual refresh.
r.get('/scrape/directory', async (_req, res) => {
  res.json({ directory: await directoryStatus() });
});

r.post('/scrape/directory/refresh', async (_req, res) => {
  if (!rebuildDirectory()) return res.status(400).json({ message: 'The business directory is switched off (DIRECTORY_DISABLED).' });
  res.status(202).json({ directory: await directoryStatus() });
});

// The nightly search: its times, what it looks for (its own settings, or the most recent search started by
// hand that it repeats until it has some), when it next starts and how the last one went.
async function nightlyStatus() {
  const settings = await getSettings({ fresh: true });
  const { enabled, start, end, search } = settings.nightly;
  const timeZone = settings.sending?.timezone || DEFAULT_TZ;
  const w = nightlyWindow(new Date(), { start, end, timeZone });
  const [state, latest, last] = await Promise.all([
    getState('nightly', null),
    one(LATEST_MANUAL_SEARCH),
    one(`SELECT id, status, stage, paused_reason, qualified, target_count, crawled, created_at, started_at, finished_at, deadline_at
         FROM scrape_jobs WHERE origin = 'nightly' ORDER BY created_at DESC, id DESC LIMIT 1`),
  ]);
  // Tonight's search has started: the next one is the following night's.
  const startedTonight = w.open && state?.key === w.key;
  const next = startedTonight ? nightlyWindow(w.endAt, { start, end, timeZone }) : w;
  return {
    enabled,
    start,
    end,
    timezone: timeZone,
    open: w.open,
    started_tonight: startedTonight,
    next: { start_at: next.startAt, end_at: next.endAt, open: next.open },
    // Its own settings, chosen on the Find page; null while it repeats your latest search.
    search: search || null,
    // The most recent search started by hand: what it repeats while it has no settings of its own.
    latest: latest ? {
      id: latest.id,
      verticals: latest.verticals,
      lead_types: latest.lead_types,
      areas: latest.areas,
      keywords: latest.keywords,
      sources: (latest.sources || []).filter((s) => s !== 'manual'),
      target_count: latest.target_count,
      min_score: latest.min_score,
      require_email: latest.require_email,
      strict_hq: latest.strict_hq,
      refresh_only: latest.refresh_only,
      find_people: latest.find_people,
      seed_count: latest.seed_urls?.length || 0,
      created_at: latest.created_at,
    } : null,
    last: last || null,
  };
}

r.get('/scrape/nightly', async (_req, res) => {
  res.json({ nightly: await nightlyStatus() });
});

r.put('/scrape/nightly', async (req, res) => {
  const b = req.body || {};
  const patch = {};
  if ('enabled' in b) patch.enabled = Boolean(b.enabled);
  for (const k of ['start', 'end']) if (k in b) patch[k] = String(b[k] ?? '');
  // What it looks for, or null to go back to repeating your latest search. Saved whole; it applies from the next night.
  if ('search' in b) patch.search = cleanNightlySearch(b.search, { strict: true, sources: sourceStatus().map((s) => s.key) });
  await updateSettings({ nightly: patch });
  res.json({ nightly: await nightlyStatus() });
});

const LIST_COLS = `id, verticals, lead_types, areas, keywords, sources, target_count, min_score, require_email, strict_hq, refresh_only, find_people, status, stage, paused_reason, resumes,
  discovered, crawled, qualified, emails_found, rejected, duplicates, source_stats, reject_stats, error, schedule, next_run_at, last_run_at, parent_id,
  origin, deadline_at, created_at, started_at, finished_at`;

r.get('/scrape-jobs', async (_req, res) => {
  const [{ rows }, totals] = await Promise.all([
    query(`SELECT ${LIST_COLS} FROM scrape_jobs ORDER BY created_at DESC LIMIT 60`),
    one(`SELECT COUNT(*)::int AS leads,
           COUNT(*) FILTER (WHERE status = 'new' AND email IS NOT NULL AND NOT no_solicit
             AND NOT EXISTS (SELECT 1 FROM campaign_leads cl WHERE cl.lead_id = leads.id))::int AS ready_unassigned
         FROM leads`),
  ]);
  res.json({ jobs: rows, totals });
});

r.post('/scrape-jobs', async (req, res) => {
  const b = req.body || {};
  const verticals = pick(b.verticals, Object.keys(VERTICALS));
  if (!verticals.length) return res.status(400).json({ message: 'Choose at least one sector.' });
  const seedUrls = (Array.isArray(b.seed_urls) ? b.seed_urls : String(b.seed_urls || '').split(/[\s,]+/))
    .map((u) => normalizeWebsite(u)).filter(Boolean).slice(0, 500);
  const job = await enqueueJob({
    verticals,
    lead_types: pick(b.lead_types, Object.keys(LEAD_TYPES)),
    areas: pick(b.areas, Object.keys(AREAS)),
    keywords: String(b.keywords || '').slice(0, 300) || null,
    seed_urls: seedUrls,
    sources: pick(b.sources, sourceStatus().map((s) => s.key)),
    target_count: intInRange(b.target_count, { min: 1, max: 500, fallback: 50 }),
    min_score: intInRange(b.min_score, { min: 0, max: 100, fallback: 40 }),
    require_email: b.require_email !== false,
    strict_hq: Boolean(b.strict_hq),
    refresh_only: Boolean(b.refresh_only),
    find_people: Boolean(b.find_people),
    schedule: ['daily', 'weekly'].includes(b.schedule) ? b.schedule : null,
  });
  res.status(201).json({ job });
});

r.get('/scrape-jobs/:id', async (req, res) => {
  const job = await one('SELECT * FROM scrape_jobs WHERE id = $1', [req.params.id]);
  if (!job) return res.status(404).json({ message: 'Not found' });
  const [{ rows: leads }, { rows: roles }] = await Promise.all([
    query(
      `SELECT id, company, domain, email, email_role, vertical, lead_type, suburb, quality_score, tier, sydney_confidence, why_now, created_at
       FROM leads WHERE scrape_job_id = $1 ORDER BY created_at DESC LIMIT 200`,
      [job.id],
    ),
    query(`SELECT COALESCE(email_role, 'none') AS role, COUNT(*)::int AS n FROM leads WHERE scrape_job_id = $1 GROUP BY 1`, [job.id]),
  ]);
  const { worker_id: _worker, ...shown } = job; // which server process runs it: internal
  res.json({ job: shown, leads, roles: Object.fromEntries(roles.map((r) => [r.role, r.n])) });
});

r.post('/scrape-jobs/:id/cancel', async (req, res) => {
  const job = await cancelJob(Number(req.params.id));
  if (!job) return res.status(404).json({ message: 'Not found' });
  const { worker_id: _worker, ...shown } = job;
  res.json({ job: shown });
});

r.post('/scrape-jobs/:id/rerun', async (req, res) => {
  const src = await one('SELECT * FROM scrape_jobs WHERE id = $1', [req.params.id]);
  if (!src) return res.status(404).json({ message: 'Not found' });
  const job = await enqueueJob({ ...src, schedule: null, parent_id: null });
  res.status(201).json({ job });
});

r.patch('/scrape-jobs/:id/schedule', async (req, res) => {
  const schedule = ['daily', 'weekly'].includes(req.body?.schedule) ? req.body.schedule : null;
  const ms = { daily: 86400000, weekly: 7 * 86400000 }[schedule];
  const job = await one(
    'UPDATE scrape_jobs SET schedule = $2, next_run_at = $3 WHERE id = $1 RETURNING id, schedule, next_run_at',
    [req.params.id, schedule, schedule ? new Date(Date.now() + ms) : null],
  );
  if (!job) return res.status(404).json({ message: 'Not found' });
  res.json({ job });
});

r.delete('/scrape-jobs/:id', async (req, res) => {
  await query(`DELETE FROM scrape_jobs WHERE id = $1 AND status NOT IN ('running', 'queued')`, [req.params.id]);
  res.json({ ok: true });
});

export default r;
