// Runs scrape jobs one at a time in the background, fires scheduled (daily/weekly) re-runs and starts
// the nightly search (nightly.js). A search survives restarts: see lease.js. A stopping server hands its
// search back, and the next server process (or this one, after a crash) carries it on from where it stopped.
import { query, one, tx } from '../db.js';
import { getSettings } from '../settings.js';
import { runScrapeJob } from '../scraper/pipeline.js';
import { sleep } from '../utils/pool.js';
import { memoryLimitMb } from '../utils/memory.js';
import { WORKER_ID, LEASE_STALE_SECONDS, MAX_CRASHES, describeInterruption } from './lease.js';
import { DEFAULT_TZ, nightlyWindow, nightlyFields, clockLabel, whenLabel } from './nightly.js';
import { raiseAlert } from '../alerts.js';
import { VERTICALS } from '../scraper/taxonomy.js';
import { SOURCES } from '../scraper/discovery.js';

const SCHEDULE_MS = { daily: 86400000, weekly: 7 * 86400000 };
const CLAIM_LOCK = 72_402; // pg advisory lock: two servers never claim at the same moment
const NIGHTLY_LOCK = 72_403; // ... and never start the same night's search twice
// A search started before searches carried on by themselves has no lease. Its old server is gone
// once this one has been up a few minutes (Railway stops it as soon as the new one is healthy).
const LEGACY_AFTER_SECONDS = 180;

let running = null; // { id, controller, done }
let stopping = false;
let timer = null;
let scheduleTimer = null;

export function currentJobId() {
  return running?.id || null;
}

/**
 * Atomically takes the next search: the oldest queued one, or one whose server has gone (its lease
 * ran out). Only while no other server is running a search, so a search handed back during a
 * deploy carries on before anything newer starts. Returns the row, plus what the previous server
 * left on it (prev_status, prev_worker, prev_paused, prev_rss_mb).
 */
export async function claimNext({ worker = WORKER_ID, takeLegacy = process.uptime() > LEGACY_AFTER_SECONDS } = {}) {
  return tx(async (db) => {
    const lock = await db.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [CLAIM_LOCK]);
    if (!lock.rows[0].ok) return null;
    const { rows } = await db.query(
      `WITH live AS (
         SELECT 1 FROM scrape_jobs
         WHERE status = 'running' AND heartbeat_at >= NOW() - make_interval(secs => $2) LIMIT 1
       ), next AS (
         SELECT id, status AS prev_status, worker_id AS prev_worker, paused_reason AS prev_paused, worker_rss_mb AS prev_rss_mb
         FROM scrape_jobs
         WHERE NOT EXISTS (SELECT 1 FROM live)
           AND (status = 'queued'
             OR (status = 'running' AND NOT cancel_requested
                 AND (heartbeat_at < NOW() - make_interval(secs => $2) OR (heartbeat_at IS NULL AND $3::boolean))))
         ORDER BY created_at, id
         LIMIT 1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE scrape_jobs j SET
         status = 'running', worker_id = $1, heartbeat_at = NOW(), paused_reason = NULL,
         started_at = COALESCE(j.started_at, NOW()),
         stage = CASE WHEN next.prev_status = 'running' OR next.prev_worker IS NOT NULL THEN 'Carrying on' ELSE 'Starting' END,
         cancel_requested = CASE WHEN next.prev_status = 'queued' AND next.prev_worker IS NULL THEN FALSE ELSE j.cancel_requested END,
         resumes = j.resumes + CASE WHEN next.prev_status = 'running' OR next.prev_worker IS NOT NULL THEN 1 ELSE 0 END
       FROM next WHERE j.id = next.id
       RETURNING j.*, next.prev_status, next.prev_worker, next.prev_paused, next.prev_rss_mb`,
      [worker, LEASE_STALE_SECONDS, takeLegacy],
    );
    return rows[0] || null;
  });
}

// A search cancelled while its server was gone is finished off here rather than carried on.
async function closeAbandonedCancels() {
  await query(
    `UPDATE scrape_jobs SET status = 'cancelled', stage = 'Cancelled', finished_at = NOW(), heartbeat_at = NULL
     WHERE status = 'running' AND cancel_requested AND (heartbeat_at IS NULL OR heartbeat_at < NOW() - make_interval(secs => $1))`,
    [LEASE_STALE_SECONDS],
  );
}

/** What to tell the search log when a search is taken over, or null for a fresh start. */
async function resumeInfo(job) {
  if (job.prev_status !== 'running' && !job.prev_worker) return null;
  const why = describeInterruption(
    { status: job.prev_status, worker: job.prev_worker, paused: job.prev_paused, rssMb: job.prev_rss_mb },
    { me: WORKER_ID, memoryLimitMb: memoryLimitMb() },
  );
  let crashes = job.crashes || 0;
  if (why.crash) crashes = (await one('UPDATE scrape_jobs SET crashes = crashes + 1 WHERE id = $1 RETURNING crashes', [job.id])).crashes;
  return { ...why, crashes };
}

export async function pump() {
  if (running || stopping) return;
  let job;
  try {
    await closeAbandonedCancels();
    await closeExpired();
    job = await claimNext();
  } catch (err) {
    console.error('[jobs] could not read the queue:', err.message);
    return;
  }
  if (!job) return;
  const controller = new AbortController();
  let finish;
  running = { id: job.id, controller, done: new Promise((resolve) => { finish = resolve; }) };
  try {
    const resumed = await resumeInfo(job);
    if (resumed && resumed.crashes > MAX_CRASHES) {
      // Something in this search keeps taking the server down: stop it rather than loop.
      const { n } = await one('SELECT COUNT(*)::int AS n FROM leads WHERE scrape_job_id = $1', [job.id]);
      const error = `The server stopped suddenly ${resumed.crashes} times during this search, so it was stopped to keep the server up. The ${n} lead${n === 1 ? '' : 's'} it found are kept. Try fewer sectors or a smaller target.`;
      await query(
        `UPDATE scrape_jobs SET status = 'failed', stage = 'Stopped after repeated server crashes', error = $2, finished_at = NOW(),
           heartbeat_at = NULL, log = log || $3::jsonb
         WHERE id = $1 AND worker_id = $4`,
        [job.id, error, JSON.stringify([{ t: new Date().toISOString(), level: 'error', msg: error }]), WORKER_ID],
      );
      console.error(`[jobs] scrape #${job.id} stopped: ${error}`);
      await alertSearchFailed(job.id);
      return;
    }
    console.log(resumed ? `[jobs] scrape #${job.id} carried on: ${resumed.message}` : `[jobs] scrape #${job.id} started`);
    const res = await runScrapeJob(job, { signal: controller.signal, resumed });
    console.log(`[jobs] scrape #${job.id} ${res.status}: ${res.qualified} leads`);
    if (res.status === 'failed') await alertSearchFailed(job.id);
  } catch (err) {
    console.error(`[jobs] scrape #${job.id} failed:`, err);
    await query(
      `UPDATE scrape_jobs SET status = 'failed', error = $2, stage = 'Failed', finished_at = NOW(), heartbeat_at = NULL
       WHERE id = $1 AND worker_id = $3`,
      [job.id, err.message, WORKER_ID],
    ).catch(() => {});
    await alertSearchFailed(job.id);
  } finally {
    running = null;
    finish();
    if (job.parent_id) await query('UPDATE scrape_jobs SET last_run_at = NOW() WHERE id = $1', [job.parent_id]).catch(() => {});
    if (!stopping) setImmediate(pump); // next queued job, if any
  }
}

const INSERT_JOB = `INSERT INTO scrape_jobs (verticals, lead_types, areas, keywords, seed_urls, sources, target_count, min_score,
    require_email, strict_hq, schedule, next_run_at, parent_id, refresh_only, origin, deadline_at, log, find_people, status, stage)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb, $18, 'queued', 'Waiting to start')
  RETURNING *`;

// Who started a search (origin), when a nightly one stops (deadlineAt) and its first notes (log) are
// set here and never copied from the fields, which are often another search's row.
function jobParams(fields, { origin = 'manual', deadlineAt = null, log = [] } = {}) {
  return [
    fields.verticals || [], fields.lead_types || [], fields.areas || [], fields.keywords || null,
    fields.seed_urls || [], fields.sources || [], fields.target_count || 50, fields.min_score ?? 40,
    fields.require_email !== false, Boolean(fields.strict_hq), fields.schedule || null,
    fields.schedule ? new Date(Date.now() + SCHEDULE_MS[fields.schedule]) : null, fields.parent_id || null,
    Boolean(fields.refresh_only), origin, deadlineAt, JSON.stringify(log), Boolean(fields.find_people),
  ];
}

/** Queues a search. `origin` is 'manual' (started from the Find page) unless given. */
export async function enqueueJob(fields, opts = {}) {
  const job = await one(INSERT_JOB, jobParams(fields, opts));
  setImmediate(pump);
  return job;
}

// A queued (or handed-back) search, or one whose server has gone, stops straight away. `$p` is the
// query parameter holding LEASE_STALE_SECONDS.
const stopsNow = (p) => `(status = 'queued' OR (status = 'running' AND (heartbeat_at IS NULL OR heartbeat_at < NOW() - make_interval(secs => $${p}))))`;

export async function cancelJob(id) {
  // A search a live server is running stops at its next progress update, on whichever server runs it.
  const STOPS_NOW = stopsNow(2);
  const job = await one(
    `UPDATE scrape_jobs SET cancel_requested = TRUE,
       status = CASE WHEN ${STOPS_NOW} THEN 'cancelled' ELSE status END,
       stage = CASE WHEN ${STOPS_NOW} THEN 'Cancelled' ELSE stage END,
       finished_at = CASE WHEN ${STOPS_NOW} THEN NOW() ELSE finished_at END
     WHERE id = $1 RETURNING *`,
    [id, LEASE_STALE_SECONDS],
  );
  if (running?.id === Number(id)) running.controller.abort();
  return job;
}

const timeZoneOf = (settings) => settings.sending?.timezone || DEFAULT_TZ;

const SEARCH_KIND = { nightly: 'The nightly search', schedule: 'A scheduled re-run' };

/** Emails the owner that a search failed (src/alerts.js): which one, the error, and the leads it kept. */
export async function alertSearchFailed(jobId) {
  try {
    const j = await one(`SELECT id, origin, verticals, error, qualified, finished_at FROM scrape_jobs WHERE id = $1 AND status = 'failed'`, [jobId]);
    if (!j) return null; // handed back or taken over by another server: it hasn't failed
    const timeZone = timeZoneOf(await getSettings());
    const sectors = (j.verticals || []).map((v) => VERTICALS[v]?.label || v).join(', ') || 'every sector';
    const error = String(j.error || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    return raiseAlert('search_failed', {
      title: `Search #${j.id} failed`,
      lines: [
        `${SEARCH_KIND[j.origin] || 'A search'} (#${j.id}, ${sectors}) stopped at ${clockLabel(j.finished_at || new Date(), timeZone)}${error ? ` with this error: ${error}` : '.'}`,
        `It found ${j.qualified} new lead${j.qualified === 1 ? '' : 's'} before it stopped, and they’re kept.`,
        'Press Run again on the Find page to try it again.',
      ],
      path: '/find',
    });
  } catch (err) {
    console.error(`[jobs] couldn’t send the alert for search #${jobId}:`, err.message);
    return null;
  }
}
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * A nightly search still waiting when its night ends (another search ran until then, or the server
 * was down) isn't started, and one handed back by a restarting server, or left by a server that has
 * gone, isn't carried on: it ends here, keeping the leads it found.
 */
export async function closeExpired() {
  const { rows } = await query(
    `SELECT id, worker_id, qualified, deadline_at FROM scrape_jobs WHERE deadline_at <= NOW() AND ${stopsNow(1)}`,
    [LEASE_STALE_SECONDS],
  );
  if (!rows.length) return;
  const timeZone = timeZoneOf(await getSettings());
  for (const j of rows) {
    const at = clockLabel(j.deadline_at, timeZone);
    const started = Boolean(j.worker_id); // a server had taken it on
    const msg = started
      ? `Stopped at ${at}, the end of the night. Tomorrow night’s search carries on with the places not checked yet.`
      : `The night ended at ${at} before this search could start.`;
    const stage = started ? `Stopped at ${at} — ${plural(j.qualified, 'new lead')} (end of the night)` : `Didn’t start before ${at}, the end of the night`;
    // eslint-disable-next-line no-await-in-loop
    await query(
      `UPDATE scrape_jobs SET status = $3, stage = $4, finished_at = NOW(), heartbeat_at = NULL, paused_reason = NULL,
         log = log || $5::jsonb
       WHERE id = $1 AND deadline_at <= NOW() AND ${stopsNow(2)}`,
      [j.id, LEASE_STALE_SECONDS, started ? 'done' : 'cancelled', stage, JSON.stringify([{ t: new Date().toISOString(), level: 'warn', msg }])],
    );
    console.log(`[jobs] nightly search #${j.id}: ${msg}`);
  }
}

// The search a nightly search copies while it has no settings of its own: the most recent one started by
// hand from the Find page (a "Run again" counts), not a nightly search or a daily/weekly re-run.
export const LATEST_MANUAL_SEARCH = `SELECT * FROM scrape_jobs WHERE origin = 'manual' AND parent_id IS NULL
  ORDER BY created_at DESC, id DESC LIMIT 1`;

/**
 * Starts the night's search once its window opens (settings.nightly), which stops at the end of the
 * window: a search with the settings chosen for it on the Find page (nightly.search), or, until any are,
 * a copy of the most recent search started by hand. Once a night, however many servers check (two run
 * for a moment during a deploy) and however often. A server that comes up late in the window starts it
 * then; a night the server is down all through is skipped. Returns the new search, or null.
 */
export async function fireNightly({ now = new Date(), start = true } = {}) {
  const settings = await getSettings();
  const nightly = settings.nightly;
  if (!nightly?.enabled) return null;
  const timeZone = timeZoneOf(settings);
  const w = nightlyWindow(now, { start: nightly.start, end: nightly.end, timeZone });
  if (!w?.open) return null;
  const job = await tx(async (db) => {
    const lock = await db.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [NIGHTLY_LOCK]);
    if (!lock.rows[0].ok) return null; // another server is starting it right now
    const state = (await db.query(`SELECT value FROM settings WHERE key = 'state:nightly'`)).rows[0]?.value;
    if (state?.key === w.key) return null; // tonight's search has been started
    const until = `no limit on the number of leads: it keeps going until ${clockLabel(w.endAt, timeZone)}, or until every place it can reach has been checked.`;
    let src = null;
    let msg;
    if (nightly.search) {
      msg = `Nightly search, with the settings chosen for it on the Find page and ${until}`;
    } else {
      src = (await db.query(LATEST_MANUAL_SEARCH)).rows[0];
      if (!src) return null; // nothing chosen and no search to copy yet
      msg = `Nightly search, with the same settings as your search from ${whenLabel(src.created_at, timeZone)} but ${until}`;
    }
    const fields = nightlyFields(nightly.search || src);
    fields.sources = fields.sources.filter((k) => Object.hasOwn(SOURCES, k)); // a source that's gone would leave it none
    const { rows } = await db.query(INSERT_JOB, jobParams(fields, {
      origin: 'nightly', deadlineAt: w.endAt, log: [{ t: now.toISOString(), level: 'info', msg }],
    }));
    await db.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ('state:nightly', $1::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [JSON.stringify({ key: w.key, job_id: rows[0].id, copied_from: src?.id ?? null })],
    );
    return rows[0];
  });
  if (job) {
    console.log(`[jobs] nightly search #${job.id} queued, until ${clockLabel(w.endAt, timeZone)}`);
    if (start) setImmediate(pump);
  }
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
      await enqueueJob({ ...t, schedule: null, parent_id: t.id }, { origin: 'schedule' });
      console.log(`[jobs] scheduled re-run of scrape #${t.id} queued`);
    }
  } catch (err) {
    console.error('[jobs] schedule check failed:', err.message);
  }
}

// Every minute: daily/weekly re-runs, the nightly search, and nightly searches whose night has ended.
async function scheduleTick() {
  await closeExpired().catch((err) => console.error('[jobs] nightly end check failed:', err.message));
  await fireSchedules();
  await fireNightly().catch((err) => console.error('[jobs] nightly search check failed:', err.message));
}

export async function startJobRunner() {
  // Nothing to clean up after a restart: a search the last server was running is handed back or
  // its lease runs out, and pump() carries it on.
  stopping = false;
  clearInterval(timer);
  clearInterval(scheduleTimer);
  timer = setInterval(pump, 5000);
  scheduleTimer = setInterval(scheduleTick, 60000);
  timer.unref();
  scheduleTimer.unref();
  setImmediate(pump);
  setImmediate(scheduleTick);
}

/**
 * Stops taking searches and hands the running one back, so the next server carries it on at once
 * (reason 'shutdown', or 'crash' after an error). Resolves when it's handed back, or after `waitMs`
 * (its lease then runs out instead).
 */
export async function stopJobRunner({ reason = 'shutdown', waitMs = 15000 } = {}) {
  stopping = true;
  clearInterval(timer);
  clearInterval(scheduleTimer);
  const current = running;
  if (!current) return;
  current.controller.abort(reason);
  const giveUp = new AbortController();
  await Promise.race([current.done, sleep(waitMs, giveUp.signal)]);
  giveUp.abort();
}
