import { Router } from 'express';
import { query, one } from '../db.js';
import { VERTICALS, LEAD_TYPES } from '../scraper/taxonomy.js';
import { AREAS } from '../scraper/sydney.js';
import { sourceStatus } from '../scraper/discovery.js';
import { directoryStatus, rebuildDirectory } from '../scraper/directory.js';
import { REJECT_LABELS } from '../scraper/pipeline.js';
import { enqueueJob, cancelJob } from '../jobs/runner.js';
import { normalizeWebsite } from '../scraper/filters.js';

const r = Router();
r.param('id', (req, res, next, id) => (/^\d+$/.test(id) ? next() : res.status(404).json({ message: 'Not found' })));
const pick = (arr, allowed) => (Array.isArray(arr) ? arr.filter((x) => allowed.includes(x)) : []);

r.get('/scrape/options', async (_req, res) => {
  res.json({
    verticals: Object.entries(VERTICALS).map(([key, v]) => ({ key, label: v.label, hint: v.hint })),
    leadTypes: Object.entries(LEAD_TYPES).map(([key, v]) => ({ key, label: v.label, hint: v.hint })),
    areas: Object.entries(AREAS).map(([key, a]) => ({ key, label: a.label })),
    sources: sourceStatus(),
    directory: await directoryStatus(),
    rejectLabels: REJECT_LABELS,
    defaults: { target_count: 50, min_score: 40, require_email: true, strict_hq: false, refresh_only: false },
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

const LIST_COLS = `id, verticals, lead_types, areas, keywords, sources, target_count, min_score, require_email, strict_hq, refresh_only, status, stage, paused_reason, resumes,
  discovered, crawled, qualified, emails_found, rejected, duplicates, source_stats, reject_stats, error, schedule, next_run_at, last_run_at, parent_id,
  created_at, started_at, finished_at`;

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
    target_count: Math.min(500, Math.max(1, Number(b.target_count) || 50)),
    min_score: Math.min(100, Math.max(0, Number(b.min_score ?? 40))),
    require_email: b.require_email !== false,
    strict_hq: Boolean(b.strict_hq),
    refresh_only: Boolean(b.refresh_only),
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
