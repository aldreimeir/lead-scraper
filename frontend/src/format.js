const TZ = 'Australia/Sydney';

export function fmtDate(d, { time = true } = {}) {
  if (!d) return '—';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-AU', {
    timeZone: TZ, day: 'numeric', month: 'short', ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
    ...(time ? { hour: 'numeric', minute: '2-digit' } : {}),
  });
}

export function timeAgo(d) {
  if (!d) return '—';
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 0) return timeUntil(d);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)} d ago`;
  return fmtDate(d, { time: false });
}

export function timeUntil(d) {
  if (!d) return '—';
  const s = Math.round((new Date(d).getTime() - Date.now()) / 1000);
  if (s <= 0) return 'now';
  if (s < 3600) return `in ${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86400) return `in ${Math.round(s / 3600)} h`;
  return `in ${Math.round(s / 86400)} d`;
}

/** "7:00am", Sydney time. */
export function fmtClock(d) {
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '—';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-AU', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true })
    .formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.hour}:${p.minute}${String(p.dayPeriod || '').toLowerCase().replace(/[^a-z]/g, '')}`;
}

/** "Mon 14 Dec, 1:30am", Sydney time. */
export function fmtWhen(d) {
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.toLocaleDateString('en-AU', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '')}, ${fmtClock(date)}`;
}

/** "01:30" as the server stores it -> "1:30am". */
export function clockText(hhmm) {
  const [h, m] = String(hhmm || '0:0').split(':').map(Number);
  return `${h % 12 || 12}:${String(m || 0).padStart(2, '0')}${h < 12 ? 'am' : 'pm'}`;
}

export const n = (v) => (v == null ? '—' : Number(v).toLocaleString('en-AU'));
export const pct = (v) => (v == null ? '—' : `${Number(v).toLocaleString('en-AU', { maximumFractionDigits: 1 })}%`);
export const plural = (count, one, many = `${one}s`) => `${n(count)} ${count === 1 ? one : many}`;

export function hostname(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url || ''; }
}

export const STATUS_TONE = {
  new: 'neutral', contacted: 'info', replied: 'good', bounced: 'bad', unsubscribed: 'warn',
  pending: 'neutral', in_progress: 'info', completed: 'neutral', skipped: 'warn', failed: 'bad',
  draft: 'neutral', active: 'good', paused: 'warn',
  queued: 'neutral', running: 'info', done: 'good', cancelled: 'warn',
  reply: 'good', negative: 'warn', unsubscribe: 'warn', bounce: 'bad', soft_bounce: 'warn', auto_reply: 'neutral', complaint: 'bad',
  booked: 'good', confirmed: 'good', held: 'neutral',
};

export const STATUS_LABEL = {
  in_progress: 'In sequence', pending: 'Waiting', soft_bounce: 'Soft bounce', auto_reply: 'Auto-reply', negative: 'Not interested',
  unsubscribe: 'Unsubscribe', reply: 'Reply', bounce: 'Bounce', complaint: 'Called it spam',
  booked: 'Booked a call', confirmed: 'Upcoming', held: 'Held',
};

export const label = (s) => STATUS_LABEL[s] || (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ') : '—');

export const TIER_LABEL = { luxury: 'Luxury', premium: 'Premium', mid: 'Contemporary', civic: 'Civic' };
export const ROLE_LABEL = {
  marketing: 'Marketing / PR', personal: 'Person', general: 'General inbox', sales: 'Sales / wholesale', support: 'Customer care',
  other: 'Other', third_party: 'Other domain',
};

// Where a lead came from (leads.source).
export const SOURCE_LABEL = {
  overture: 'Sydney business directory', google_places: 'Google Places', serpapi: 'Google (SerpAPI)', serpapi_maps: 'Google Maps (SerpAPI)', brave: 'Brave Search',
  osm: 'OpenStreetMap', editorial: 'Sydney editorial', starter: 'Curated list', duckduckgo: 'DuckDuckGo', manual: 'Added by you', import: 'Imported list',
  distributor_line: 'Named on a brand’s site as its distributor',
};

export function shortUrl(url) {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, '')}${u.pathname !== '/' ? u.pathname.replace(/\/$/, '') : ''}`;
  } catch {
    return url || '';
  }
}
