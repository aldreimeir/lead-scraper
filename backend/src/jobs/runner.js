// Runs scrape jobs one at a time in the background and fires scheduled (daily/weekly) re-runs.
import { query, one } from '../db.js';
import { runScrapeJob } from '../scraper/pipeline.js';

const SCHEDULE_MS = { daily: 86400000, weekly: 7 * 86400000 };
let running = null; // { id, controller }
let timer = null;
let scheduleTimer = null;

export function currentJobId() {
  return running?.id || null;
}

async function claimNext() {
  // Atomically take the oldest queued job.
  return one(
    `UPDATE scrape_jobs SET status = 'running', started_at = NOW(), stage = 'Starting', cancel_requested = FALSE
     WHERE id = (SELECT id FROM scrape_jobs WHERE status = 'queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING *`,
  );
}

export async function pump() {
  if (running) return;
  let job;
  try {
    job = await claimNext();
  } catch (err) {
    console.error('[jobs] could not read the queue:', err.message);
    return;
  }
  if (!job) return;
  const controller = new AbortController();
  running = { id: job.id, controller };
  console.log(`[jobs] scrape #${job.id} started`);
  try {
    const res = await runScrapeJob(job, { signal: controller.signal });
    console.log(`[jobs] scrape #${job.id} ${res.status}: ${res.qualified} leads`);
  } catch (err) {
    console.error(`[jobs] scrape #${job.id} failed:`, err);
    await query(`UPDATE scrape_jobs SET status = 'failed', error = $2, stage = 'Failed', finished_at = NOW() WHERE id = $1`, [job.id, err.message]).catch(() => {});
  } finally {
    running = null;
    if (job.parent_id) await query('UPDATE scrape_jobs SET last_run_at = NOW() WHERE id = $1', [job.parent_id]).catch(() => {});
    setImmediate(pump); // next queued job, if any
  }
}

export async function enqueueJob(fields) {
  const job = await one(
    `INSERT INTO scrape_jobs (verticals, lead_types, areas, keywords, seed_urls, sources, target_count, min_score,
       require_email, strict_hq, schedule, next_run_at, parent_id, refresh_only, status, stage)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'queued', 'Waiting to start')
     RETURNING *`,
    [
      fields.verticals || [], fields.lead_types || [], fields.areas || [], fields.keywords || null,
      fields.seed_urls || [], fields.sources || [], fields.target_count || 50, fields.min_score ?? 40,
      fields.require_email !== false, Boolean(fields.strict_hq), fields.schedule || null,
      fields.schedule ? new Date(Date.now() + SCHEDULE_MS[fields.schedule]) : null, fields.parent_id || null,
      Boolean(fields.refresh_only),
    ],
  );
  setImmediate(pump);
  return job;
}

export async function cancelJob(id) {
  const job = await one(
    `UPDATE scrape_jobs SET cancel_requested = TRUE,
       status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
       stage = CASE WHEN status = 'queued' THEN 'Cancelled' ELSE stage END
     WHERE id = $1 RETURNING *`,
    [id],
  );
  if (running?.id === Number(id)) running.controller.abort();
  return job;
}

async function fireSchedules() {
  try {
    const { rows } = await query(
      `SELECT * FROM scrape_jobs WHERE schedule IS NOT NULL AND next_run_at IS NOT NULL AND next_run_at <= NOW()`,
    );
    for (const t of rows) {
      // Skip if the previous run from this schedule hasn't finished.
      // eslint-disable-next-line no-await-in-loop
      const active = await one(`SELECT id FROM scrape_jobs WHERE parent_id = $1 AND status IN ('queued', 'running') LIMIT 1`, [t.id]);
      // eslint-disable-next-line no-await-in-loop
      await query('UPDATE scrape_jobs SET next_run_at = $2 WHERE id = $1', [t.id, new Date(Date.now() + SCHEDULE_MS[t.schedule])]);
      if (active) continue;
      // eslint-disable-next-line no-await-in-loop
      await enqueueJob({ ...t, schedule: null, parent_id: t.id });
      console.log(`[jobs] scheduled re-run of scrape #${t.id} queued`);
    }
  } catch (err) {
    console.error('[jobs] schedule check failed:', err.message);
  }
}

export async function startJobRunner() {
  // A restart interrupts any job that was running: mark it so the UI doesn't show it spinning forever.
  await query(
    `UPDATE scrape_jobs SET status = 'failed', stage = 'Interrupted', error = 'The server restarted while this scrape was running. Run it again to continue.', finished_at = NOW()
     WHERE status = 'running'`,
  ).catch((err) => console.error('[jobs] startup cleanup failed:', err.message));
  timer = setInterval(pump, 5000);
  scheduleTimer = setInterval(fireSchedules, 60000);
  setImmediate(pump);
  setImmediate(fireSchedules);
}

export function stopJobRunner() {
  clearInterval(timer);
  clearInterval(scheduleTimer);
  running?.controller.abort();
}
