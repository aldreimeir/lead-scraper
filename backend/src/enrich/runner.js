// Finding the people at leads already saved: a small loop of its own beside the sender, one lead at a time. It's
// started by "Find people" (on one lead, or on the selected leads) and by a search with "Also find people" on.
//
// Each lead goes through these steps, in order:
//   1. website  Its own site's homepage, team, about, contact and press pages, read again (free).
//   2. hunter   The people Hunter knows at the domain, when Hunter is switched on (paid).
//   3. confirm  Our own check that each address Hunter gave is on a public page of the brand's site (free).
//   4. verify   Hunter's verifier, for at most 2 addresses our crawler has seen on the brand's site (paid).
//   5. promote  The best of them becomes the lead's main email, when the rules below allow it.
//
// It never makes a search wait: it holds back while one is queued or running, while the business directory downloads
// and while memory is tight. Each paid request is written down before it's sent and after it answers, so a restart
// repeats at most the free steps of one lead and never pays twice. Only one server runs it (an advisory lock).
import { randomUUID } from 'node:crypto';
import { query, one, pool } from '../db.js';
import { config } from '../config.js';
import { getSettings } from '../settings.js';
import { fetchText } from '../scraper/crawl/fetcher.js';
import { extractPage, cleanEmail } from '../scraper/crawl/extract.js';
import { crawlPeople } from '../scraper/crawl/site.js';
import { detectNoSolicit, isNonBrandHost, normalizeWebsite } from '../scraper/filters.js';
import { classifyEmail } from '../scraper/score.js';
import { personForEmail } from '../scraper/crawl/people.js';
import { directoryBuilding } from '../scraper/directory.js';
import { isMemoryTight } from '../utils/memory.js';
import { isSuppressed } from '../email/suppress.js';
import { neverEmailed, GENERIC_ROLES } from '../lead-import.js';
import { hunterEnabled, domainSearch, verifyAddress, ownSiteUrl } from './hunter.js';
import { upsertContact, saveWebsitePeople, markPublished, setVerification, ownAddress } from './contacts.js';

export const LOCK_KEY = 72_403; // pg advisory lock: one enrichment loop even if two app instances run
const STALE_AFTER = '3 minutes'; // a lead whose server stopped answering goes back in the queue
const MAX_ATTEMPTS = 3;
const MAX_EMAILS = 12; // addresses kept in a lead's list, as the import does
const VERIFY_PER_RUN = 2;
const HUNTER_AGAIN_AFTER_DAYS = 30; // asking again sooner costs money and rarely finds anyone new
const VERIFICATION_FRESH_DAYS = 90;
const LEAD_BUDGET_MS = 60_000;

const lc = (v) => String(v ?? '').trim().toLowerCase();
const nowIso = () => new Date().toISOString();
const daysAgo = (iso) => (iso ? (Date.now() - new Date(iso).getTime()) / 86400000 : Infinity);

/**
 * Queues leads for "Find people". A lead already waiting keeps its place (the higher priority wins); one that's done
 * starts again, keeping a Hunter search from the last 30 days so it isn't paid for twice.
 */
export async function queueEnrichment(ids, { priority = 0, requestedBy = 'bulk' } = {}) {
  const list = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!list.length) return 0;
  const { rows } = await query(
    `INSERT INTO enrichment (lead_id, state, priority, requested_by)
     SELECT id, 'queued', $2, $3 FROM leads WHERE id = ANY($1::int[])
     ON CONFLICT (lead_id) DO UPDATE SET
       priority = GREATEST(enrichment.priority, EXCLUDED.priority),
       requested_by = CASE WHEN enrichment.state IN ('done', 'failed') THEN EXCLUDED.requested_by ELSE enrichment.requested_by END,
       steps = CASE WHEN enrichment.state NOT IN ('done', 'failed') THEN enrichment.steps
         WHEN (enrichment.steps->'hunter'->>'done_at') IS NOT NULL
           AND (enrichment.steps->'hunter'->>'done_at')::timestamptz > NOW() - make_interval(days => $4::int)
         THEN jsonb_build_object('hunter', enrichment.steps->'hunter') ELSE '{}'::jsonb END,
       queued_at = CASE WHEN enrichment.state IN ('done', 'failed') THEN NOW() ELSE enrichment.queued_at END,
       attempts = CASE WHEN enrichment.state IN ('done', 'failed') THEN 0 ELSE enrichment.attempts END,
       note = CASE WHEN enrichment.state IN ('done', 'failed') THEN NULL ELSE enrichment.note END,
       started_at = CASE WHEN enrichment.state IN ('done', 'failed') THEN NULL ELSE enrichment.started_at END,
       finished_at = CASE WHEN enrichment.state IN ('done', 'failed') THEN NULL ELSE enrichment.finished_at END,
       state = CASE WHEN enrichment.state IN ('done', 'failed') THEN 'queued' ELSE enrichment.state END
     RETURNING lead_id`,
    [list, priority, requestedBy, HUNTER_AGAIN_AFTER_DAYS],
  );
  return rows.length;
}

/** How the queue stands, for the Leads page: { queued, working, done_today, failed_today }. */
export async function enrichmentCounts() {
  const r = await one(
    `SELECT COUNT(*) FILTER (WHERE state = 'queued')::int AS queued, COUNT(*) FILTER (WHERE state = 'working')::int AS working,
       COUNT(*) FILTER (WHERE state = 'done' AND finished_at > NOW() - INTERVAL '1 day')::int AS done_today,
       COUNT(*) FILTER (WHERE state = 'failed' AND finished_at > NOW() - INTERVAL '1 day')::int AS failed_today
     FROM enrichment`,
  );
  return r || { queued: 0, working: 0, done_today: 0, failed_today: 0 };
}

/** One lead's run, for the lead panel. */
export async function enrichmentFor(leadId) {
  return one(
    'SELECT state, requested_by, queued_at, started_at, finished_at, note, result, steps FROM enrichment WHERE lead_id = $1',
    [leadId],
  );
}

/** Why the loop should wait right now, or null. */
async function holdBack() {
  const search = await one(`SELECT id FROM scrape_jobs WHERE status IN ('queued', 'running') LIMIT 1`);
  if (search) return 'search_running';
  if (directoryBuilding()) return 'directory_building';
  if (isMemoryTight()) return 'memory_tight';
  return null;
}

async function requeueStale() {
  // A server that stopped mid-lead: the lead goes back in the queue (its finished steps are kept), or is given up
  // on after three tries so one odd website can't stop the queue.
  await query(
    `UPDATE enrichment SET state = CASE WHEN attempts >= $1 THEN 'failed' ELSE 'queued' END,
       finished_at = CASE WHEN attempts >= $1 THEN NOW() ELSE finished_at END,
       note = CASE WHEN attempts >= $1 THEN 'Stopped after three tries: the server stopped each time.' ELSE note END,
       worker_id = NULL
     WHERE state = 'working' AND heartbeat_at < NOW() - $2::interval`,
    [MAX_ATTEMPTS, STALE_AFTER],
  );
}

async function claimNext(workerId) {
  return one(
    `UPDATE enrichment SET state = 'working', started_at = COALESCE(started_at, NOW()), heartbeat_at = NOW(), worker_id = $1,
       attempts = attempts + 1
     WHERE lead_id = (SELECT lead_id FROM enrichment WHERE state = 'queued' ORDER BY priority DESC, queued_at, lead_id
       LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING *`,
    [workerId],
  );
}

/** Saves one step's record (merged into the others) and shows the server is still on it. */
async function saveStep(job, name, value) {
  job.steps = { ...(job.steps || {}), [name]: value };
  await query(
    `UPDATE enrichment SET steps = jsonb_set(steps, ARRAY[$2::text], $3::jsonb, true), heartbeat_at = NOW() WHERE lead_id = $1`,
    [job.lead_id, name, JSON.stringify(value)],
  );
}

const loadLead = (id) => one('SELECT * FROM leads WHERE id = $1', [id]);

/** Whether a lead may be emailed at all: not opted out, bounced or marked "don't contact". */
async function emailable(lead) {
  if (lead.no_solicit || ['unsubscribed', 'bounced'].includes(lead.status)) return false;
  if (lead.domain && await isSuppressed(`x@${lead.domain}`)) return false;
  return true;
}

/** Adds addresses to a lead's list of other addresses (at most 12), with what we know of each. */
async function addToEmails(leadId, entries) {
  if (!entries.length) return 0;
  const lead = await loadLead(leadId);
  if (!lead) return 0;
  const emails = Array.isArray(lead.emails) ? lead.emails.map((e) => ({ ...e })) : [];
  const byEmail = new Map(emails.map((e) => [lc(e.email), e]));
  let changed = 0;
  for (const e of entries) {
    const have = byEmail.get(e.email);
    if (have) {
      let more = false;
      for (const k of ['name', 'title', 'linkedin', 'source_url']) if (e[k] && !have[k]) { have[k] = e[k]; more = true; }
      if (e.verified === true && have.verified !== true) { have.verified = true; more = true; }
      if (more) changed += 1;
      continue;
    }
    if (emails.length >= MAX_EMAILS) continue;
    const clean = Object.fromEntries(Object.entries(e).filter(([, v]) => v !== null && v !== undefined && v !== ''));
    emails.push(clean);
    byEmail.set(e.email, clean);
    changed += 1;
  }
  if (changed) await query('UPDATE leads SET emails = $2::jsonb, updated_at = NOW() WHERE id = $1', [leadId, JSON.stringify(emails)]);
  return changed;
}

/** A site that asks not to be contacted is marked so on the lead, with the words it used. Never undone here. */
export async function markNoSolicit(lead, found) {
  if (!found || lead.no_solicit) return;
  await query(
    'UPDATE leads SET no_solicit = TRUE, no_solicit_evidence = $2, updated_at = NOW() WHERE id = $1',
    [lead.id, `${String(found.evidence).slice(0, 300)} (${found.url})`.slice(0, 600)],
  );
  lead.no_solicit = true;
}

// ---------------------------------------------------------------------------------------------------------------
// The steps
// ---------------------------------------------------------------------------------------------------------------

async function websiteStep(lead, job, ctx) {
  if (job.steps.website?.done_at) return job.steps.website;
  const site = normalizeWebsite(lead.website_url || (lead.domain ? `https://${lead.domain}/` : ''));
  if (!site) {
    const rec = { done_at: nowIso(), error: 'no_website' };
    await saveStep(job, 'website', rec);
    return rec;
  }
  const crawl = await crawlPeople(site, { signal: ctx.signal, respectRobots: Boolean(ctx.settings.scraper?.respect_robots) });
  if (ctx.signal.aborted) throw new Error('stopped');
  if (!crawl.ok) {
    const rec = { done_at: nowIso(), error: crawl.reason || 'unreachable' };
    await saveStep(job, 'website', rec);
    return rec;
  }
  const domain = lead.domain || crawl.domain;
  // Only the business's own addresses count: not a partner's or an agency's listed on the same page.
  const published = [];
  for (const e of crawl.emails) {
    // eslint-disable-next-line no-await-in-loop
    if (!ownAddress(e.email, domain) || await isSuppressed(e.email)) continue;
    published.push({ email: e.email, source_url: e.source_url });
  }
  // Each person's own address among those, matched by the lead's own domain.
  const people = crawl.people.map((p) => {
    const mine = published.find((e) => personForEmail(e.email, [p]));
    return { ...p, email: mine?.email || null, email_source_url: mine?.source_url || null };
  });
  const saved = await saveWebsitePeople(lead.id, { ...crawl, domain, people, emails: published });
  await markNoSolicit(lead, crawl.noSolicit);
  // Addresses the site publishes go on the lead's list ("Other addresses"), named when they're someone's.
  await addToEmails(lead.id, published.slice(0, MAX_EMAILS).map((e) => {
    const k = classifyEmail(e.email, domain);
    const who = people.find((p) => p.email === e.email);
    return {
      email: e.email,
      role: who ? 'personal' : k.role,
      source_url: e.source_url,
      ...(who ? { name: who.name, title: who.title || null, linkedin: who.linkedin || null } : {}),
    };
  }));
  const rec = {
    done_at: nowIso(),
    host: crawl.domain, // the host the site answered on: its pages count as the brand's own
    pages: crawl.pageUrls.length,
    people: saved,
    linkedin: people.filter((p) => p.linkedin).length,
    published: published.slice(0, 40),
    no_solicit: Boolean(crawl.noSolicit),
  };
  await saveStep(job, 'website', rec);
  return rec;
}

/** Why Hunter isn't asked about this lead, or null when it may be. */
async function hunterSkip(lead, ctx) {
  if (!hunterEnabled(ctx.settings)) return 'off';
  if (!lead.domain || isNonBrandHost(lead.domain)) return 'no_domain';
  if (classifyEmail(`x@${lead.domain}`, lead.domain).freemail) return 'no_domain';
  if (!(await emailable(lead))) return 'not_emailable';
  return null;
}

async function hunterStep(lead, job, ctx) {
  const prev = job.steps.hunter;
  if (prev?.done_at) return prev;
  if (prev?.started_at) {
    // Asked before a restart and the answer was lost: not asked again, so it isn't paid for twice.
    const rec = { ...prev, done_at: nowIso(), interrupted: true };
    await saveStep(job, 'hunter', rec);
    return rec;
  }
  const skip = await hunterSkip(lead, ctx);
  if (skip) return { skipped: skip };
  await saveStep(job, 'hunter', { started_at: nowIso() });
  const r = await domainSearch(lead.domain, { signal: ctx.signal, siteHosts: [job.steps.website?.host].filter(Boolean) });
  const done = { started_at: job.steps.hunter.started_at, done_at: nowIso() };
  if (ctx.signal.aborted) {
    // Stopped while Hunter was answering: the request may have been paid for, so it isn't asked again.
    await saveStep(job, 'hunter', { ...done, interrupted: true });
    throw new Error('stopped');
  }
  if (!r.ok) {
    const rec = { ...done, error: r.error, capped: Boolean(r.capped) };
    await saveStep(job, 'hunter', rec);
    return rec;
  }
  let saved = 0;
  for (const p of r.people) {
    // eslint-disable-next-line no-await-in-loop
    if (await isSuppressed(p.email)) continue;
    // eslint-disable-next-line no-await-in-loop
    const row = await upsertContact(lead.id, {
      full_name: p.full_name,
      title: p.title,
      source: 'hunter',
      linkedin_url: p.linkedin_url,
      linkedin_source: 'hunter',
      email: p.email,
      email_source: 'hunter',
      email_seen_on: p.seen_on,
      verification: p.verification,
      verified_by: p.verification ? 'hunter' : null,
      verified_at: p.verified_at,
    });
    if (row) saved += 1;
  }
  const rec = { ...done, found: r.people.length, saved };
  await saveStep(job, 'hunter', rec);
  return rec;
}

/** Whether a page shows an address: as a link or in its text, decoded the way the crawler reads pages. */
function pageShows(html, url, email) {
  const page = extractPage(html, url);
  return { shows: page.emails.some((e) => e.email === email) || lc(html).includes(email), noSolicit: detectNoSolicit(page.text) };
}

async function confirmStep(lead, job, ctx) {
  if (job.steps.confirm?.done_at) return job.steps.confirm;
  const published = new Map((job.steps.website?.published || []).map((e) => [e.email, e.source_url]));
  const { rows } = await query(
    `SELECT id, email, email_seen_on FROM contacts WHERE lead_id = $1 AND email IS NOT NULL AND published_url IS NULL
     ORDER BY weight DESC, id LIMIT 6`,
    [lead.id],
  );
  let confirmed = 0;
  let checked = 0;
  for (const c of rows) {
    const email = cleanEmail(c.email);
    if (!email || !ownAddress(email, lead.domain)) continue;
    if (published.has(email)) {
      // eslint-disable-next-line no-await-in-loop
      await markPublished(c.id, published.get(email));
      confirmed += 1;
      continue;
    }
    // The pages Hunter saw it on, when they're on the brand's own site: never anywhere else.
    const own = [lead.domain, job.steps.website?.host].filter(Boolean);
    const pages = (Array.isArray(c.email_seen_on) ? c.email_seen_on : []).map((u) => ownSiteUrl(u, own)).filter(Boolean).slice(0, 3);
    for (const url of pages) {
      if (ctx.signal.aborted || checked >= 8) break;
      checked += 1;
      // eslint-disable-next-line no-await-in-loop
      const r = await fetchText(url, { signal: ctx.signal, timeoutMs: 10000 });
      if (!r.ok || !r.text) continue;
      const landed = r.url || url;
      if (!ownSiteUrl(landed, own)) continue; // redirected off the brand's site
      const seen = pageShows(r.text, landed, email);
      if (seen.noSolicit) {
        // eslint-disable-next-line no-await-in-loop
        await markNoSolicit(lead, { evidence: seen.noSolicit, url: landed });
        break;
      }
      if (seen.shows) {
        // eslint-disable-next-line no-await-in-loop
        await markPublished(c.id, landed);
        // eslint-disable-next-line no-await-in-loop
        await addToEmails(lead.id, [{ email, role: 'personal', source_url: landed }]);
        confirmed += 1;
        break;
      }
    }
  }
  if (ctx.signal.aborted) throw new Error('stopped');
  const rec = { done_at: nowIso(), confirmed, pages_checked: checked };
  await saveStep(job, 'confirm', rec);
  return rec;
}

async function verifyStep(lead, job, ctx) {
  const prev = job.steps.verify || {};
  if (prev.done_at) return prev;
  const rec = { ...prev, emails: { ...(prev.emails || {}) } };
  // Asked before a restart and the answer was lost: not asked again.
  for (const [email, v] of Object.entries(rec.emails)) if (v.started_at && !v.done_at) rec.emails[email] = { ...v, done_at: nowIso(), interrupted: true };
  const skip = await hunterSkip(lead, ctx);
  if (skip) {
    const out = { ...rec, done_at: nowIso(), skipped: skip };
    await saveStep(job, 'verify', out);
    return out;
  }
  const { rows } = await query(
    `SELECT id, email, verification, verified_by, verified_at FROM contacts
     WHERE lead_id = $1 AND email IS NOT NULL AND published_url IS NOT NULL ORDER BY weight DESC, id LIMIT 6`,
    [lead.id],
  );
  let asked = Object.values(rec.emails).filter((v) => v.started_at).length;
  for (const c of rows) {
    if (asked >= VERIFY_PER_RUN || ctx.signal.aborted) break;
    if (rec.emails[c.email]) continue;
    // A check from Hunter in the last 90 days is used as it is, and a personal webmail address isn't a work email.
    if (c.verified_by === 'hunter' && c.verification && daysAgo(c.verified_at) <= VERIFICATION_FRESH_DAYS) continue;
    if (classifyEmail(c.email, lead.domain).freemail) continue;
    // eslint-disable-next-line no-await-in-loop
    if (await isSuppressed(c.email)) continue;
    asked += 1;
    rec.emails[c.email] = { started_at: nowIso() };
    // eslint-disable-next-line no-await-in-loop
    await saveStep(job, 'verify', rec);
    // eslint-disable-next-line no-await-in-loop
    const r = await verifyAddress(c.email, { signal: ctx.signal });
    if (ctx.signal.aborted) {
      rec.emails[c.email] = { ...rec.emails[c.email], done_at: nowIso(), interrupted: true };
      // eslint-disable-next-line no-await-in-loop
      await saveStep(job, 'verify', rec);
      throw new Error('stopped');
    }
    rec.emails[c.email] = { ...rec.emails[c.email], done_at: nowIso(), ...(r.ok ? { status: r.status } : { error: r.error, capped: Boolean(r.capped) }) };
    // eslint-disable-next-line no-await-in-loop
    if (r.ok) await setVerification(c.id, { verification: r.status, verifiedBy: 'hunter' });
    // eslint-disable-next-line no-await-in-loop
    await saveStep(job, 'verify', rec);
    if (r.capped) break;
  }
  if (ctx.signal.aborted) throw new Error('stopped');
  const out = { ...rec, done_at: nowIso() };
  await saveStep(job, 'verify', out);
  return out;
}

/**
 * Whether finding people may change who a lead's emails go to, and to whom. Only an address our crawler saw on a
 * public page of the brand's own site, that Hunter's verifier says is valid, on a lead that's never been emailed,
 * booked, opted out or marked "don't contact", whose main address is empty or a shared inbox (hello@, info@).
 */
export function promotionChoice(lead, contacts, { neverEmailed: fresh }) {
  if (!lead || lead.no_solicit || lead.status !== 'new' || lead.booked_at || !fresh) return null;
  const main = lead.email ? lc(lead.email) : null;
  if (main && (lead.email_role === 'personal' || !GENERIC_ROLES.includes(lead.email_role || 'other'))) return null;
  const best = contacts
    .filter((c) => c.email && c.published_url && c.verification === 'valid' && c.verified_by === 'hunter'
      && lc(c.email) !== main && ownAddress(c.email, lead.domain) && !classifyEmail(c.email, lead.domain).freemail)
    .sort((a, b) => b.weight - a.weight || a.id - b.id)[0];
  return best || null;
}

async function promoteStep(lead, job) {
  if (job.steps.promote?.done_at) return job.steps.promote;
  const { rows: contacts } = await query('SELECT * FROM contacts WHERE lead_id = $1', [lead.id]);
  // Addresses checked both ways (on the brand's own site, and valid) go on the lead's list, marked verified, so
  // "Use this one" can pick one even when the lead's emails can't move to it by themselves.
  const checked = [];
  for (const c of contacts.filter((x) => x.email && x.published_url && x.verification === 'valid' && x.verified_by === 'hunter')) {
    // eslint-disable-next-line no-await-in-loop
    if (await isSuppressed(c.email)) continue;
    checked.push({ email: c.email, role: 'personal', name: c.full_name, title: c.title, linkedin: c.linkedin_url, source: c.email_source, source_url: c.published_url, verified: true });
  }
  await addToEmails(lead.id, checked);
  const fresh = await loadLead(lead.id);
  let best = promotionChoice(fresh, contacts, { neverEmailed: fresh ? await neverEmailed(fresh) : false });
  if (best && await isSuppressed(best.email)) best = null;
  if (!best) {
    const rec = { done_at: nowIso(), changed: false };
    await saveStep(job, 'promote', rec);
    return rec;
  }
  const first = best.full_name.split(/\s+/)[0];
  const label = best.title ? `${best.full_name}, ${best.title}` : best.full_name;
  // Only if nothing changed since it was read: a lead emailed or edited meanwhile keeps its address.
  const { rowCount } = await query(
    `UPDATE leads SET email = $2, email_role = 'personal', email_status = 'unchecked', email_source_url = $3, first_name = $4,
       contact_name = $5, updated_at = NOW()
     WHERE id = $1 AND status = 'new' AND last_contacted_at IS NULL AND no_solicit = FALSE AND booked_at IS NULL
       AND email IS NOT DISTINCT FROM $6
       AND NOT EXISTS (SELECT 1 FROM campaign_leads WHERE lead_id = $1) AND NOT EXISTS (SELECT 1 FROM messages WHERE lead_id = $1)`,
    [lead.id, best.email, best.published_url, first, label.slice(0, 200), fresh.email],
  );
  // The address it went to before stays on the list, so it can be chosen again.
  if (rowCount && fresh.email) await addToEmails(lead.id, [{ email: lc(fresh.email), role: fresh.email_role || 'other', source_url: fresh.email_source_url || null }]);
  const rec = { done_at: nowIso(), changed: rowCount > 0, ...(rowCount ? { email: best.email, from: fresh.email || null } : {}) };
  await saveStep(job, 'promote', rec);
  return rec;
}

/** The line shown on the lead for a finished run. */
function summarise(steps, counts) {
  const parts = [];
  parts.push(counts.people === 1 ? '1 person' : `${counts.people} people`);
  if (counts.linkedin) parts.push(`${counts.linkedin} with LinkedIn`);
  if (counts.valid) parts.push(`${counts.valid} verified`);
  if (steps.promote?.changed) parts.push(`emails now go to ${steps.promote.email}`);
  const notes = [];
  if (steps.website?.error) notes.push('the website couldn’t be read');
  if (steps.website?.no_solicit) notes.push('the website asks not to be contacted');
  if (steps.hunter?.interrupted) notes.push('Hunter’s answer was lost in a restart and not asked again');
  if (steps.hunter?.error) notes.push(steps.hunter.error.replace(/\.$/, ''));
  const verifyErr = Object.values(steps.verify?.emails || {}).find((v) => v.error);
  if (verifyErr && verifyErr.error !== steps.hunter?.error) notes.push(verifyErr.error.replace(/\.$/, ''));
  return `${parts.join(', ')}.${notes.length ? ` ${notes.map((n) => n.charAt(0).toUpperCase() + n.slice(1)).join('. ')}.` : ''}`;
}

/** Runs every step for one claimed lead. */
export async function enrichLead(job, { signal } = {}) {
  const budget = AbortSignal.timeout(LEAD_BUDGET_MS);
  const ctx = { signal: signal ? AbortSignal.any([signal, budget]) : budget, settings: await getSettings({ fresh: true }) };
  job.steps = job.steps || {};
  const lead = await loadLead(job.lead_id);
  if (!lead) {
    await query('DELETE FROM enrichment WHERE lead_id = $1', [job.lead_id]);
    return 'gone';
  }
  try {
    await websiteStep(lead, job, ctx);
    await hunterStep(lead, job, ctx);
    await confirmStep(lead, job, ctx);
    await verifyStep(lead, job, ctx);
    await promoteStep(lead, job);
  } catch (err) {
    if (signal?.aborted) {
      // The server is stopping: the lead goes back in the queue with the steps it finished.
      await query(`UPDATE enrichment SET state = 'queued', worker_id = NULL, attempts = GREATEST(attempts - 1, 0) WHERE lead_id = $1`, [job.lead_id]);
      return 'stopped';
    }
    if (budget.aborted) {
      // Out of time on this lead: what it found is kept, the rest isn't tried again, and the main address is still
      // decided from what was found.
      for (const s of ['website', 'confirm', 'verify']) if (!job.steps[s]?.done_at) job.steps[s] = { ...(job.steps[s] || {}), done_at: nowIso(), timed_out: true };
      await promoteStep(lead, job);
    } else {
      await query(
        `UPDATE enrichment SET state = CASE WHEN attempts >= $2 THEN 'failed' ELSE 'queued' END,
           finished_at = CASE WHEN attempts >= $2 THEN NOW() ELSE NULL END, note = $3, worker_id = NULL WHERE lead_id = $1`,
        [job.lead_id, MAX_ATTEMPTS, `Couldn’t finish: ${String(err?.message || err).slice(0, 200)}`],
      );
      console.error(`[enrich] lead ${job.lead_id}:`, err?.message || err);
      return 'error';
    }
  }
  const counts = await one(
    `SELECT COUNT(*)::int AS people, COUNT(linkedin_url)::int AS linkedin,
       COUNT(*) FILTER (WHERE verification IN ('valid', 'verified'))::int AS valid,
       COUNT(*) FILTER (WHERE published_url IS NOT NULL)::int AS published
     FROM contacts WHERE lead_id = $1`,
    [job.lead_id],
  );
  const result = { ...counts, promoted: job.steps.promote?.changed ? job.steps.promote.email : null, hunter: job.steps.hunter || null };
  await query(
    `UPDATE enrichment SET state = 'done', finished_at = NOW(), heartbeat_at = NOW(), worker_id = NULL, steps = $2::jsonb,
       result = $3::jsonb, note = $4 WHERE lead_id = $1`,
    [job.lead_id, JSON.stringify(job.steps), JSON.stringify(result), summarise(job.steps, counts)],
  );
  return 'done';
}

// ---------------------------------------------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------------------------------------------

const WORKER_ID = randomUUID();
let busy = false;
let stopping = false;
let timer = null;
let inflight = null;
let controller = new AbortController();

/** One turn: up to a few leads, unless a search, the directory download or tight memory says wait. */
export async function enrichTick({ maxLeads = 3, wait = true } = {}) {
  if (busy || stopping) return 'busy';
  busy = true;
  const client = await pool.connect().catch(() => null);
  if (!client) { busy = false; return 'no_db'; }
  let locked = false;
  try {
    locked = (await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY])).rows[0].ok;
    if (!locked) return 'locked';
    await requeueStale();
    let done = 0;
    while (done < maxLeads && !stopping) {
      // eslint-disable-next-line no-await-in-loop
      const why = wait ? await holdBack() : null;
      if (why) return done ? `enriched ${done}` : why;
      // eslint-disable-next-line no-await-in-loop
      const job = await claimNext(WORKER_ID);
      if (!job) break;
      // eslint-disable-next-line no-await-in-loop
      await enrichLead(job, { signal: controller.signal });
      done += 1;
    }
    return done ? `enriched ${done}` : 'idle';
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    client.release();
    busy = false;
  }
}

/** Works through the queue now (tests, and nothing else). */
export async function runEnrichmentNow({ maxLeads = 50, wait = false, signal } = {}) {
  stopping = false;
  controller = new AbortController();
  if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true });
  return enrichTick({ maxLeads, wait });
}

function tickNow() {
  if (inflight || stopping) return;
  inflight = enrichTick().catch((err) => console.error('[enrich] tick failed:', err?.message || err)).finally(() => { inflight = null; });
}

export function startEnricher({ firstTickMs = 20000 } = {}) {
  stopping = false;
  controller = new AbortController();
  timer = setInterval(tickNow, config.enrich.tickMs);
  setTimeout(tickNow, firstTickMs).unref();
}

/** Stops the loop; a lead in progress goes back in the queue with what it finished. */
export async function stopEnricher({ waitMs = 10000 } = {}) {
  stopping = true;
  clearInterval(timer);
  controller.abort();
  if (!inflight) return;
  let t;
  await Promise.race([inflight, new Promise((resolve) => { t = setTimeout(resolve, waitMs); })]);
  clearTimeout(t);
}
