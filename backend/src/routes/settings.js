// Settings, suppression list and the dashboard summary.
import { Router } from 'express';
import { idParam } from '../utils/input.js';
import { config, publicBaseUrl } from '../config.js';
import {
  query, one, tx, databaseLink,
} from '../db.js';
import { getSettings, updateSettings } from '../settings.js';
import { sourceStatus } from '../scraper/discovery.js';
import { usageThisMonth } from '../scraper/sources/quota.js';
import { hunterConfigured } from '../enrich/hunter.js';
import { addSuppression } from '../email/suppress.js';
import { senderStatus } from '../email/sender.js';
import { getMailbox } from '../email/mailbox.js';
import { reputationAlert, reputationSummary } from '../email/reputation.js';
import { postmasterConnection } from '../email/postmaster.js';
import { VERTICALS, LEAD_TYPES } from '../scraper/taxonomy.js';
import { seasonsAt } from '../scraper/timing.js';

const r = Router();
r.param('id', idParam);

function meta(req) {
  const base = publicBaseUrl(req);
  return {
    senderEmail: config.sender.expectedEmail,
    senderDomain: config.sender.domain,
    publicBaseUrl: base,
    publicBaseUrlSet: Boolean(config.publicBaseUrl),
    httpsOk: /^https:\/\//.test(base),
    // One-click unsubscribe links need a public https address (PUBLIC_BASE_URL, or Railway's own).
    unsubscribeLinks: /^https:\/\//.test(config.unsubscribeBaseUrl),
    sources: sourceStatus(),
    // Hunter finds the people at each lead's business (src/enrich/): it needs HUNTER_API_KEY in Railway.
    hunterKey: hunterConfigured(),
    workersDisabled: config.workers.disabled,
    encryptionKeySet: Boolean(process.env.ENCRYPTION_KEY),
    scraperConcurrency: config.scraper.concurrency,
    // Whether the link to the database is private or checked (db.js); a warning in Settings when it isn't.
    database: (({ kind, warning }) => ({ kind, warning }))(databaseLink(config.databaseUrl)),
  };
}

r.get('/settings', async (req, res) => {
  const settings = await getSettings({ fresh: true });
  res.json({ settings, meta: { ...meta(req), paid_usage: await usageThisMonth(settings) } });
});

r.put('/settings', async (req, res) => {
  const settings = await updateSettings(req.body || {});
  res.json({ settings, meta: { ...meta(req), paid_usage: await usageThisMonth(settings) } });
});

// ---------------------------------------------------------------------------
// Suppression list (do-not-contact)
// ---------------------------------------------------------------------------
r.get('/suppressions', async (req, res) => {
  const search = String(req.query.search || '').trim().toLowerCase();
  const params = [];
  let where = '';
  if (search) { params.push(`%${search}%`); where = 'WHERE email ILIKE $1 OR domain ILIKE $1 OR reason ILIKE $1'; }
  const { rows } = await query(`SELECT * FROM suppressions ${where} ORDER BY created_at DESC LIMIT 1000`, params);
  const total = await one('SELECT COUNT(*)::int AS n FROM suppressions');
  res.json({ suppressions: rows, total: total.n });
});

r.post('/suppressions', async (req, res) => {
  const values = String(req.body?.value || '').split(/[\s,;]+/).map((v) => v.trim().toLowerCase()).filter(Boolean).slice(0, 500);
  if (!values.length) return res.status(400).json({ message: 'Enter an email address or a domain.' });
  let added = 0;
  const invalid = [];
  await tx(async (db) => {
    for (const raw of values) {
      const v = raw.replace(/^mailto:/, '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
        // eslint-disable-next-line no-await-in-loop
        await addSuppression({ email: v, reason: 'manual', source: 'manual' }, db);
        // eslint-disable-next-line no-await-in-loop
        await db.query(`UPDATE campaign_leads SET status = 'skipped', error = 'Blocked manually' WHERE LOWER(email) = $1 AND status IN ('pending', 'in_progress')`, [v]);
        added += 1;
      } else if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(v)) {
        // eslint-disable-next-line no-await-in-loop
        await addSuppression({ domain: v, reason: 'manual', source: 'manual' }, db);
        // eslint-disable-next-line no-await-in-loop
        await db.query(`UPDATE campaign_leads SET status = 'skipped', error = 'Domain blocked manually' WHERE LOWER(SPLIT_PART(email, '@', 2)) = $1 AND status IN ('pending', 'in_progress')`, [v]);
        added += 1;
      } else {
        invalid.push(raw);
      }
    }
  });
  res.json({ added, invalid });
});

r.delete('/suppressions/:id', async (req, res) => {
  await query('DELETE FROM suppressions WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
});

// Lightweight status for the sidebar (polled).
r.get('/nav', async (_req, res) => {
  const settings = await getSettings();
  const [sender, counts, activeJob, alert] = await Promise.all([
    senderStatus(),
    one(`SELECT
       (SELECT COUNT(*)::int FROM messages WHERE direction = 'in' AND kind IN ('reply', 'negative', 'complaint') AND NOT handled) AS replies,
       (SELECT COUNT(*)::int FROM scrape_jobs WHERE status IN ('running', 'queued')) AS jobs`),
    one(`SELECT id, status, qualified, target_count FROM scrape_jobs WHERE status IN ('running', 'queued')
         ORDER BY (status = 'running') DESC, created_at LIMIT 1`),
    // The spam-rate warning pop-up (reputation.js), until it's dismissed.
    reputationAlert(settings).catch((err) => { console.error('[reputation] alert failed:', err.message); return null; }),
  ]);
  res.json({
    sender, replies: counts.replies, jobs: counts.jobs, activeJob: activeJob || null, reputationAlert: alert && !alert.dismissed ? alert : null,
  });
});

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------
r.get('/dashboard', async (_req, res) => {
  const settings = await getSettings();
  const tz = settings.sending.timezone || 'Australia/Sydney';
  const [leadTotals, byVertical, byType, outreach, jobs, jobCounts, campaigns, campaignCounts, recentReplies, daily, sender, mailbox, reputation, postmaster, readyBySector] = await Promise.all([
    one(`SELECT COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE email IS NOT NULL)::int AS with_email,
           COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days')::int AS new_7d,
           COUNT(*) FILTER (WHERE status = 'new' AND email IS NOT NULL)::int AS ready,
           COUNT(*) FILTER (WHERE status = 'new' AND email IS NOT NULL AND NOT no_solicit
             AND NOT EXISTS (SELECT 1 FROM campaign_leads cl WHERE cl.lead_id = leads.id))::int AS ready_unassigned,
           COUNT(*) FILTER (WHERE email_role = 'personal')::int AS named,
           COUNT(*) FILTER (WHERE email_role = 'marketing')::int AS marketing,
           COUNT(*) FILTER (WHERE sydney_confidence = 'high')::int AS sydney_verified,
           COUNT(*) FILTER (WHERE tier = 'luxury')::int AS luxury,
           COUNT(*) FILTER (WHERE tier = 'premium')::int AS premium,
           COALESCE(ROUND(AVG(quality_score)), 0)::int AS avg_score
         FROM leads`),
    query(`SELECT vertical, COUNT(*)::int AS n FROM leads GROUP BY vertical ORDER BY n DESC`),
    query(`SELECT lead_type, COUNT(*)::int AS n FROM leads GROUP BY lead_type ORDER BY n DESC`),
    one(`SELECT
           COUNT(*) FILTER (WHERE direction = 'out' AND kind IN ('campaign', 'direct') AND created_at > NOW() - INTERVAL '7 days')::int AS sent_7d,
           COUNT(*) FILTER (WHERE direction = 'out' AND kind IN ('campaign', 'direct') AND created_at > NOW() - INTERVAL '30 days')::int AS sent_30d,
           COUNT(*) FILTER (WHERE direction = 'in' AND kind IN ('reply', 'negative', 'complaint') AND created_at > NOW() - INTERVAL '30 days')::int AS replies_30d,
           COUNT(*) FILTER (WHERE direction = 'in' AND kind = 'reply' AND NOT handled)::int AS unhandled_replies,
           COUNT(*) FILTER (WHERE direction = 'in' AND kind = 'bounce' AND created_at > NOW() - INTERVAL '30 days')::int AS bounces_30d,
           COUNT(*) FILTER (WHERE direction = 'in' AND kind = 'unsubscribe' AND created_at > NOW() - INTERVAL '30 days')::int AS unsubscribes_30d
         FROM messages`),
    query(`SELECT id, status, stage, paused_reason, verticals, areas, discovered, crawled, qualified, emails_found, duplicates, target_count,
             created_at, started_at, finished_at, schedule, origin, deadline_at
           FROM scrape_jobs ORDER BY created_at DESC LIMIT 5`),
    one(`SELECT COUNT(*) FILTER (WHERE status = 'running')::int AS running,
           COUNT(*) FILTER (WHERE status = 'queued')::int AS queued,
           COUNT(*) FILTER (WHERE status = 'done')::int AS done,
           COUNT(*) FILTER (WHERE schedule IS NOT NULL)::int AS scheduled
         FROM scrape_jobs`),
    query(`SELECT c.id, c.name, c.status, c.format,
             COUNT(cl.id)::int AS leads,
             COUNT(cl.id) FILTER (WHERE cl.last_sent_at IS NOT NULL)::int AS contacted,
             COUNT(cl.id) FILTER (WHERE cl.status = 'replied')::int AS replied
           FROM campaigns c LEFT JOIN campaign_leads cl ON cl.campaign_id = c.id
           WHERE c.status IN ('active', 'paused', 'draft') GROUP BY c.id ORDER BY c.updated_at DESC LIMIT 6`),
    one(`SELECT COUNT(*) FILTER (WHERE status = 'active')::int AS active,
           COUNT(*) FILTER (WHERE status = 'paused')::int AS paused,
           COUNT(*) FILTER (WHERE status = 'draft')::int AS draft,
           COUNT(*) FILTER (WHERE status = 'completed')::int AS completed
         FROM campaigns`),
    query(`SELECT m.id, m.kind, m.from_email, m.subject, m.snippet, m.created_at, l.company
           FROM messages m LEFT JOIN leads l ON l.id = m.lead_id
           WHERE m.direction = 'in' AND m.kind IN ('reply', 'negative', 'complaint') ORDER BY m.created_at DESC LIMIT 6`),
    // Last 14 Sydney days, oldest first, for the sparklines.
    query(`WITH days AS (
             SELECT generate_series(date_trunc('day', NOW() AT TIME ZONE $1) - INTERVAL '13 days', date_trunc('day', NOW() AT TIME ZONE $1), INTERVAL '1 day') AS d
           ),
           l AS (
             SELECT date_trunc('day', created_at AT TIME ZONE $1) AS d, COUNT(*)::int AS n
             FROM leads WHERE created_at > NOW() - INTERVAL '15 days' GROUP BY 1
           ),
           m AS (
             SELECT date_trunc('day', created_at AT TIME ZONE $1) AS d,
               COUNT(*) FILTER (WHERE direction = 'out' AND kind IN ('campaign', 'direct'))::int AS sent,
               COUNT(*) FILTER (WHERE direction = 'in' AND kind IN ('reply', 'negative', 'complaint'))::int AS replies,
               COUNT(*) FILTER (WHERE direction = 'in' AND kind = 'bounce')::int AS bounces,
               COUNT(*) FILTER (WHERE direction = 'in' AND kind = 'unsubscribe')::int AS unsubs
             FROM messages WHERE created_at > NOW() - INTERVAL '15 days' GROUP BY 1
           )
           SELECT to_char(days.d, 'YYYY-MM-DD') AS day, COALESCE(l.n, 0) AS leads, COALESCE(m.sent, 0) AS sent,
             COALESCE(m.replies, 0) AS replies, COALESCE(m.bounces, 0) AS bounces, COALESCE(m.unsubs, 0) AS unsubs
           FROM days LEFT JOIN l ON l.d = days.d LEFT JOIN m ON m.d = days.d ORDER BY days.d`, [tz]),
    senderStatus(),
    getMailbox(),
    reputationSummary(settings),
    postmasterConnection(),
    // Leads ready to email in each sector, for the seasons card ("Good time to email").
    query(`SELECT vertical, COUNT(*)::int AS n FROM leads
           WHERE status = 'new' AND email IS NOT NULL AND NOT no_solicit
             AND NOT EXISTS (SELECT 1 FROM campaign_leads cl WHERE cl.lead_id = leads.id)
           GROUP BY vertical`),
  ]);
  const rate = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  const series = (key) => daily.rows.map((d) => d[key]);
  res.json({
    leads: { ...leadTotals, byVertical: byVertical.rows, byType: byType.rows },
    outreach: {
      ...outreach,
      reply_rate: rate(outreach.replies_30d, outreach.sent_30d),
      bounce_rate: rate(outreach.bounces_30d, outreach.sent_30d),
    },
    daily: { days: series('day'), leads: series('leads'), sent: series('sent'), replies: series('replies'), bounces: series('bounces'), unsubs: series('unsubs') },
    jobs: jobs.rows,
    jobCounts,
    campaigns: campaigns.rows,
    campaignCounts,
    recentReplies: recentReplies.rows,
    sender,
    reputation: { ...reputation, postmasterConnected: postmaster.connected },
    // The sectors in season this week (Settings → Sending → Seasons), with how many of their leads are ready.
    seasons: settings.seasons.enabled
      ? { ...seasonsAt(settings.seasons.windows, new Date(), tz), ready: Object.fromEntries(readyBySector.rows.map((x) => [x.vertical || '', x.n])) }
      : null,
    // hello@'s mailbox, however it's connected (app password or Google sign-in).
    gmail: {
      connected: Boolean(mailbox.kind) && mailbox.connected, kind: mailbox.kind, email: mailbox.email, status: mailbox.status,
      lastError: mailbox.lastError, syncError: mailbox.syncError, lastSyncAt: mailbox.lastSyncAt, expectedEmail: config.sender.expectedEmail,
    },
    labels: {
      verticals: Object.fromEntries(Object.entries(VERTICALS).map(([k, v]) => [k, v.label])),
      leadTypes: Object.fromEntries(Object.entries(LEAD_TYPES).map(([k, v]) => [k, v.label])),
    },
    timezone: tz,
  });
});

export default r;
