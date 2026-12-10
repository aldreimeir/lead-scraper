import { query } from './db.js';

// Every tunable lives here with a conservative, deliverability-first default.
export const DEFAULT_SETTINGS = {
  sender: {
    from_name: '', // empty = use the Gmail account's display name
    first_name: '', // used for {{sender_first_name}} in sign-offs
    signature: 'Human Studios\nCreative & brand studio, Sydney\nhumanstudios.co',
    reply_to: '',
  },
  compliance: {
    // Australian Spam Act 2003 requires a functional unsubscribe facility. A reply-based
    // opt-out reads like a normal 1:1 email and keeps the body free of extra links.
    include_opt_out: true,
    opt_out_text: 'If this isn\'t relevant, just reply "unsubscribe" and I won\'t contact you again.',
    // RFC 8058 one-click header. Lets Gmail/Outlook offer "Unsubscribe" instead of "Report spam".
    list_unsubscribe_header: true,
    skip_no_solicit: true,
  },
  sending: {
    paused: false,
    auto_paused_reason: '',
    timezone: 'Australia/Sydney',
    days: [1, 2, 3, 4, 5], // Mon-Fri (0 = Sunday)
    start_time: '08:30',
    end_time: '17:00',
    daily_cap: 40,
    hourly_cap: 12,
    min_delay_sec: 75,
    max_delay_sec: 900,
    spread_evenly: true,
    warmup_enabled: true,
    warmup_start_cap: 10,
    warmup_increment: 3,
    per_domain_daily_cap: 2,
    bounce_pause_rate: 0.05,
  },
  scraper: {
    respect_robots: false,
    blocked_domains: [],
  },
};

let cache = null;
let cacheAt = 0;

function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }

function deepMerge(base, patch) {
  if (!isObj(base) || !isObj(patch)) return patch === undefined ? base : patch;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = isObj(v) && isObj(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

export async function getSettings({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cacheAt < 5000) return cache;
  const { rows } = await query("SELECT key, value FROM settings WHERE key NOT LIKE 'state:%'");
  let merged = structuredClone(DEFAULT_SETTINGS);
  for (const r of rows) {
    if (r.key in merged) merged[r.key] = deepMerge(merged[r.key], r.value);
    else merged[r.key] = r.value;
  }
  cache = merged;
  cacheAt = Date.now();
  return merged;
}

const LIMITS = {
  'sending.daily_cap': [1, 500],
  'sending.hourly_cap': [1, 100],
  'sending.min_delay_sec': [20, 3600],
  'sending.max_delay_sec': [30, 7200],
  'sending.warmup_start_cap': [1, 200],
  'sending.warmup_increment': [0, 50],
  'sending.per_domain_daily_cap': [1, 20],
  'sending.bounce_pause_rate': [0.01, 0.5],
};

function clampPatch(section, patch) {
  const out = { ...patch };
  for (const [k, v] of Object.entries(out)) {
    const lim = LIMITS[`${section}.${k}`];
    if (lim && v !== undefined && v !== null) {
      const n = Number(v);
      out[k] = Number.isFinite(n) ? Math.min(lim[1], Math.max(lim[0], n)) : DEFAULT_SETTINGS[section][k];
    }
  }
  if (section === 'compliance') {
    // Spam Act 2003 s18: every commercial email needs a working unsubscribe facility. Always on.
    if ('include_opt_out' in out) out.include_opt_out = true;
    if ('opt_out_text' in out) {
      const t = String(out.opt_out_text || '').trim().slice(0, 300);
      out.opt_out_text = /unsubscribe|opt[ -]?out|remove|stop/i.test(t) ? t : DEFAULT_SETTINGS.compliance.opt_out_text;
    }
  }
  if (section === 'sender') {
    if ('from_name' in out) out.from_name = String(out.from_name || '').replace(/[<>"\r\n]/g, '').trim().slice(0, 80);
    if ('reply_to' in out) out.reply_to = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(out.reply_to || '').trim()) ? String(out.reply_to).trim() : '';
    if ('signature' in out) out.signature = String(out.signature || '').slice(0, 1000);
    if ('first_name' in out) out.first_name = String(out.first_name || '').replace(/[<>{}\r\n]/g, '').trim().slice(0, 40);
  }
  if (section === 'scraper' && 'blocked_domains' in out) {
    out.blocked_domains = (Array.isArray(out.blocked_domains) ? out.blocked_domains : String(out.blocked_domains || '').split(/[\s,]+/))
      .map((d) => String(d).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '').trim())
      .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)).slice(0, 2000);
  }
  if (section === 'sending') {
    for (const t of ['start_time', 'end_time']) {
      if (t in out && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(out[t]))) delete out[t];
    }
    if ('days' in out) {
      out.days = Array.isArray(out.days)
        ? [...new Set(out.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
        : DEFAULT_SETTINGS.sending.days;
    }
  }
  return out;
}

export async function updateSettings(patch) {
  const current = await getSettings({ fresh: true });
  for (const [section, value] of Object.entries(patch || {})) {
    if (!(section in DEFAULT_SETTINGS) || !isObj(value)) continue;
    const next = deepMerge(current[section], clampPatch(section, value));
    if (section === 'sending') {
      if (next.max_delay_sec < next.min_delay_sec) next.max_delay_sec = next.min_delay_sec;
      if (!next.days?.length) next.days = DEFAULT_SETTINGS.sending.days;
      if (next.end_time <= next.start_time) next.end_time = DEFAULT_SETTINGS.sending.end_time;
    }
    // eslint-disable-next-line no-await-in-loop
    await query(
      `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [section, JSON.stringify(next)],
    );
  }
  cache = null;
  return getSettings({ fresh: true });
}

// Internal state (not user-facing settings) stored in the same table.
export async function getState(key, fallback = null) {
  const { rows } = await query('SELECT value FROM settings WHERE key = $1', [`state:${key}`]);
  return rows[0] ? rows[0].value : fallback;
}

export async function setState(key, value) {
  await query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [`state:${key}`, JSON.stringify(value)],
  );
}

export function invalidateSettingsCache() { cache = null; }
