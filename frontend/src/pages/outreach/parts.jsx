// Small pieces shared by the Outreach views, copied from RawLeads' OutreachTab.

// Source badges in the recipients table (map pin = Google Maps, globe = web & editorial, pen = added by you).
export const SRC_ICON = {
  google_maps: (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" /><circle cx="12" cy="10" r="3" /></svg>),
  google_search: (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><line x1="2" y1="12" x2="22" y2="12" /><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" /></svg>),
  manual: (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>),
};
export const srcCellClass = (src) => (src === 'manual' ? 'ig' : src === 'google_search' ? 'web' : 'maps');

export const ORANGE_BG = 'linear-gradient(180deg,#e0793f,#c5602c 55%,#a44f24)';
const ON_SHADOW = 'inset 0 1px 0 rgba(255,226,192,.5),inset 0 -1px 2px rgba(0,0,0,.35),0 0 9px rgba(224,121,63,.4)';

/** Builder / Plain Text switch. `boxed` is the Templates editor's version (bordered), otherwise Send's. */
export function ModeToggle({ rawMode, onChange, boxed = false }) {
  return (
    <div style={boxed
      ? { display: 'flex', background: 'var(--glass)', border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden', flexShrink: 0 }
      : { display: 'flex', background: 'var(--glass)', borderRadius: 8, padding: 3, gap: 3, flexShrink: 0 }}
    >
      {[['builder', 'Builder'], ['raw', 'Plain Text']].map(([k, l]) => {
        const on = (k === 'raw') === rawMode;
        return (
          <button key={k} type="button" onClick={() => onChange(k === 'raw')} aria-pressed={on} style={{
            padding: boxed ? '6px 16px' : '5px 14px', borderRadius: boxed ? 0 : 6, fontSize: 12, fontWeight: 600,
            border: 'none', cursor: 'pointer', transition: 'all .15s',
            background: on ? ORANGE_BG : 'transparent',
            textShadow: on ? '0 1px 1px rgba(74,28,8,.5)' : 'none',
            boxShadow: on ? ON_SHADOW : 'none',
            color: on ? '#fff8f0' : 'var(--muted)',
          }}>{l}</button>
        );
      })}
    </div>
  );
}

/** A clickable merge tag, in RawLeads' lit-orange style. */
export function MergeTag({ tag, onClick, title }) {
  return (
    <span role="button" tabIndex={0} title={title} onClick={onClick} onKeyDown={(e) => { if (e.key === 'Enter') onClick?.(); }} style={{
      fontSize: 10, cursor: 'pointer', padding: '2px 7px', borderRadius: 4,
      background: 'var(--teal-glow)', color: 'var(--teal)', border: '1px solid var(--border-teal)', textShadow: '0 0 6px rgba(224,121,63,.4)', boxShadow: 'inset 0 1px 0 rgba(255,228,196,.18),inset 0 -1px 1px rgba(0,0,0,.25)',
    }}>{tag}</span>
  );
}

export const panelLabel = { fontSize: 10, fontWeight: 700, letterSpacing: '.1em', color: 'var(--muted)' };

/** Gmail-style reading pane: subject, sender row, then the email. */
export function ReadingPane({ subject, fromName, fromEmail, to, children, bodyStyle, onBodyClick, compact = false }) {
  const initial = (fromName || 'H').trim()[0]?.toUpperCase() || 'H';
  return (
    <div style={{ borderRadius: 10, overflow: 'hidden', border: '1px solid var(--border)', boxShadow: '0 4px 24px rgba(0,0,0,.5)' }}>
      <div style={{ background: 'var(--surf)', borderBottom: '1px solid var(--border)' }}>
        <div style={{ padding: compact ? '12px 16px 0' : '14px 20px 0', display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontFamily: 'inherit', fontSize: compact ? 16 : 17, fontWeight: 600, color: 'var(--text)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', letterSpacing: '-.01em' }}>
            {subject || <span style={{ color: 'var(--muted)', fontWeight: 400 }}>(no subject)</span>}
          </span>
          <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.1em', color: 'var(--muted)', flexShrink: 0, textTransform: 'uppercase' }}>Inbox</span>
        </div>
        <div style={{ padding: compact ? '8px 16px 11px' : '10px 20px 13px', display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ width: 34, height: 34, borderRadius: '50%', background: ORANGE_BG, boxShadow: '0 0 8px rgba(216,108,45,.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <span style={{ color: '#fff8f0', fontSize: 14, fontWeight: 700, textShadow: '0 1px 2px rgba(80,30,0,.5)' }}>{initial}</span>
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, color: 'var(--text)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {fromName || 'Human Studios'}
              <span style={{ fontWeight: 400, color: 'var(--muted)', fontSize: 12, marginLeft: 6 }}>&lt;{fromEmail || 'hello@humanstudios.co'}&gt;</span>
            </div>
            <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>to {to || 'recipient'}</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
            <span style={{ fontSize: 11, color: 'var(--muted)' }}>just now</span>
            <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6" fill="var(--muted)" /><circle cx="12" cy="12" r="1.6" fill="var(--muted)" /><circle cx="19" cy="12" r="1.6" fill="var(--muted)" /></svg>
          </div>
        </div>
      </div>
      <div style={{ maxHeight: 'calc(100vh - 360px)', minHeight: 420, overflowY: 'auto', background: '#f6f8fc', ...bodyStyle }} onClick={onBodyClick}>
        {children}
      </div>
    </div>
  );
}

/** A plain-text email exactly as Gmail shows it: dark text on white, links underlined. */
export function PlainEmailBody({ text, placeholder }) {
  if (!text) {
    return <div style={{ padding: 24, fontFamily: 'Arial, Helvetica, sans-serif', fontSize: 14, color: '#80868b' }}>{placeholder || 'Your email will appear here…'}</div>;
  }
  const parts = String(text).split(/(https?:\/\/[^\s<>()]+[^\s<>().,!?;:'"])/g);
  return (
    <div style={{ background: '#fff', minHeight: 420, padding: '22px 24px 28px', fontFamily: 'Arial, Helvetica, sans-serif', fontSize: 14, lineHeight: 1.55, color: '#202124', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {parts.map((p, i) => (i % 2 === 1
        ? <span key={i} style={{ color: '#1a0dab', textDecoration: 'underline' }}>{p}</span>
        : <span key={i}>{p}</span>))}
    </div>
  );
}

const LINT_TONE = { error: '#e05252', warn: '#d4a54a', info: 'var(--muted)' };

/** What the inbox checker thinks of the email: errors stop sending, warnings are advice. */
export function InboxCheck({ lint, issues, loading, error }) {
  const all = [];
  const seen = new Set();
  for (const i of [...(issues || []), ...(lint?.issues || [])]) {
    if (i.code === 'html' || seen.has(i.message)) continue;
    seen.add(i.message);
    all.push(i);
  }
  all.sort((a, b) => ['error', 'warn', 'info'].indexOf(a.level) - ['error', 'warn', 'info'].indexOf(b.level));
  return (
    <div className="glass" style={{ padding: '12px 14px', marginTop: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: all.length || error ? 8 : 0 }}>
        <span style={panelLabel}>INBOX CHECK</span>
        {loading
          ? <span className="spin" style={{ width: 12, height: 12 }} />
          : lint && <span style={{ fontSize: 11, fontWeight: 700, color: all.some((i) => i.level === 'error') ? '#e05252' : lint.score >= 85 ? 'var(--teal)' : '#d4a54a' }}>
            {all.some((i) => i.level === 'error') ? 'Fix before sending' : lint.score >= 85 ? 'Reads like a personal email' : 'Could look like marketing'}
          </span>}
      </div>
      {error && <div style={{ fontSize: 12, color: '#e05252', lineHeight: 1.5 }}>{error}</div>}
      {!error && !all.length && lint && <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 6 }}>✓ No spam triggers found. Opt-out line and unsubscribe link are added to every email.</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        {all.map((i) => (
          <div key={i.message} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, lineHeight: 1.5, color: 'var(--text)' }}>
            <span style={{ width: 7, height: 7, borderRadius: '50%', background: LINT_TONE[i.level], boxShadow: i.level === 'info' ? 'none' : `0 0 6px ${LINT_TONE[i.level]}`, flexShrink: 0, marginTop: 5 }} />
            <span style={{ color: i.level === 'info' ? 'var(--muted)' : 'var(--text)' }}>{i.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function fmtWhen(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  // Sydney time: the studio, its leads and the sending hours are all in Sydney.
  return d.toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Australia/Sydney' });
}
