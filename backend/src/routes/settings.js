// Settings, suppression list and the dashboard summary.
import { Router } from 'express';
import { config, publicBaseUrl } from '../config.js';
import { query, one, tx } from '../db.js';
import { getSettings, updateSettings } from '../settings.js';
import { sourceStatus } from '../scraper/discovery.js';
import { addSuppression } from '../email/suppress.js';
import { senderStatus } from '../email/sender.js';
import { connectionStatus } from '../email/gmail.js';
import { VERTICALS, LEAD_TYPES } from '../scraper/taxonomy.js';

const r = Router();
r.param('id', (req, res, next, id) => (/^\d+$/.test(id) ? next() : res.status(404).json({ message: 'Not found' })));

function meta(req) {
  const base = publicBaseUrl(req);
  return {
    senderEmail: config.sender.expectedEmail,
    senderDomain: config.sender.domain,
    publicBaseUrl: base,
    publicBaseUrlSet: Boolean(config.publicBaseUrl),
    httpsOk: /^https:\/\//.test(base),
    sources: sourceStatus(),
    workersDisabled: config.workers.disabled,
    encryptionKeySet: Boolean(process.env.ENCRYPTION_KEY),
    scraperConcurrency: config.scraper.concurrency,
  };
}

r.get('/settings', async (req, res) => {
  res.json({ settings: await getSettings({ fresh: true }), meta: meta(req) });
});

r.put('/settings', async (req, res) => {
  const settings = await updateSettings(req.body || {});
  res.json({ settings, meta: meta(req) });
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
  const [sender, counts] = await Promise.all([
    senderStatus(),
    one(`SELECT
       (SELECT COUNT(*)::int FROM messages WHERE direction = 'in' AND kind IN ('reply', 'negative') AND NOT handled) AS replies,
       (SELECT COUNT(*)::int FROM scrape_jobs WHERE status IN ('running', 'queued')) AS jobs`),
  ]);
  res.json({ sender, replies: counts.replies, jobs: counts.jobs });
});

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------
r.get('/dashboard', async (_req, res) => {
  const settings = await getSettings();
  const [leadTotals, byVertical, byType, outreach, jobs, campaigns, recentReplies, sender, gmail] = await Promise.all([
    one(`SELECT COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE email IS NOT NULL)::int AS with_email,
           COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days')::int AS new_7d,
           COUNT(*) FILTER (WHERE status = 'new' AND email IS NOT NULL)::int AS ready,
           COUNT(*) FILTER (WHERE tier = 'luxury')::int AS luxury,
           COUNT(*) FILTER (WHERE tier = 'premium')::int AS premium,
           COALESCE(ROUND(AVG(quality_score)), 0)::int AS avg_score
         FROM leads`),
    query(`SELECT vertical, COUNT(*)::int AS n FROM leads GROUP BY vertical ORDER BY n DESC`),
    query(`SELECT lead_type, COUNT(*)::int AS n FROM leads GROUP BY lead_type ORDER BY n DESC`),
    one(`SELECT
           COUNT(*) FILTER (WHERE direction = 'out' AND kind IN ('campaign', 'direct') AND created_at > NOW() - INTERVAL '7 days')::int AS sent_7d,
           COUNT(*) FILTER (WHERE direction = 'out' AND kind IN ('campaign', 'direct') AND created_at > NOW() - INTERVAL '30 days')::int AS sent_30d,
           COUNT(*) FILTER (WHERE direction = 'in' AND kind IN ('reply', 'negative') AND created_at > NOW() - INTERVAL '30 days')::int AS replies_30d,
           COUNT(*) FILTER (WHERE direction = 'in' AND kind = 'reply' AND NOT handled)::int AS unhandled_replies,
           COUNT(*) FILTER (WHERE direction = 'in' AND kind = 'bounce' AND created_at > NOW() - INTERVAL '30 days')::int AS bounces_30d,
           COUNT(*) FILTER (WHERE direction = 'in' AND kind = 'unsubscribe' AND created_at > NOW() - INTERVAL '30 days')::int AS unsubscribes_30d
         FROM messages`),
    query(`SELECT id, status, stage, verticals, discovered, crawled, qualified, target_count, created_at, started_at, finished_at, schedule
           FROM scrape_jobs ORDER BY created_at DESC LIMIT 5`),
    query(`SELECT c.id, c.name, c.status, c.format,
             COUNT(cl.id)::int AS leads,
             COUNT(cl.id) FILTER (WHERE cl.last_sent_at IS NOT NULL)::int AS contacted,
             COUNT(cl.id) FILTER (WHERE cl.status = 'replied')::int AS replied
           FROM campaigns c LEFT JOIN campaign_leads cl ON cl.campaign_id = c.id
           WHERE c.status IN ('active', 'paused', 'draft') GROUP BY c.id ORDER BY c.updated_at DESC LIMIT 6`),
    query(`SELECT m.id, m.kind, m.from_email, m.subject, m.snippet, m.created_at, l.company
           FROM messages m LEFT JOIN leads l ON l.id = m.lead_id
           WHERE m.direction = 'in' AND m.kind IN ('reply', 'negative') ORDER BY m.created_at DESC LIMIT 6`),
    senderStatus(),
    connectionStatus(),
  ]);
  const rate = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  res.json({
    leads: { ...leadTotals, byVertical: byVertical.rows, byType: byType.rows },
    outreach: {
      ...outreach,
      reply_rate: rate(outreach.replies_30d, outreach.sent_30d),
      bounce_rate: rate(outreach.bounces_30d, outreach.sent_30d),
    },
    jobs: jobs.rows,
    campaigns: campaigns.rows,
    recentReplies: recentReplies.rows,
    sender,
    gmail: { connected: gmail.connected, email: gmail.email, status: gmail.status, lastError: gmail.lastError, expectedEmail: gmail.expectedEmail },
    labels: {
      verticals: Object.fromEntries(Object.entries(VERTICALS).map(([k, v]) => [k, v.label])),
      leadTypes: Object.fromEntries(Object.entries(LEAD_TYPES).map(([k, v]) => [k, v.label])),
    },
    timezone: settings.sending.timezone,
  });
});

export default r;
