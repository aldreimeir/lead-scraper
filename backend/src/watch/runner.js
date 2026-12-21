// Change tracking: each saved lead's own website read again about once a month (Settings → Data sources), to date
// what makes now a good time to write: a new marketing lead on the team page, job ads for content roles, a new
// collection, store or website, and news about the business (refresh.js). A small loop of its own beside the sender
// and the people finder: one server (an advisory lock), one lead at a time, and it holds back while a search is
// queued or running, the business directory downloads or memory is tight, so it never slows a search.
//
// A visit reads the homepage and the team, about, stockists, careers and news pages it links to (crawlChanges, the
// brand's own site only, public addresses only), keeps a snapshot (snapshot.js) and records what changed since the
// last visit in lead_changes. The lead's "why now" signs and score follow from those, so the suggested first line
// does too. A site that now asks not to be contacted is marked so on the lead, as a search would.
import { query, one, pool } from '../db.js';
import { config } from '../config.js';
import { getSettings } from '../settings.js';
import { crawlChanges } from '../scraper/crawl/site.js';
import { normalizeWebsite } from '../scraper/filters.js';
import { directoryBuilding } from '../scraper/directory.js';
import { timingPoints, timingSignal } from '../scraper/timing.js';
import { isMemoryTight } from '../utils/memory.js';
import { isSuppressed } from '../email/suppress.js';
import { saveWebsitePeople, ownAddress } from '../enrich/contacts.js';
import { markNoSolicit } from '../enrich/runner.js';
import { personForEmail } from '../scraper/crawl/people.js';
import { snapshotFrom, diffSnapshots, pagesChanged, BUSINESS_SIGNS } from './snapshot.js';

export const LOCK_KEY = 72_404; // pg advisory lock: one change check even if two app instances run
export const RECENT_DAYS = 90; // a change older than this is no longer a reason to write now
const FIRST_SPREAD_DAYS = 7; // leads already saved have their first visit spread over a week
const RETRY_DAYS = 7; // a site that couldn't be read is tried again a week later, three times
const MAX_TRIES = 3;
const LEAD_BUDGET_MS = 45_000;
const FILL_EVERY_MS = 10 * 60_000;
// Leads that are never emailed again aren't watched.
export const DONE_STATUSES = ['unsubscribed', 'bounced'];
// "Why now" signs read from the site itself (refresh.js). Dated changes are kept apart from them.
const SITE_SIGNS = new Set(['holding_page', 'not_secure', 'not_mobile', 'old_builder', 'old_copyright', ...BUSINESS_SIGNS]);
const PAGE_SIGNS = new Set(['holding_page', 'not_secure', 'not_mobile', 'old_builder', 'old_copyright']);

const everyDays = (settings) => Math.min(90, Math.max(7, Number(settings?.watch?.every_days) || 30));

/** Why the loop should wait right now, or null. */
async function holdBack() {
  const search = await one(`SELECT id FROM scrape_jobs WHERE status IN ('queued', 'running') LIMIT 1`);
  if (search) return 'search_running';
  if (directoryBuilding()) return 'directory_building';
  if (isMemoryTight()) return 'memory_tight';
  return null;
}

/**
 * Adds the leads that aren't watched yet (new ones from searches and imports), their first visit spread over a
 * week, and lets go of leads that will never be emailed again.
 */
export async function fillWatchList(settings) {
  await query(
    `DELETE FROM site_watch w USING leads l WHERE l.id = w.lead_id AND (l.no_solicit OR l.status = ANY($1::text[])
       OR EXISTS (SELECT 1 FROM suppressions s WHERE s.email IS NOT NULL AND s.email = LOWER(l.email)))`,
    [DONE_STATUSES],
  );
  const { rowCount } = await query(
    `INSERT INTO site_watch (lead_id, next_check_at)
     SELECT l.id, NOW() + random() * make_interval(days => $2::int) FROM leads l
     WHERE (COALESCE(l.website_url, '') <> '' OR COALESCE(l.domain, '') <> '')
       AND NOT l.no_solicit AND l.status <> ALL($1::text[])
       AND NOT EXISTS (SELECT 1 FROM site_watch w WHERE w.lead_id = l.id)
       AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.email IS NOT NULL AND s.email = LOWER(l.email))
     ORDER BY l.id LIMIT 5000
     ON CONFLICT (lead_id) DO NOTHING`,
    [DONE_STATUSES, Math.min(FIRST_SPREAD_DAYS, everyDays(settings))],
  );
  return rowCount;
}

/** The next lead due, held for an hour: a server that stops mid-visit leaves it to be read again then. */
async function claimNext() {
  return one(
    `UPDATE site_watch SET next_check_at = NOW() + INTERVAL '1 hour'
     WHERE lead_id = (SELECT lead_id FROM site_watch WHERE next_check_at <= NOW() ORDER BY next_check_at, lead_id
       LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING *`,
  );
}

const nextVisit = (days) => `NOW() + make_interval(secs => ${Math.round(days * 86400)} * (0.9 + random() * 0.2))`;

/**
 * A lead's "why now" signs, again: the site's own signs (this visit's, when there's one) and the newest change of
 * each kind from the last 90 days, dated. Its score's timing points follow. Returns true when anything changed.
 */
export async function refreshLeadSigns(leadId, { fresh = null, fullRead = false } = {}) {
  const lead = await one('SELECT id, why_now, signals, quality_score FROM leads WHERE id = $1', [leadId]);
  if (!lead) return false;
  const old = (Array.isArray(lead.why_now) ? lead.why_now : []).filter((s) => s && s.key);
  // The site's own signs. This visit's replace those about the website itself; news about the business (new owners,
  // a new name, an anniversary, a new location) is replaced only when the visit read the about or news pages too.
  let site = old.filter((s) => SITE_SIGNS.has(s.key) && !s.seen_at).map(({ seen_at: _s, source: _src, url: _u, ...s }) => s);
  if (Array.isArray(fresh)) {
    const keep = fullRead ? [] : site.filter((s) => !PAGE_SIGNS.has(s.key) && !fresh.some((f) => f.key === s.key));
    site = [...fresh.map((s) => ({ ...s })), ...keep];
  }
  const { rows: changes } = await query(
    `SELECT DISTINCT ON (kind) kind, title, evidence, url, source, seen_at FROM lead_changes
     WHERE lead_id = $1 AND seen_at > NOW() - make_interval(days => $2::int) ORDER BY kind, seen_at DESC, id DESC`,
    [leadId, RECENT_DAYS],
  );
  const byKey = new Map(site.map((s) => [s.key, s]));
  for (const c of changes) {
    const seen = new Date(c.seen_at).toISOString();
    const have = byKey.get(c.kind);
    if (have) Object.assign(have, { seen_at: seen, source: c.source });
    else byKey.set(c.kind, { key: c.kind, label: c.title, ...(c.evidence ? { evidence: c.evidence } : {}), seen_at: seen, source: c.source, ...(c.url ? { url: c.url } : {}) });
  }
  const whyNow = [...byKey.values()];
  const oldPoints = (Array.isArray(lead.signals) ? lead.signals : [])
    .reduce((sum, s) => sum + Number(/^\+(\d+) why now:/.exec(String(s))?.[1] || 0), 0);
  const points = timingPoints(whyNow);
  const signals = (Array.isArray(lead.signals) ? lead.signals : []).filter((s) => !/why now:/.test(String(s))).concat(points.map(timingSignal));
  const score = lead.quality_score == null ? null
    : Math.min(100, Math.max(0, lead.quality_score - oldPoints) + points.reduce((sum, p) => sum + p.points, 0));
  if (JSON.stringify(whyNow) === JSON.stringify(old) && score === lead.quality_score) return false;
  await query(
    'UPDATE leads SET why_now = $2::jsonb, signals = $3::jsonb, quality_score = $4, updated_at = NOW() WHERE id = $1',
    [leadId, JSON.stringify(whyNow), JSON.stringify(signals), score],
  );
  return true;
}

/** Records changes once each: returns how many were new. A change can carry when it happened (`seen_at`, never later than now). */
export async function recordChanges(leadId, changes, { source = 'site' } = {}) {
  let added = 0;
  for (const c of changes) {
    const at = c.seen_at && Date.parse(c.seen_at) < Date.now() ? new Date(c.seen_at).toISOString() : null;
    // eslint-disable-next-line no-await-in-loop
    const { rowCount } = await query(
      `INSERT INTO lead_changes (lead_id, kind, dedupe, title, detail, evidence, url, source, seen_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, COALESCE($9::timestamptz, NOW())) ON CONFLICT (lead_id, kind, dedupe) DO NOTHING`,
      [leadId, c.kind, String(c.key || c.title).slice(0, 300), String(c.title).slice(0, 300), c.detail || null,
        c.evidence ? String(c.evidence).slice(0, 400) : null, c.url ? String(c.url).slice(0, 600) : null, source, at],
    );
    added += rowCount;
  }
  return added;
}

/** One visit: read the site, compare it with the last visit, and record what changed. */
export async function visitLead(row, { signal, settings }) {
  const lead = await one('SELECT * FROM leads WHERE id = $1', [row.lead_id]);
  const site = lead && normalizeWebsite(lead.website_url || (lead.domain ? `https://${lead.domain}/` : ''));
  if (!lead || !site) {
    await query('DELETE FROM site_watch WHERE lead_id = $1', [row.lead_id]);
    return 'gone';
  }
  const budget = AbortSignal.timeout(LEAD_BUDGET_MS);
  const sig = signal ? AbortSignal.any([signal, budget]) : budget;
  const crawl = await crawlChanges(site, { signal: sig, respectRobots: Boolean(settings.scraper?.respect_robots) });
  if (signal?.aborted) {
    // The server is stopping: read it again soon, on whichever server is running then.
    await query(`UPDATE site_watch SET next_check_at = NOW() + INTERVAL '5 minutes' WHERE lead_id = $1`, [lead.id]);
    return 'stopped';
  }
  const days = everyDays(settings);
  if (!crawl.ok) {
    const tries = (row.attempts || 0) + 1;
    await query(
      `UPDATE site_watch SET attempts = $2, error = $3, next_check_at = ${tries >= MAX_TRIES ? nextVisit(days) : nextVisit(RETRY_DAYS)}
       WHERE lead_id = $1`,
      [lead.id, tries, String(crawl.reason || 'unreachable').slice(0, 120)],
    );
    return 'unreachable';
  }
  const snapshot = snapshotFrom(crawl, { company: lead.company });
  const changes = diffSnapshots(row.snapshot, snapshot, { whyNow: crawl.whyNow });
  const added = await recordChanges(lead.id, changes);

  // The people their own site names, kept with the people the finder knows (names, titles and LinkedIn links on
  // their pages, and their own published addresses).
  const domain = lead.domain || crawl.domain;
  const published = [];
  for (const e of crawl.emails) {
    // eslint-disable-next-line no-await-in-loop
    if (ownAddress(e.email, domain) && !(await isSuppressed(e.email))) published.push(e);
  }
  const people = crawl.people.map((p) => {
    const mine = published.find((e) => personForEmail(e.email, [p]));
    return { ...p, email: mine?.email || null, email_source_url: mine?.source_url || null };
  });
  await saveWebsitePeople(lead.id, { domain, people, emails: published });
  await markNoSolicit(lead, crawl.noSolicit);
  const fullRead = ['about', 'news'].some((i) => snapshot.read[i] === 'ok');
  await refreshLeadSigns(lead.id, { fresh: crawl.whyNow, fullRead });
  await query(
    `UPDATE site_watch SET snapshot = $2::jsonb, checked_at = NOW(), attempts = 0, error = NULL, pages_changed = $3,
       next_check_at = ${nextVisit(days)} WHERE lead_id = $1`,
    [lead.id, JSON.stringify(snapshot), row.snapshot ? pagesChanged(row.snapshot, snapshot) : null],
  );
  return added ? `changed ${added}` : 'checked';
}

// ---------------------------------------------------------------------------------------------------------------
// For the dashboard
// ---------------------------------------------------------------------------------------------------------------

/** How the change check stands, for Settings → Data sources. */
export async function watchStatus() {
  return one(
    `SELECT (SELECT COUNT(*)::int FROM site_watch) AS watched,
       (SELECT COUNT(*)::int FROM site_watch WHERE next_check_at <= NOW()) AS due,
       (SELECT COUNT(*)::int FROM site_watch WHERE checked_at > NOW() - INTERVAL '30 days') AS checked_30d,
       (SELECT COUNT(*)::int FROM site_watch WHERE attempts > 0) AS unreachable,
       (SELECT MAX(checked_at) FROM site_watch) AS last_checked_at,
       (SELECT COUNT(*)::int FROM lead_changes WHERE seen_at > NOW() - INTERVAL '30 days') AS changes_30d`,
  );
}

/** The newest changes across all leads. */
export async function recentChanges(limit = 12) {
  const { rows } = await query(
    `SELECT c.id, c.lead_id, l.company, c.kind, c.title, c.source, c.url, c.seen_at FROM lead_changes c
     JOIN leads l ON l.id = c.lead_id ORDER BY c.seen_at DESC, c.id DESC LIMIT $1`,
    [limit],
  );
  return rows;
}

/** One lead's changes and checks, for the lead panel. */
export async function watchFor(leadId) {
  const [w, { rows: changes }] = await Promise.all([
    one('SELECT checked_at, next_check_at, attempts, error, pages_changed FROM site_watch WHERE lead_id = $1', [leadId]),
    query(
      `SELECT id, kind, title, evidence, url, source, seen_at FROM lead_changes WHERE lead_id = $1
       ORDER BY seen_at DESC, id DESC LIMIT 20`,
      [leadId],
    ),
  ]);
  return { ...(w || {}), watched: Boolean(w), changes };
}

/** "Check now" from the lead panel: the lead goes first. Returns false for a lead with no website. */
export async function checkLeadNow(leadId) {
  const lead = await one('SELECT id, website_url, domain FROM leads WHERE id = $1', [leadId]);
  if (!lead || !(lead.website_url || lead.domain)) return false;
  await query(
    `INSERT INTO site_watch (lead_id, next_check_at) VALUES ($1, NOW() - INTERVAL '1 day')
     ON CONFLICT (lead_id) DO UPDATE SET next_check_at = NOW() - INTERVAL '1 day', attempts = 0`,
    [leadId],
  );
  if (timer) setTimeout(tickNow, 500).unref(); // the loop's running on this server: start on it now
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------------------------------------------

let busy = false;
let stopping = false;
let timer = null;
let inflight = null;
let lastFill = 0;
let controller = new AbortController();

/** One turn: a few sites, unless the change check is off or a search, the directory or tight memory says wait. */
export async function watchTick({ maxLeads = 2, wait = true, fill = null } = {}) {
  if (busy || stopping) return 'busy';
  busy = true;
  let client = null;
  let locked = false;
  try {
    const settings = await getSettings({ fresh: true });
    if (!settings.watch?.enabled) return 'off';
    client = await pool.connect().catch(() => null);
    if (!client) return 'no_db';
    locked = (await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY])).rows[0].ok;
    if (!locked) return 'locked';
    if (fill ?? Date.now() - lastFill > FILL_EVERY_MS) {
      await fillWatchList(settings);
      lastFill = Date.now();
    }
    let done = 0;
    while (done < maxLeads && !stopping) {
      // eslint-disable-next-line no-await-in-loop
      const why = wait ? await holdBack() : null;
      if (why) return done ? `checked ${done}` : why;
      // eslint-disable-next-line no-await-in-loop
      const row = await claimNext();
      if (!row) break;
      // eslint-disable-next-line no-await-in-loop
      await visitLead(row, { signal: controller.signal, settings }).catch(async (err) => {
        console.error(`[watch] lead ${row.lead_id}:`, err?.message || err);
        await query(`UPDATE site_watch SET attempts = attempts + 1, error = $2, next_check_at = ${nextVisit(RETRY_DAYS)} WHERE lead_id = $1`,
          [row.lead_id, String(err?.message || err).slice(0, 120)]).catch(() => {});
      });
      done += 1;
    }
    return done ? `checked ${done}` : 'idle';
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    client?.release();
    busy = false;
  }
}

/** Visits every lead that's due now (tests, and nothing else). */
export async function runWatchNow({ maxLeads = 50, wait = false, fill = true } = {}) {
  stopping = false;
  controller = new AbortController();
  return watchTick({ maxLeads, wait, fill });
}

function tickNow() {
  if (inflight || stopping) return;
  inflight = watchTick().catch((err) => console.error('[watch] tick failed:', err?.message || err)).finally(() => { inflight = null; });
}

export function startWatcher({ firstTickMs = 45000 } = {}) {
  stopping = false;
  controller = new AbortController();
  timer = setInterval(tickNow, config.watch.tickMs);
  setTimeout(tickNow, firstTickMs).unref();
}

/** Stops the loop; a site being read is read again a few minutes later. */
export async function stopWatcher({ waitMs = 10000 } = {}) {
  stopping = true;
  clearInterval(timer);
  controller.abort();
  if (!inflight) return;
  let t;
  await Promise.race([inflight, new Promise((resolve) => { t = setTimeout(resolve, waitMs); })]);
  clearTimeout(t);
}
