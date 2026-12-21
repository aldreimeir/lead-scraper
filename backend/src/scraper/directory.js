// The Sydney business directory: every Greater Sydney place with a website in Overture Maps' open
// data, filtered to Human Studios' sectors and stored in Postgres (place_index). Each search draws
// the places it hasn't tried yet, best first, so repeat searches keep finding new brands.
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { query, one, tx } from '../db.js';
import { getState, setState } from '../settings.js';
import { latestRelease } from './sources/overture.js';
import { AREAS, areaKeys, inBbox, GREATER_SYDNEY_BBOX } from './sydney.js';
import { VERTICALS } from './taxonomy.js';
import { isLuxuryHouse } from './filters.js';
import { MAP_VERSION } from './places-map.js';
import { PARTNER_TYPES } from './partners.js';

const STATE_KEY = 'place_index';
// After a failed download: retry a missing directory on the next search two minutes later (a
// network blip shouldn't cost a search its main source), and a background refresh after 15 minutes.
const RETRY_MISSING_AFTER_MS = 2 * 60 * 1000;
const RETRY_REFRESH_AFTER_MS = 15 * 60 * 1000;
// How often an idle server checks whether the directory is due for a refresh.
const IDLE_CHECK_MS = 2 * 60 * 60 * 1000;
let building = null; // the build in progress (one at a time)
/** True while the directory downloads (about 250 MB for a few seconds): other heavy work waits for it. */
export const directoryBuilding = () => Boolean(building);

export async function directoryStatus() {
  const [state, count] = await Promise.all([
    getState(STATE_KEY, null),
    query('SELECT COUNT(*)::int AS n FROM place_index').then((r) => r.rows[0].n).catch(() => 0),
  ]);
  return {
    enabled: !config.sources.directoryDisabled,
    count,
    release: state?.release || null,
    builtAt: state?.built_at || null,
    checkedAt: state?.checked_at || null,
    building: Boolean(building),
    error: state?.error || null,
    failedAt: state?.failed_at || null,
    // Built with the current category map? (Older directories lack the newer sectors.)
    current: (state?.map_version || 1) === MAP_VERSION,
  };
}

async function writeIndex(records) {
  await tx(async (db) => {
    await db.query('DELETE FROM place_index');
    for (let i = 0; i < records.length; i += 1000) {
      // eslint-disable-next-line no-await-in-loop
      await db.query(
        `INSERT INTO place_index (domain, place_id, name, website, category, label, verticals, weight, chain, locations, lat, lng, address, suburb, postcode, confidence)
         SELECT domain, place_id, name, website, category, label, verticals, weight, chain, locations, lat, lng, address, suburb, postcode, confidence
         FROM jsonb_to_recordset($1::jsonb) AS r(domain TEXT, place_id TEXT, name TEXT, website TEXT, category TEXT, label TEXT, verticals TEXT[],
           weight REAL, chain BOOLEAN, locations INTEGER, lat DOUBLE PRECISION, lng DOUBLE PRECISION, address TEXT, suburb TEXT, postcode TEXT, confidence REAL)
         ON CONFLICT (domain) DO NOTHING`,
        [JSON.stringify(records.slice(i, i + 1000))],
      );
    }
  });
}

/**
 * Reads a release in a short-lived child process with a small heap (peaks around 250 MB for about
 * ten seconds, then all of it is given back), so the download can never starve or crash the web
 * server. Resolves { records, places, bytes }.
 */
function readInChild({ base, release, timeoutMs = 10 * 60 * 1000 }) {
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(new URL('./directory-worker.js', import.meta.url)), [base, release, JSON.stringify(GREATER_SYDNEY_BBOX)], {
      execArgv: ['--max-old-space-size=128'],
      serialization: 'advanced',
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    child.unref();
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(reject, new Error('the download took too long'));
    }, timeoutMs);
    child.once('message', (m) => (m?.ok ? finish(resolve, m) : finish(reject, new Error(m?.error || 'download failed'))));
    child.once('error', (err) => finish(reject, err));
    child.once('exit', (code, signal) => finish(reject, new Error(
      signal === 'SIGABRT' || code === 134 ? 'ran out of memory reading the map data' : `the download stopped (${signal || `exit ${code}`})`,
    )));
  });
}

/** Downloads the Sydney part of a release and replaces the index. Keeps the old index on failure. */
async function build({ release: wanted = null, log = () => {} } = {}) {
  const started = Date.now();
  const base = config.sources.overtureBase;
  const release = wanted || config.sources.overtureRelease || await latestRelease(base);
  log(`Downloading the Sydney business directory (Overture Maps ${release}, first search only, under a minute)`);
  const { records, places, bytes } = await readInChild({ base, release });
  // A release that yields far fewer places than the current directory is probably incomplete.
  const current = await query('SELECT COUNT(*)::int AS n FROM place_index').then((r) => r.rows[0].n).catch(() => 0);
  if (!records.length || records.length < current * 0.5) {
    throw new Error(`release ${release} has only ${records.length} usable Sydney places (the current directory has ${current}); keeping the current one`);
  }
  await writeIndex(records);
  const state = {
    release, built_at: new Date().toISOString(), checked_at: new Date().toISOString(), count: records.length,
    places, bytes, ms: Date.now() - started, error: null, failed_at: null, map_version: MAP_VERSION,
  };
  await setState(STATE_KEY, state);
  log(`Sydney business directory ready: ${records.length} websites from ${places} places (${Math.round(bytes / 1e6)} MB, ${Math.round(state.ms / 1000)}s)`);
  return state;
}

function startBuild(opts = {}) {
  if (!building) {
    building = build(opts)
      .catch(async (err) => {
        const prev = await getState(STATE_KEY, {}).catch(() => ({}));
        await setState(STATE_KEY, { ...(prev || {}), error: err.message, failed_at: new Date().toISOString() }).catch(() => {});
        throw err;
      })
      .finally(() => { building = null; });
  }
  return building;
}

/** Checks for a newer release and rebuilds if there is one. Never throws. */
async function refreshIfNewer(state, log) {
  try {
    const latest = config.sources.overtureRelease || await latestRelease(config.sources.overtureBase);
    if (latest !== state?.release) {
      await startBuild({ release: latest, log });
    } else {
      await setState(STATE_KEY, { ...state, checked_at: new Date().toISOString() });
    }
  } catch (err) {
    console.error('[directory] refresh failed:', err.message);
  }
}

/**
 * Makes sure the directory is ready. With `wait`, a missing directory is built now (about a
 * minute, once). An outdated one is still used as it is: refreshes happen while no search runs
 * (refreshWhenIdle), so a download never competes with a search for memory.
 * Returns { ready, count, release, error }.
 */
export async function ensureDirectory({ wait = true, log = (m) => console.log(`[directory] ${m}`) } = {}) {
  if (config.sources.directoryDisabled) return { ready: false, count: 0, error: 'switched off (DIRECTORY_DISABLED)' };
  const status = await directoryStatus();
  if (status.count > 0 && !status.current) return updateDirectory(status, { wait, log });
  if (status.count > 0) {
    return { ready: true, count: status.count, release: status.release, error: null };
  }
  if (status.failedAt && Date.now() - new Date(status.failedAt).getTime() < RETRY_MISSING_AFTER_MS && !building) {
    return { ready: false, count: 0, error: status.error || 'download failed' };
  }
  const joining = Boolean(building); // e.g. the download the server starts on its own
  const pending = startBuild({ log });
  if (!wait) {
    pending.catch((err) => console.error('[directory] build failed:', err.message));
    return { ready: false, count: 0, error: null, building: true };
  }
  if (joining) log('Waiting for the Sydney business directory to finish downloading (first search only, under a minute)');
  try {
    const s = await pending;
    return { ready: true, count: s.count, release: s.release, error: null };
  } catch (err) {
    return { ready: false, count: 0, error: err.message };
  }
}

/**
 * A directory built before the sectors changed (an older MAP_VERSION) is rebuilt once, so new
 * sectors have places straight away. The old one stays in use until the new one is ready, and
 * if the rebuild fails (it's retried after 15 minutes).
 */
async function updateDirectory(status, { wait, log }) {
  const old = { ready: true, count: status.count, release: status.release, error: null };
  if (!building && status.failedAt && Date.now() - new Date(status.failedAt).getTime() < RETRY_REFRESH_AFTER_MS) return old;
  const joining = Boolean(building);
  const pending = startBuild({ log });
  if (!wait) {
    pending.catch((err) => console.error('[directory] update failed:', err.message));
    return { ...old, building: true };
  }
  log(joining
    ? 'Waiting for the Sydney business directory to finish updating (once, under a minute)'
    : 'Updating the Sydney business directory with the new sectors (once, under a minute)');
  try {
    const s = await pending;
    return { ready: true, count: s.count, release: s.release, error: null };
  } catch (err) {
    log(`Couldn't update the business directory (${err.message}); using the current one`);
    return old;
  }
}

/** Downloads the newest release again now, in the background (Settings → Data sources). */
export function rebuildDirectory() {
  if (config.sources.directoryDisabled) return false;
  startBuild({}).catch((err) => console.error('[directory] rebuild failed:', err.message));
  return true;
}

/**
 * Builds the directory if it's missing, or refreshes it when it's due (directoryRefreshDays since
 * the last check) and Overture has a newer release, but only while no search is queued or running:
 * the download takes about 250 MB for a few seconds, which small plans (Railway's Trial has about
 * 0.5 GB) shouldn't have to find in the middle of a search. Returns what it did.
 */
export async function refreshWhenIdle({ log = (m) => console.log(`[directory] ${m}`) } = {}) {
  if (config.sources.directoryDisabled) return 'disabled';
  if (building) return 'building';
  const busy = await one(`SELECT id FROM scrape_jobs WHERE status IN ('queued', 'running') LIMIT 1`);
  if (busy) return 'search_running';
  const status = await directoryStatus();
  if (!status.count) {
    await ensureDirectory({ wait: true, log });
    return 'built';
  }
  if (!status.current) {
    await ensureDirectory({ wait: true, log });
    return (await directoryStatus()).current ? 'updated' : 'update_failed';
  }
  const checked = new Date(status.checkedAt || status.builtAt || 0).getTime();
  if (Date.now() - checked < config.sources.directoryRefreshDays * 86400000) return 'fresh';
  if (status.failedAt && Date.now() - new Date(status.failedAt).getTime() < RETRY_REFRESH_AFTER_MS) return 'recently_failed';
  await refreshIfNewer(await getState(STATE_KEY, null), log);
  return 'checked';
}

/** Downloads the directory soon after the server starts, then keeps it fresh while the server is idle. */
export function warmDirectory() {
  if (config.sources.directoryDisabled) return;
  const run = () => refreshWhenIdle().catch((err) => console.error('[directory] refresh check failed:', err.message));
  setTimeout(run, 15000).unref();
  setInterval(run, IDLE_CHECK_MS).unref();
}

const CONCEPT_CATEGORIES = new Set(['fashion_boutique', 'gift_shop', 'home_goods_store', 'home_decor_store', 'shopping', 'pop_up_store', 'cosmetics_and_fragrance_store']);

function keywordList(job) {
  return String(job.keywords || '').split(/[,\n]/).map((s) => s.trim().toLowerCase()).filter((s) => s.length >= 3);
}

/**
 * Directory places for a search, best first, interleaved across its sectors so every sector gets
 * early coverage. `exclude(domain)` returns a reason ('duplicate', 'seen_recently', ...) for places
 * to leave out. Returns { candidates, skipped: { reason: n }, total }.
 */
export async function directoryCandidates(job, { exclude = () => null, limit = 12000 } = {}) {
  const sectors = (job.verticals?.length ? job.verticals : Object.keys(VERTICALS)).filter((v) => VERTICALS[v]);
  const areas = areaKeys(job.areas);
  const boxes = areas.includes('all') ? null : areas.map((a) => AREAS[a].bbox);
  const types = job.lead_types || [];
  // Agencies and distributors are filed under their lead type rather than a sector: only a search that picks them
  // gets them, and one that picks only them gets no brands.
  const partners = PARTNER_TYPES.filter((t) => types.includes(t));
  const wantsBrands = !types.length || types.some((t) => !PARTNER_TYPES.includes(t));
  const verticals = [...(wantsBrands ? sectors : []), ...partners];
  const onlyHouses = types.length > 0 && types.every((t) => t === 'luxury_house' || t === 'civic');
  const wantsConcept = !types.length || types.includes('concept_store');
  const keywords = keywordList(job);

  const { rows } = await query(
    `SELECT domain, place_id, name, website, category, label, verticals, weight, chain, locations, lat, lng, address, suburb, postcode
     FROM place_index WHERE verticals && $1::text[] ORDER BY weight DESC`,
    [verticals],
  );
  const skipped = {};
  const perVertical = new Map(verticals.map((v) => [v, []]));
  for (const r of rows) {
    if (boxes && !boxes.some((b) => inBbox(r.lat, r.lng, b))) continue;
    const why = exclude(r.domain);
    if (why) { skipped[why] = (skipped[why] || 0) + 1; continue; }
    let score = r.weight;
    if (onlyHouses) score += isLuxuryHouse({ domain: r.domain, name: r.name }) ? 40 : -10;
    if (wantsConcept && CONCEPT_CATEGORIES.has(r.category)) score += 3;
    if (keywords.length) {
      const hay = `${r.name} ${r.label} ${r.domain}`.toLowerCase();
      if (keywords.some((k) => hay.includes(k))) score += 20;
    }
    // File each place under the first of its sectors that this search wants.
    const v = r.verticals.find((x) => perVertical.has(x));
    perVertical.get(v).push({ r, score, v });
  }
  for (const list of perVertical.values()) list.sort((a, b) => b.score - a.score);

  // Round-robin across sectors, best first within each.
  const ordered = [];
  const lists = [...perVertical.values()];
  for (let i = 0; ordered.length < limit; i += 1) {
    let any = false;
    for (const l of lists) {
      if (i < l.length) { ordered.push(l[i]); any = true; if (ordered.length >= limit) break; }
    }
    if (!any) break;
  }

  const n = Math.max(1, ordered.length - 1);
  const candidates = ordered.map(({ r, v }, i) => ({
    name: r.name,
    website: r.website,
    source: 'overture',
    sourceUrl: null,
    vertical: VERTICALS[v] ? v : null,
    ...(PARTNER_TYPES.includes(v) ? { leadTypeHint: v } : {}),
    category: r.label,
    chain: r.chain,
    bulk: true,
    // 84 for the most promising place, sliding to 50 for the last.
    priority: Math.round((84 - (34 * i) / n) * 100) / 100,
    maps: {
      placeId: r.place_id,
      address: r.address,
      suburb: r.suburb,
      postcode: r.postcode,
      state: 'NSW',
      lat: r.lat,
      lng: r.lng,
      phone: null,
      rating: null,
      ratingCount: null,
      priceLevel: null,
      category: r.label,
      types: [r.category].filter(Boolean),
      inSydney: true,
    },
  }));
  return { candidates, skipped, total: rows.length };
}
