// The scrape pipeline: discovery tasks feed a priority queue of candidate websites that a
// pool of crawl workers evaluates concurrently, stopping as soon as the target is reached.
import { config } from '../config.js';
import { query } from '../db.js';
import { getSettings } from '../settings.js';
import { planDiscovery } from './discovery.js';
import { mineEditorial } from './sources/editorial.js';
import { resolveWebsite } from './sources/resolve.js';
import { crawlSite } from './crawl/site.js';
import { evaluateCrawl, insertLead, Rejection } from './evaluate.js';
import { saveWebsitePeople } from '../enrich/contacts.js';
import { queueEnrichment } from '../enrich/runner.js';
import { hostOf, rootDomain, normalizeWebsite, isBlockedHost } from './filters.js';
import { REJECT_CACHE_DAYS, rejectStillApplies } from './cache-rules.js';
import { partnerTypesOf } from './partners.js';
import { placesConfigured } from './sources/places.js';
import { loadSuppressions } from '../email/suppress.js';
import { sleep } from '../utils/pool.js';
import { isMemoryTight, rssMb } from '../utils/memory.js';
import { DEFAULT_TZ, clockLabel } from '../jobs/nightly.js';

export const REJECT_LABELS = {
  no_website: 'No website',
  unreachable: 'Website unreachable',
  busy: 'Site busy (backed off)',
  parked: 'Parked / empty site',
  not_a_brand_site: 'Not a brand website',
  mass_market: 'Mass-market / chain',
  off_vertical: 'Different sector',
  off_type: 'Different lead type',
  not_sydney: 'Not in Sydney',
  not_sydney_hq: 'No Sydney head office',
  no_email: 'No public email',
  no_solicit: 'Asks for no unsolicited email',
  suppressed: 'Suppressed / unsubscribed',
  low_score: 'Below minimum score',
  no_refresh_sign: 'No sign it’s due for a refresh',
  no_luxury_clients: 'Names no luxury clients or brands',
  seen_recently: 'Checked recently',
  blocked: 'On your blocked list',
};

// Highest priority first, first-in first-out within a priority. A binary heap, so a search can
// queue thousands of directory places cheaply. `bulk` counts queued directory places separately.
export class PriorityQueue {
  constructor() {
    this.heap = [];
    this.seq = 0;
    this.bulk = 0;
  }

  static #before(a, b) {
    return a.priority > b.priority || (a.priority === b.priority && a.seq < b.seq);
  }

  push(item) {
    const h = this.heap;
    const entry = { ...item, seq: this.seq };
    this.seq += 1;
    if (entry.bulk) this.bulk += 1;
    h.push(entry);
    let i = h.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!PriorityQueue.#before(h[i], h[parent])) break;
      [h[i], h[parent]] = [h[parent], h[i]];
      i = parent;
    }
  }

  shift() {
    const h = this.heap;
    if (!h.length) return undefined;
    const top = h[0];
    const last = h.pop();
    if (h.length) {
      h[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let best = i;
        if (l < h.length && PriorityQueue.#before(h[l], h[best])) best = l;
        if (r < h.length && PriorityQueue.#before(h[r], h[best])) best = r;
        if (best === i) break;
        [h[i], h[best]] = [h[best], h[i]];
        i = best;
      }
    }
    if (top.bulk) this.bulk -= 1;
    return top;
  }

  get size() { return this.heap.length; }
}

/** How long one search may run: the configured limit, longer for big targets (45 min for 500). */
export function jobTimeoutMs(target) {
  return Math.max(config.scraper.jobTimeoutMs, Math.round((15 + target * 0.06) * 60000));
}

const MAX_DIRECTORY_PLACES = 15000;

/**
 * How far a search goes: the number of leads that stops it (`target`), how long it may run
 * (`timeoutMs`, from `now`) and how many directory places it draws from. A search with an end time
 * (`deadline_at`: the nightly search) isn't held to a number of leads: it keeps going until then, or
 * until every place it can reach has been checked. A search carried on after a restart keeps the
 * searching time it had already used (`active_ms`).
 */
export function searchPlan(job, now = Date.now()) {
  const deadline = job.deadline_at ? new Date(job.deadline_at).getTime() : null;
  if (deadline) return { target: Infinity, deadline, timeoutMs: Math.max(0, deadline - now), directoryLimit: MAX_DIRECTORY_PLACES };
  const target = Math.max(1, Math.min(1000, job.target_count || 50));
  return {
    target,
    deadline: null,
    timeoutMs: Math.max(60000, jobTimeoutMs(target) - (Number(job.active_ms) || 0)),
    directoryLimit: Math.min(MAX_DIRECTORY_PLACES, Math.max(1500, target * 25)),
  };
}

function candidatePriority(c, base) {
  let p = Number.isFinite(c.priority) ? c.priority : base;
  if (c.maps?.priceLevel === 'PRICE_LEVEL_VERY_EXPENSIVE') p += 12;
  else if (c.maps?.priceLevel === 'PRICE_LEVEL_EXPENSIVE') p += 8;
  if (c.maps?.rating >= 4.5 && c.maps?.ratingCount >= 30) p += 4;
  if (!c.website) p -= 25; // needs a lookup first
  return p;
}

function crawlFailureReason(r) {
  if (['parked_domain', 'empty_site', 'store_password_protected'].includes(r.reason)) return 'parked';
  if (['not_a_brand_site', 'redirects_to_platform'].includes(r.reason)) return 'not_a_brand_site';
  if (r.reason === 'no_website') return 'no_website';
  // Rate-limited: try again on a later search rather than remembering it as dead.
  if (r.reason === 'host_backoff' || r.status === 429 || r.status === 503) return 'busy';
  return 'unreachable';
}

const MAX_STATS = new Set(['discovered', 'duplicates']);
const MAX_REJECTS = new Set(['seen_recently', 'blocked']);
const MAX_SOURCE_KEYS = new Set(['found', 'new']);

/**
 * The counts of a search carried on after a restart: what it had done before (`base`, from its row)
 * plus what it has done since (`fresh`). Websites checked and rejected for what they are add up. Places
 * found, places already in your leads and places checked recently are found again when the search
 * starts over its discovery, so those take the larger of the two rather than counting twice. Leads
 * are counted from the leads the search saved (fresh.stats.qualified starts at that number).
 */
export function mergeResumedStats(base, fresh) {
  if (!base) return fresh;
  const rejectStats = { ...base.rejectStats };
  for (const [k, v] of Object.entries(fresh.rejectStats)) {
    rejectStats[k] = MAX_REJECTS.has(k) ? Math.max(rejectStats[k] || 0, v) : (rejectStats[k] || 0) + v;
  }
  const sourceStats = {};
  for (const src of new Set([...Object.keys(base.sourceStats), ...Object.keys(fresh.sourceStats)])) {
    const b = base.sourceStats[src] || {};
    const f = fresh.sourceStats[src] || {};
    sourceStats[src] = {};
    for (const key of new Set([...Object.keys(b), ...Object.keys(f)])) {
      sourceStats[src][key] = MAX_SOURCE_KEYS.has(key) ? Math.max(b[key] || 0, f[key] || 0) : (b[key] || 0) + (f[key] || 0);
    }
  }
  const stats = {};
  for (const key of new Set([...Object.keys(base.stats), ...Object.keys(fresh.stats)])) {
    const b = base.stats[key] || 0;
    const f = fresh.stats[key] || 0;
    if (key === 'qualified') stats[key] = f;
    else if (key !== 'rejected') stats[key] = MAX_STATS.has(key) ? Math.max(b, f) : b + f;
  }
  stats.rejected = Object.values(rejectStats).reduce((sum, v) => sum + v, 0);
  return { stats, rejectStats, sourceStats };
}

/**
 * Runs one scrape job to completion. `job` is a scrape_jobs row. Progress is written to the
 * row every ~1.5s so the UI can poll it, together with the lease that says this server runs it.
 * `resumed` ({ message }) carries on a search a restart interrupted, from where it stopped.
 * A `signal` aborted with the reason 'shutdown' or 'crash' hands the search back (queued) for
 * the next server to carry on.
 */
export async function runScrapeJob(job, { signal, resumed = null } = {}) {
  const settings = await getSettings();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort(); // the server began stopping before the search got going
  const runStart = Date.now();
  // A nightly search runs until the end of the night (deadline_at), with no limit on its leads.
  const plan = searchPlan(job, runStart);
  const { target, deadline } = plan;
  const deadlineAt = deadline && clockLabel(deadline, settings.sending?.timezone || DEFAULT_TZ);
  const limitMs = jobTimeoutMs(Math.max(1, Math.min(1000, job.target_count || 50)));
  const usedMs = Number(job.active_ms) || 0;
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; abort(); }, plan.timeoutMs);
  const sig = controller.signal;

  const stats = {
    discovered: 0, crawled: 0, qualified: 0, emails_found: 0, rejected: 0, duplicates: 0,
  };
  const sourceStats = {};
  const rejectStats = {};
  const log = Array.isArray(job.log) ? [...job.log] : [];
  let stage = resumed ? 'Carrying on' : 'Planning searches';
  let dirty = true;

  // Carrying on after a restart: what the search had done is kept, and the websites it had already
  // dealt with (its leads, and the sites it turned down) aren't checked or counted again.
  const base = resumed ? {
    stats: {
      discovered: job.discovered || 0, crawled: job.crawled || 0, qualified: 0, emails_found: job.emails_found || 0,
      rejected: job.rejected || 0, duplicates: job.duplicates || 0,
    },
    rejectStats: job.reject_stats || {},
    sourceStats: job.source_stats || {},
  } : null;
  const own = new Set();
  if (resumed) {
    const [mine, saved] = await Promise.all([
      query(
        `SELECT domain FROM leads WHERE scrape_job_id = $1 AND domain IS NOT NULL
         UNION SELECT domain FROM domain_cache WHERE crawled_at >= $2`,
        [job.id, job.started_at || new Date()],
      ),
      query('SELECT COUNT(*)::int AS n FROM leads WHERE scrape_job_id = $1', [job.id]),
    ]);
    for (const r of mine.rows) own.add(r.domain);
    stats.qualified = saved.rows[0].n;
    stats.discovered = own.size;
  }

  // Keeps every success/warning; rejections ("skip") are trimmed first when the log grows.
  const note = (level, msg) => {
    log.push({ t: new Date().toISOString(), level, msg: String(msg).slice(0, 300) });
    if (log.length > 400) {
      const i = log.findIndex((e) => e.level === 'skip');
      log.splice(i >= 0 ? i : 0, 1);
    }
    dirty = true;
  };
  const bumpSource = (source, key, n = 1) => {
    sourceStats[source] = sourceStats[source] || { found: 0, new: 0, checked: 0, qualified: 0, errors: 0 };
    sourceStats[source][key] += n;
    dirty = true;
  };
  const reject = (reason) => {
    rejectStats[reason] = (rejectStats[reason] || 0) + 1;
    stats.rejected += 1;
    dirty = true;
  };

  const soFar = deadline ? `${stats.qualified} lead${stats.qualified === 1 ? '' : 's'}` : `${stats.qualified} of ${target} leads`;
  if (resumed) note('warn', `${resumed.message} Carrying on from where it stopped: ${soFar} found so far.`);

  // Progress is saved every ~1.5s, renewing the lease (heartbeat_at). Only while this server still
  // holds the search: if another one has taken it over, this one stops quietly.
  const owner = job.worker_id ?? null;
  let leaseLost = false;
  const flush = async (final = {}) => {
    const sets = { worker_rss_mb: rssMb(), active_ms: usedMs + (Date.now() - runStart) };
    if (dirty || Object.keys(final).length) {
      dirty = false;
      const m = mergeResumedStats(base, { stats, rejectStats, sourceStats });
      Object.assign(sets, {
        stage, ...m.stats, source_stats: JSON.stringify(m.sourceStats), reject_stats: JSON.stringify(m.rejectStats), log: JSON.stringify(log),
      }, final);
    }
    const keys = Object.keys(sets);
    const heartbeat = 'heartbeat_at' in sets ? '' : ', heartbeat_at = NOW()';
    const res = await query(
      `UPDATE scrape_jobs SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}${heartbeat}
       WHERE id = $1 AND worker_id IS NOT DISTINCT FROM $2 RETURNING cancel_requested`,
      [job.id, owner, ...keys.map((k) => sets[k])],
    ).catch((err) => { console.error('[scrape] progress update failed:', err.message); return null; });
    if (res && !res.rowCount && !leaseLost) {
      leaseLost = true;
      console.warn(`[scrape] #${job.id} is being run by another server now; this one stops here`);
      abort();
    }
    return res;
  };
  let flushing = false;
  const flusher = setInterval(async () => {
    if (flushing) return;
    flushing = true;
    try {
      const res = await flush();
      // Cancellation requested from the UI, on whichever server runs the search.
      if (res?.rows[0]?.cancel_requested && !sig.aborted) { note('warn', 'Cancelled'); abort(); }
    } finally {
      flushing = false;
    }
  }, 1500);

  // ---- Existing state: leads we already have, suppressed addresses, recently rejected domains.
  const [existingRows, cacheRows, suppressions] = await Promise.all([
    query('SELECT domain, LOWER(email) AS email FROM leads'),
    query(`SELECT domain, reason, data, crawled_at FROM domain_cache WHERE outcome = 'rejected' AND crawled_at > NOW() - INTERVAL '90 days'`),
    loadSuppressions(),
  ]);
  const existingDomains = new Set(existingRows.rows.map((r) => r.domain).filter(Boolean));
  const existingEmails = new Set(existingRows.rows.map((r) => r.email).filter(Boolean));
  // Websites rejected recently for a reason that still applies to this search are skipped.
  const recentRejects = new Map();
  for (const r of cacheRows.rows) {
    if (rejectStillApplies(r, job)) recentRejects.set(r.domain, r.reason);
  }
  const blocked = settings.scraper?.blocked_domains || [];

  const queue = new PriorityQueue();
  const claimed = new Set(); // root domains seen in this job
  const namedSeen = new Set();
  // Agencies and distributors are judged as such only by a search that picks them (partners.js); distributors named
  // on brands' own pages are followed only by a search that asks for distributors.
  const partnerTypes = partnerTypesOf(job);
  const wantsDistributors = partnerTypes.includes('distributor');
  const directorySkipped = {};

  // Why a website would be skipped before crawling, or null.
  const skipReason = (root, { manual = false } = {}) => {
    if (own.has(root)) return 'own';
    if (claimed.has(root)) return 'queued';
    if (isBlockedHost(root, blocked)) return 'blocked';
    if (existingDomains.has(root)) return 'duplicate';
    if (!manual && recentRejects.has(root)) return 'seen_recently';
    return null;
  };

  const enqueue = (c, basePriority) => {
    if (sig.aborted) return;
    if (!c.website) {
      const key = String(c.name || '').toLowerCase();
      if (!key || namedSeen.has(key)) return;
      namedSeen.add(key);
      queue.push({ ...c, priority: candidatePriority(c, basePriority) });
      stats.discovered += 1;
      bumpSource(c.source, 'found');
      return;
    }
    const website = normalizeWebsite(c.website);
    const host = website && hostOf(website);
    if (!host) return;
    const root = rootDomain(host);
    if (own.has(root)) return; // dealt with before a restart
    bumpSource(c.source, 'found');
    if (claimed.has(root)) return;
    claimed.add(root);
    stats.discovered += 1;
    if (isBlockedHost(host, blocked)) { reject('blocked'); return; }
    if (existingDomains.has(root)) { stats.duplicates += 1; return; }
    // Websites you add by hand are always checked again.
    if (c.source !== 'manual' && recentRejects.has(root)) { reject('seen_recently'); return; }
    bumpSource(c.source, 'new');
    queue.push({ ...c, website, priority: candidatePriority(c, basePriority) });
  };

  const { tasks, sources, verticals } = planDiscovery(job, {
    exclude: (root) => skipReason(root),
    log: (msg) => note('info', msg),
    onSkipped: (skipped) => {
      for (const [k, v] of Object.entries(skipped)) directorySkipped[k] = (directorySkipped[k] || 0) + v;
    },
    limit: plan.directoryLimit,
  });
  const goal = deadline ? `as many leads as it can find until ${deadlineAt}` : `target ${target} leads`;
  if (!resumed) note('info', `Searching ${verticals.length} sector${verticals.length > 1 ? 's' : ''} with ${sources.join(', ') || 'no sources'} — ${goal}`);
  if (!tasks.length) note('warn', 'No discovery sources are available. Add an API key or enable OpenStreetMap/editorial sources.');

  let inserting = 0;
  const done = () => stats.qualified >= target || sig.aborted;
  const minedArticles = new Set();
  let discoveryFinished = false;

  // ---- Discovery: up to 3 tasks at a time, pausing while the crawl queue is full.
  const discovery = (async () => {
    const pending = [...tasks];
    const runTask = async (t) => {
      try {
        const res = await t.run(sig);
        if (res?.error) {
          bumpSource(t.source, 'errors');
          note('warn', res.error);
          if (res.blocked) pending.splice(0, pending.length, ...pending.filter((x) => x.source !== t.source));
        }
        for (const c of res?.candidates || []) enqueue(c, t.priority);
        for (const n of res?.named || []) enqueue({ ...n, source: 'editorial', website: null }, 55);
        const fresh = (res?.articles || []).filter((u) => !minedArticles.has(u)).slice(0, 4);
        if (fresh.length) {
          fresh.forEach((u) => minedArticles.add(u));
          pending.unshift({
            source: 'editorial',
            label: `Listicles from ${t.label}`,
            priority: 68,
            run: (s) => mineEditorial({ articles: fresh, signal: s, extra: { vertical: res?.candidates?.[0]?.vertical } }),
          });
        }
      } catch (err) {
        bumpSource(t.source, 'errors');
        note('warn', `${t.label}: ${err.message}`);
      }
    };
    const runners = Array.from({ length: 3 }, async () => {
      while (pending.length && !done()) {
        // Pause searching while plenty of work is queued (directory places don't count: they're a reserve).
        while (queue.size - queue.bulk > config.scraper.concurrency * 8 && !done()) {
          // eslint-disable-next-line no-await-in-loop
          await sleep(250, sig);
        }
        const t = pending.shift();
        if (!t) break;
        stage = `Searching — ${t.label}`;
        // eslint-disable-next-line no-await-in-loop
        await runTask(t);
      }
    });
    await Promise.all(runners);
    discoveryFinished = true;
  })();

  // ---- Crawl workers
  const evalOpts = {
    job,
    suppressed: (email) => suppressions.has(email) || existingEmails.has(String(email).toLowerCase()),
    skipNoSolicit: true, // a "no unsolicited email" notice means no consent (Spam Act): never a lead
    checkMx: true,
  };

  const processCandidate = async (c) => {
    let candidate = c;
    if (!candidate.website) {
      const res = await resolveWebsite(candidate.name, { address: candidate.address, signal: sig, fashion: candidate.vertical === 'fashion' });
      if (!res?.website) { reject('no_website'); return; }
      const root = rootDomain(hostOf(res.website));
      if (own.has(root) || claimed.has(root)) return;
      claimed.add(root);
      if (existingDomains.has(root)) { stats.duplicates += 1; return; }
      if (recentRejects.has(root)) { reject('seen_recently'); return; }
      candidate = { ...candidate, website: res.website, maps: candidate.maps || res.maps || null };
    }

    const crawl = await crawlSite(candidate.website, {
      signal: sig, respectRobots: settings.scraper?.respect_robots, partnerHint: candidate.leadTypeHint || null, partnerTypes,
    });
    if (sig.aborted && !crawl.ok) return;
    stats.crawled += 1;
    bumpSource(candidate.source, 'checked');
    const cacheReject = (domain, reason, detail, data = null) => {
      if (!domain || !REJECT_CACHE_DAYS[reason]) return;
      query(
        `INSERT INTO domain_cache (domain, outcome, reason, data, crawled_at) VALUES ($1, 'rejected', $2, $3, NOW())
         ON CONFLICT (domain) DO UPDATE SET outcome = 'rejected', reason = EXCLUDED.reason, data = EXCLUDED.data, crawled_at = NOW()`,
        [domain, reason, JSON.stringify({ detail, ...(data || {}) })],
      ).catch(() => {});
    };

    if (!crawl.ok) {
      const reason = crawlFailureReason(crawl);
      reject(reason);
      cacheReject(rootDomain(hostOf(candidate.website)), reason, crawl.reason);
      return;
    }
    const root = rootDomain(crawl.domain);
    if (root !== rootDomain(hostOf(candidate.website))) {
      // Redirected to another domain (e.g. brand.com.au -> brand.com): dedupe on the real one.
      if (own.has(root)) return;
      if (existingDomains.has(root) || claimed.has(root)) { stats.duplicates += 1; return; }
      claimed.add(root);
    }
    if (crawl.emails.length) stats.emails_found += 1;
    // "Distributed in Australia by …" on a brand's own pages: a distributor to check, when the search asks for them.
    if (wantsDistributors) {
      for (const d of crawl.distributors || []) {
        enqueue({ name: d.name, website: d.website, source: 'distributor_line', sourceUrl: d.source_url, vertical: null, leadTypeHint: 'distributor' }, 66);
      }
    }

    let lead;
    try {
      lead = await evaluateCrawl(candidate, crawl, evalOpts);
    } catch (err) {
      if (!(err instanceof Rejection)) throw err;
      reject(err.reason);
      cacheReject(root, err.reason, err.detail, err.data);
      note('skip', `✗ ${crawl.name || root} — ${REJECT_LABELS[err.reason] || err.reason}${err.detail ? ` (${err.detail})` : ''}`);
      return;
    }
    // Reserve a slot first so parallel workers can't overshoot the target.
    if (done() || stats.qualified + inserting >= target) return;
    if (lead.email && existingEmails.has(lead.email.toLowerCase())) { stats.duplicates += 1; return; }
    lead.scrape_job_id = job.id;
    inserting += 1;
    let id;
    try {
      id = await insertLead({ query }, lead);
    } finally {
      inserting -= 1;
    }
    if (!id) { stats.duplicates += 1; return; }
    existingDomains.add(root);
    if (lead.email) existingEmails.add(lead.email.toLowerCase());
    // Everyone the site names, with their LinkedIn links from its own pages ("Also find people" looks further,
    // once the search is over: src/enrich/runner.js).
    await saveWebsitePeople(id, { ...crawl, domain: lead.domain || crawl.domain }).catch((err) => note('warn', `People at ${lead.company} not saved: ${err.message}`));
    if (job.find_people) await queueEnrichment([id], { requestedBy: 'search' }).catch(() => {});
    stats.qualified += 1;
    bumpSource(candidate.source, 'qualified');
    note('ok', `✓ ${lead.company} — ${lead.email || 'contact form'} · ${lead.suburb || 'Sydney'} · score ${lead.quality_score}`);
  };

  let active = 0;
  let slowedForMemory = false;
  const workers = Array.from({ length: config.scraper.concurrency }, async () => {
    while (!done()) {
      // Close to the memory limit: check fewer websites at once rather than let the server run out.
      if (active >= 2 && isMemoryTight()) {
        if (!slowedForMemory) {
          slowedForMemory = true;
          note('warn', 'Memory is running low, so this search is checking fewer websites at once to keep the server up.');
        }
        // eslint-disable-next-line no-await-in-loop
        await sleep(400, sig);
        continue;
      }
      const c = queue.shift();
      if (!c) {
        if (discoveryFinished) break; // only discovery adds work
        // eslint-disable-next-line no-await-in-loop
        await sleep(150, sig);
        continue;
      }
      if (discoveryFinished) stage = `Checking websites — ${queue.size} left in queue`;
      active += 1;
      try {
        // eslint-disable-next-line no-await-in-loop
        await processCandidate(c);
      } catch (err) {
        note('error', `${c.website || c.name}: ${err.message}`);
      } finally {
        active -= 1;
      }
    }
  });

  let finalStatus = 'done';
  let error = null;
  try {
    await Promise.all(workers);
  } catch (err) {
    finalStatus = 'failed';
    error = err.message;
    note('error', err.message);
  } finally {
    clearInterval(flusher);
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
  controller.abort(); // stop discovery requests still in flight (target reached / time limit)
  // A stopping server doesn't wait long for discovery (it may be waiting on the directory download).
  const stopping = signal?.aborted && ['shutdown', 'crash'].includes(signal.reason);
  if (stopping) await Promise.race([discovery.catch(() => {}), sleep(2000)]);
  else await discovery.catch(() => {});
  // Another server has taken this search over (this one stopped renewing its lease): leave it be.
  if (leaseLost) return { status: 'lost', ...stats };

  const cancelled = (await query('SELECT cancel_requested FROM scrape_jobs WHERE id = $1', [job.id])).rows[0]?.cancel_requested;
  // The server is stopping: hand the search back so the next server carries it on at once.
  const handoff = !cancelled && stopping ? signal.reason : null;
  if (handoff) {
    note('warn', handoff === 'crash'
      ? 'The server hit an error and is restarting. This search will carry on from here by itself.'
      : 'The server is restarting (a new version, or Railway restarting it). This search will carry on from here by itself.');
    stage = 'Paused while the server restarts. It carries on by itself.';
    await flush({ status: 'queued', paused_reason: handoff, heartbeat_at: null });
    return { status: 'paused', ...stats };
  }
  if (cancelled) finalStatus = 'cancelled';
  else if (timedOut && deadline) note('warn', `Stopped at ${deadlineAt}, the end of the night. Tomorrow night’s search carries on with the places not checked yet.`);
  else if (timedOut) note('warn', `Stopped at the ${Math.round(limitMs / 60000)}-minute limit for one search. Run it again to carry on from here.`);
  const reached = stats.qualified >= target;
  let summary;
  if (reached) summary = `Done — found ${stats.qualified} new Sydney leads`;
  else if (timedOut && deadline) summary = `Stopped at ${deadlineAt} — ${stats.qualified} new lead${stats.qualified === 1 ? '' : 's'} (end of the night)`;
  else if (timedOut) summary = `Stopped — ${stats.qualified} new lead${stats.qualified === 1 ? '' : 's'} (time limit)`;
  else summary = `Finished — ${stats.qualified} new lead${stats.qualified === 1 ? '' : 's'} (no more places to check)`;
  if (finalStatus === 'done' && !reached && !timedOut) {
    const known = (directorySkipped.duplicate || 0) + stats.duplicates;
    const recent = (directorySkipped.seen_recently || 0) + (rejectStats.seen_recently || 0);
    const tips = ['add more sectors or areas', 'lower the minimum score'];
    if (job.refresh_only) tips.unshift('turn off “Only brands due for a refresh”');
    if (job.require_email !== false) tips.push('allow leads with only a contact form');
    if (!placesConfigured()) tips.push('add a Google Maps key in Settings → Data sources');
    const noSign = rejectStats.no_refresh_sign || 0;
    const skippedGood = job.refresh_only && noSign ? ` ${noSign} good lead${noSign === 1 ? '' : 's'} had no sign of being due for a refresh.` : '';
    note('warn', `Every place this search can reach has been checked: ${known} are already in your leads and ${recent} were checked recently.${skippedGood} For more, ${tips.join(', ')}.`);
  }
  if (finalStatus === 'done') note('info', summary);
  stage = finalStatus === 'done' ? summary : (finalStatus === 'cancelled' ? 'Cancelled' : 'Failed');
  await flush({ status: finalStatus, error, finished_at: new Date().toISOString() });
  return { status: finalStatus, ...stats };
}
