// Small pieces shared by Outreach → Cadences and each person's progress panel.
import { IconInstagram, IconLinkedin, IconMail, IconPhone, IconTask } from '../../components/Icons.jsx';

export const KIND_LABEL = { email: 'Email', call: 'Call', linkedin: 'LinkedIn message', instagram: 'Instagram message', task: 'Task' };
export const KIND_SHORT = { email: 'Email', call: 'Call', linkedin: 'LinkedIn', instagram: 'Instagram', task: 'Task' };
const KIND_ICON = { email: IconMail, call: IconPhone, linkedin: IconLinkedin, instagram: IconInstagram, task: IconTask };

export function KindIcon({ kind, size = 14, style }) {
  const Icon = KIND_ICON[kind] || IconTask;
  return <Icon size={size} style={{ flexShrink: 0, ...style }} />;
}

// The same status colours as History: blue for in progress, green for replied, gold to look at, red for problems.
export const STATE_STYLE = {
  waiting: { background: 'rgba(var(--accent-rgb),.08)', color: 'var(--teal)' },
  task_due: { background: 'rgba(200,164,74,.14)', color: 'var(--yellow)' },
  paused: { background: 'rgba(200,164,74,.14)', color: 'var(--yellow)' },
  replied: { background: 'rgba(127,143,106,.15)', color: 'var(--green)' },
  finished: { background: 'rgba(116,116,116,.14)', color: 'var(--dim)' },
  opted_out: { background: 'rgba(200,164,74,.14)', color: 'var(--yellow)' },
  bounced: { background: 'rgba(208,80,80,.12)', color: 'var(--red)' },
  failed: { background: 'rgba(208,80,80,.12)', color: 'var(--red)' },
  removed: { background: 'rgba(116,116,116,.14)', color: 'var(--muted)' },
  skipped: { background: 'rgba(116,116,116,.14)', color: 'var(--muted)' },
};
export const STATE_LABEL = {
  waiting: 'in cadence', task_due: 'task due', paused: 'paused', replied: 'replied', finished: 'finished', opted_out: 'opted out',
  bounced: 'bounced', failed: 'failed', removed: 'removed', skipped: 'skipped',
};

export function StateBadge({ state }) {
  return (
    <span style={{ display: 'inline-block', padding: '2px 8px', fontSize: 11, whiteSpace: 'nowrap', ...(STATE_STYLE[state] || STATE_STYLE.waiting) }}>
      {STATE_LABEL[state] || state}
    </span>
  );
}

export const CADENCE_STATUS = {
  draft: { label: 'Draft', style: { background: 'rgba(116,116,116,.14)', color: 'var(--dim)' } },
  active: { label: 'Running', style: { background: 'rgba(127,143,106,.15)', color: 'var(--green)' } },
  paused: { label: 'Paused', style: { background: 'rgba(200,164,74,.14)', color: 'var(--yellow)' } },
  completed: { label: 'Ended', style: { background: 'rgba(116,116,116,.14)', color: 'var(--muted)' } },
};

export function CadenceStatus({ status }) {
  const s = CADENCE_STATUS[status] || CADENCE_STATUS.draft;
  return <span style={{ display: 'inline-block', padding: '2px 8px', fontSize: 11, whiteSpace: 'nowrap', ...s.style }}>{s.label}</span>;
}

/** "Tue 16 Dec", in Sydney time. */
export function fmtDay(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Australia/Sydney' });
}

export const pct = (x) => (x == null ? '—' : `${(x * 100).toFixed(x > 0 && x < 0.1 ? 1 : 0)}%`);

/** The steps as a row of small icons with their day: "Day 1 ✉ · Day 2 ☎ · Day 5 ✉". */
export function StepStrip({ steps = [] }) {
  let day = 1;
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, color: 'var(--muted)', fontSize: 11 }}>
      {steps.map((s, i) => {
        if (i) day += s.delay_days;
        return (
          <span key={i} title={`Day ${day}: ${KIND_LABEL[s.kind] || 'Task'}${s.versions > 1 ? ` (${s.versions} versions)` : ''}`}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: s.kind === 'email' ? 'var(--text)' : 'var(--muted)' }}>
            <KindIcon kind={s.kind} size={12} />
            {s.versions > 1 && <span style={{ fontSize: 10, fontWeight: 700 }}>A/B</span>}
          </span>
        );
      })}
    </span>
  );
}

/** Links for a task done by hand: their phone, Instagram, LinkedIn and website. */
export function ContactLinks({ phone, instagram, linkedin, website, size = 12 }) {
  const ig = instagram && (/^https?:\/\//.test(instagram) ? instagram : `https://www.instagram.com/${String(instagram).replace(/^@/, '')}/`);
  const li = linkedin && (/^https?:\/\//.test(linkedin) ? linkedin : null);
  const items = [
    phone && <a key="p" href={`tel:${String(phone).replace(/[^\d+]/g, '')}`} className="link">{phone}</a>,
    ig && <a key="i" href={ig} target="_blank" rel="noreferrer" className="link">Instagram</a>,
    li && <a key="l" href={li} target="_blank" rel="noreferrer" className="link">LinkedIn</a>,
    website && <a key="w" href={`https://${String(website).replace(/^https?:\/\//, '')}`} target="_blank" rel="noreferrer" className="link">{String(website).replace(/^https?:\/\//, '').replace(/\/$/, '')}</a>,
  ].filter(Boolean);
  if (!items.length) return null;
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '4px 12px', fontSize: size }}>{items}</span>
  );
}
