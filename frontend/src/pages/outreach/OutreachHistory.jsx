// Outreach → History: RawLeads' send history table, one row per lead, plus the send queue
// (what's waiting, today's count against the cap, when it'll be done) with pause, resume and cancel.
// Clicking a row opens that person's progress: every email, reply and step (?person=<id> opens one).
import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, qs } from '../../api.js';
import { usePoll } from '../../hooks.js';
import PersonProgress from '../../components/PersonProgress.jsx';
import { fmtWhen } from './parts.jsx';
import { FileMark } from './attachments.jsx';

const FILTERS = [
  ['', 'All', 'all'], ['queued', 'Queued', 'queued'], ['sent', 'Sent', 'sent'], ['replied', 'Replied', 'replied'],
  ['bounced', 'Bounced', 'bounced'], ['opted_out', 'Opted out', 'opted_out'], ['problems', 'Problems', 'problems'], ['cancelled', 'Cancelled', 'cancelled'],
];
const STATUS_STYLE = {
  sent: { background: 'rgba(var(--accent-rgb),.08)', color: 'var(--teal)' },
  replied: { background: 'rgba(127,143,106,.15)', color: 'var(--green)' },
  queued: { background: 'rgba(116,116,116,.14)', color: 'var(--dim)' },
  paused: { background: 'rgba(200,164,74,.14)', color: 'var(--yellow)' },
  opted_out: { background: 'rgba(200,164,74,.14)', color: 'var(--yellow)' },
  bounced: { background: 'rgba(208,80,80,.12)', color: 'var(--red)' },
  failed: { background: 'rgba(208,80,80,.12)', color: 'var(--red)' },
  skipped: { background: 'rgba(116,116,116,.14)', color: 'var(--muted)' },
  cancelled: { background: 'rgba(116,116,116,.14)', color: 'var(--muted)' },
};
const STATUS_LABEL = { opted_out: 'opted out' };

function senderLine(s) {
  if (!s) return '';
  if (!s.connected) return 'Not connected';
  if (s.paused) return s.pausedReason ? `Paused: ${s.pausedReason}` : 'Paused';
  if (s.authHold) return s.authHold.reason;
  if (s.blockedUntil) return 'Gmail’s daily limit reached; resumes tomorrow';
  if (s.dayOff) return `No emails today: ${s.dayOff}${s.nextWindowOpen ? `; next ${fmtWhen(s.nextWindowOpen)}` : ''}`;
  if (!s.windowOpen) return `Outside sending hours${s.nextWindowOpen ? `; next ${fmtWhen(s.nextWindowOpen)}` : ''}`;
  if (s.sentToday >= s.dailyCap) return 'Today’s limit reached; continues tomorrow';
  if (s.careful?.on) return 'Careful mode: half the usual emails, follow-ups wait, personal first emails only (see Reputation)';
  if (s.dueNow > 0) return 'Sending';
  return 'Ready';
}

export default function OutreachHistory() {
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [status, setStatus] = useState(null);
  const [filter, setFilter] = useState(() => (FILTERS.some(([k]) => k && k === params.get('status')) ? params.get('status') : ''));
  const campaign = params.get('campaign') || '';
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [person, setPerson] = useState(() => (/^\d+$/.test(params.get('person') || '') ? Number(params.get('person')) : null));
  const closePerson = () => {
    setPerson(null);
    if (params.get('person')) setParams((p) => { p.delete('person'); return p; }, { replace: true });
  };

  const load = useCallback(async () => {
    const [h, q] = await Promise.all([
      api(`/outreach/history${qs({ status: filter, search: search.trim(), page, campaign })}`),
      api('/outreach/queue'),
    ]);
    setData(h); setStatus(q.status); setErr('');
  }, [filter, search, page, campaign]);

  useEffect(() => {
    const t = setTimeout(() => { load().catch(() => setErr('Failed to load history')).finally(() => setLoading(false)); }, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, search]);
  usePoll(load, 15000, Boolean(data?.queue?.queued || data?.queue?.follow_ups));

  async function act(key, fn) {
    setBusy(key); setErr('');
    try { await fn(); await load(); } catch (e) { setErr(e.message); } finally { setBusy(''); }
  }
  const pause = () => act('pause', () => api('/sending/pause', { method: 'POST' }));
  const resume = () => act('pause', () => api('/sending/resume', { method: 'POST' }));
  const cancelOne = (id) => act(`c${id}`, () => api(`/outreach/history/${id}/cancel`, { method: 'POST' }));
  // Cadences look after their own people (Outreach → Cadences), so "Cancel queued" leaves them.
  const cancellable = Math.max(0, (data?.queue?.queued || 0) - (data?.queue?.queued_cadence || 0));
  const clearQueue = () => {
    const n = cancellable;
    const cadenceNote = data?.queue?.queued_cadence ? ' Cadences aren’t affected: pause or end them in Cadences.' : '';
    if (!window.confirm(`Cancel the ${n} email${n !== 1 ? 's' : ''} waiting to go out? Emails already sent (and their follow-ups) are kept.${cadenceNote}`)) return;
    act('clear', () => api('/outreach/queue/clear', { method: 'POST', body: { follow_ups: false } }));
  };

  if (loading) return <div style={{ textAlign: 'center', padding: 40 }}><span className="spin" /></div>;

  const q = data?.queue;
  const rows = data?.sends || [];
  const counts = data?.counts || {};

  return (
    <div>
      <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)', marginBottom: 16 }}>Send History</h3>
      {err && <div className="err-bar">{err}</div>}

      {/* Send queue */}
      {q && (
        <div className="queue-strip" style={{ marginTop: 0, marginBottom: 16, flexWrap: 'wrap' }}>
          <div className="qlabel" style={{ minWidth: 0 }}>
            Queue <span className="rot">{q.queued} waiting</span>
            {q.follow_ups > 0 && <> · {q.follow_ups} follow-up{q.follow_ups !== 1 ? 's' : ''} due later</>}
            {' '}· {q.sent_today}/{q.daily_cap} sent today
            {q.queued > 0 && q.finish && <> · done by {q.finish.label}</>}
          </div>
          <div style={{ flex: 1, minWidth: 160, fontSize: 12, color: status?.paused || !status?.connected || status?.authHold ? 'var(--warn-ink)' : 'var(--muted)' }}>
            {senderLine(status)}
            {status && !status.connected && <> · <Link to="/outreach/settings" className="link">Connect</Link></>}
            {status?.connected && !status.paused && status.authHold && <> · <Link to="/outreach/settings" className="link">Open settings</Link></>}
            {status?.followUpsHeld && status.connected && <> · follow-ups wait until the inbox has been checked</>}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {status?.paused
              ? <button type="button" className="btn btn-sm btn-teal" disabled={busy === 'pause'} onClick={resume}>{busy === 'pause' ? '…' : 'Resume sending'}</button>
              : <button type="button" className="btn btn-sm" disabled={busy === 'pause'} onClick={pause}>{busy === 'pause' ? '…' : 'Pause sending'}</button>}
            {cancellable > 0 && <button type="button" className="btn btn-sm" style={{ color: 'var(--red)' }} disabled={busy === 'clear'} onClick={clearQueue}>Cancel queued</button>}
          </div>
        </div>
      )}

      {/* Filters */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
        <div className="pill-group">
          {FILTERS.map(([k, label, countKey]) => (
            <button key={k || 'all'} type="button" className={`pill${filter === k ? ' active' : ''}`} onClick={() => { setFilter(k); setPage(1); if (params.get('status')) setParams((p) => { p.delete('status'); return p; }, { replace: true }); }}>
              {label}{counts[countKey] != null && <span className="pill-count">{counts[countKey]}</span>}
            </button>
          ))}
        </div>
        {campaign && (
          <span className="chip">{rows[0]?.campaign_name || `Send #${campaign}`}
            <button type="button" className="chip-x" aria-label="Show all sends" onClick={() => { setParams((p) => { p.delete('campaign'); return p; }, { replace: true }); setPage(1); }}>×</button>
          </span>
        )}
        <input style={{ maxWidth: 220, fontSize: 13, marginLeft: 'auto' }} placeholder="Search email, brand or subject…" value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }} aria-label="Search history" />
      </div>

      {rows.length === 0
        ? (
          <div style={{ color: 'var(--muted)', fontSize: 13, padding: '32px 0', textAlign: 'center' }}>
            {filter || search ? 'Nothing matches.' : <>No emails sent yet. <Link to="/outreach" className="link">Send your first →</Link></>}
          </div>
        )
        : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)' }}>
                  {['Date', 'To', 'Subject', 'Status', 'Detail', ''].map((h, i) => (
                    <th key={h || i} style={{ padding: '8px 12px', textAlign: 'left', color: 'var(--muted)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="clickable" style={{ borderBottom: '1px solid var(--border)', cursor: 'pointer' }} onClick={() => setPerson(r.id)}
                    tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) setPerson(r.id); }}
                    title="See every email, reply and step for this person">
                    <td style={{ padding: '8px 12px', color: 'var(--muted)', whiteSpace: 'nowrap' }} title={r.sent_at ? 'Sent' : 'Queued'}>
                      {fmtWhen(r.sent_at || r.queued_at)}
                    </td>
                    <td style={{ padding: '8px 12px', color: 'var(--text)', minWidth: 150, overflowWrap: 'anywhere' }}>
                      {r.business_name ? <>{r.business_name} <span style={{ color: 'var(--muted)' }}>&lt;{r.to_email}&gt;</span></> : r.to_email || '—'}
                    </td>
                    <td style={{ padding: '8px 12px', color: 'var(--text)' }}>
                      {r.subject || '—'}
                      {r.files > 0 && <>{' '}<FileMark count={r.files} names={[`${r.files} file${r.files === 1 ? '' : 's'} ${r.sent_count ? 'sent' : 'attached'}`]} /></>}
                      {(r.cadence || r.designed || r.sent_count > 1) && (
                        <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                          {[r.cadence && `Cadence: ${r.campaign_name}`, r.designed && 'Designed', r.sent_count > 1 && `${r.sent_count} emails sent`].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '8px 12px' }}>
                      <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 0, fontSize: 11, fontWeight: 400, whiteSpace: 'nowrap', ...(STATUS_STYLE[r.status] || STATUS_STYLE.queued) }}>
                        {STATUS_LABEL[r.status] || r.status}
                      </span>
                    </td>
                    <td style={{ padding: '8px 12px', color: ['failed', 'bounced'].includes(r.status) ? 'var(--err-ink)' : 'var(--muted)', fontSize: 12, maxWidth: 320 }}>{r.detail || ''}</td>
                    <td style={{ padding: '8px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {r.can_cancel && (
                        <button type="button" className="btn btn-sm" disabled={busy === `c${r.id}`} onClick={(e) => { e.stopPropagation(); cancelOne(r.id); }}
                          title={r.cadence ? 'Take them out of the cadence: nothing more goes to them' : r.status === 'queued' || r.status === 'paused' ? 'Don’t send this email' : 'Don’t send the follow-up'}>
                          {r.cadence ? 'Remove' : r.status === 'sent' ? 'Stop follow-up' : 'Cancel'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

      {data?.pages > 1 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
          <button type="button" className="btn btn-sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>‹ Newer</button>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>Page {data.page} of {data.pages}</span>
          <button type="button" className="btn btn-sm" disabled={page >= data.pages} onClick={() => setPage((p) => p + 1)}>Older ›</button>
        </div>
      )}
      {person && <PersonProgress clId={person} onClose={closePerson} onChanged={() => load().catch(() => {})} />}
    </div>
  );
}
