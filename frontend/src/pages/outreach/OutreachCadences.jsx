// Outreach → Cadences: sequences of emails and tasks done by hand (calls, LinkedIn and Instagram
// messages), like Salesloft's. This page lists them with today's tasks; one cadence opens in
// CadencePage (steps with A/B versions, people, results).
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, post } from '../../api.js';
import { usePoll } from '../../hooks.js';
import { Modal, useToast } from '../../components/ui.jsx';
import PersonProgress from '../../components/PersonProgress.jsx';
import CadencePage from './CadencePage.jsx';
import TasksDue from './TasksDue.jsx';
import { CadenceStatus, StepStrip, pct } from './cadenceParts.jsx';

export function NewCadenceModal({ open, onClose, templates }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [name, setName] = useState('');
  const [from, setFrom] = useState('brands');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setName(''); setFrom(templates?.[0]?.key || 'brands'); } }, [open, templates]);
  async function create() {
    setBusy(true);
    try {
      const r = await post('/cadences', { name: name.trim(), template: from });
      onClose();
      navigate(`/outreach/cadences/${r.cadence.id}`);
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  }
  const options = [...(templates || []).map((t) => ({ key: t.key, name: t.name, note: `${t.steps} emails. ${t.description}` })),
    { key: 'blank', name: 'Start from scratch', note: 'One empty email: add the steps yourself.' }];
  return (
    <Modal open={open} onClose={onClose} title="New cadence"
      subtitle="Start from one of the Human Studios sequences and change it as you like. Nothing goes out until you add people and press Start."
      footer={(
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-teal" disabled={busy} onClick={create}>{busy ? 'Creating…' : 'Create cadence'}</button>
        </>
      )}>
      <label className="flabel" htmlFor="cad-name">Name</label>
      <input id="cad-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={options.find((o) => o.key === from)?.name || 'Cadence name'} style={{ width: '100%' }} autoFocus
        onKeyDown={(e) => { if (e.key === 'Enter') create(); }} />
      <div className="flabel" style={{ marginTop: 16 }}>Start from</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {options.map((o) => (
          <label key={o.key} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '10px 12px', border: '1px solid var(--border)', cursor: 'pointer', background: from === o.key ? 'var(--select-bg)' : 'transparent' }}>
            <input type="radio" name="cad-from" checked={from === o.key} onChange={() => setFrom(o.key)} style={{ marginTop: 3, accentColor: 'var(--teal)' }} />
            <span>
              <span style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{o.name}</span>
              <span style={{ display: 'block', fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>{o.note}</span>
            </span>
          </label>
        ))}
      </div>
    </Modal>
  );
}

function CadenceList() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [err, setErr] = useState('');
  const [creating, setCreating] = useState(false);
  const [person, setPerson] = useState(null);
  const [showEnded, setShowEnded] = useState(false);

  const load = useCallback(async () => {
    try {
      const [list, due] = await Promise.all([api('/cadences'), api('/cadences/tasks')]);
      setData(list); setTasks(due.tasks); setErr('');
    } catch (e) { setErr(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  usePoll(load, 30000, true);

  if (!data && !err) return <div style={{ textAlign: 'center', padding: 40 }}><span className="spin" /></div>;
  const cadences = data?.cadences || [];
  const live = cadences.filter((c) => c.status !== 'completed');
  const ended = cadences.filter((c) => c.status === 'completed');

  const row = (c) => (
    <tr key={c.id} className="clickable" style={{ borderBottom: '1px solid var(--border)', cursor: 'pointer' }} onClick={() => navigate(`/outreach/cadences/${c.id}`)}>
      <td style={{ padding: '10px 12px' }}>
        <Link to={`/outreach/cadences/${c.id}`} className="no-underline" style={{ color: 'var(--text)', fontWeight: 600 }} onClick={(e) => e.stopPropagation()}>{c.name}</Link>
        <div style={{ marginTop: 4 }}><StepStrip steps={c.steps} /></div>
      </td>
      <td style={{ padding: '10px 12px' }}><CadenceStatus status={c.status} /></td>
      <td style={{ padding: '10px 12px', color: 'var(--text)', fontVariantNumeric: 'tabular-nums' }}>
        {c.counts.active + c.counts.paused}
        <span style={{ color: 'var(--muted)' }}> of {c.counts.people}</span>
      </td>
      <td style={{ padding: '10px 12px', fontVariantNumeric: 'tabular-nums', color: c.counts.tasks_due ? 'var(--yellow)' : 'var(--muted)' }}>{c.counts.tasks_due || '—'}</td>
      <td style={{ padding: '10px 12px', fontVariantNumeric: 'tabular-nums', color: 'var(--text)' }}>{c.counts.emails_sent}</td>
      <td style={{ padding: '10px 12px', fontVariantNumeric: 'tabular-nums', color: 'var(--text)' }}>
        {c.counts.replied}<span style={{ color: 'var(--muted)' }}>{c.reply_rate != null ? ` · ${pct(c.reply_rate)}` : ''}</span>
      </td>
    </tr>
  );

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 260 }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)', marginBottom: 4 }}>Cadences</h3>
          <p style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.5, maxWidth: 680 }}>
            A sequence of emails and tasks you do yourself (a call, a LinkedIn or Instagram message), spread over days. Each person moves through it
            on their own clock and stops as soon as they reply. Emails go out through the same careful sender as everything else; test two versions of an email to see which gets more replies.
          </p>
        </div>
        <button type="button" className="btn btn-teal" onClick={() => setCreating(true)}>New cadence</button>
      </div>
      {err && <div className="err-bar">{err}</div>}

      <TasksDue tasks={tasks} onOpen={setPerson} onChanged={load} />

      {live.length === 0 && !ended.length ? (
        <div className="glass" style={{ padding: '32px 20px', textAlign: 'center', color: 'var(--muted)', fontSize: 13, lineHeight: 1.6 }}>
          No cadences yet. A good first one: email on day 1, a call on day 3, a follow-up email on day 6.
          <div style={{ marginTop: 12 }}><button type="button" className="btn btn-teal" onClick={() => setCreating(true)}>Create your first cadence</button></div>
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)' }}>
                {['Cadence', 'Status', 'In it now', 'Tasks due', 'Emails sent', 'Replied'].map((h) => (
                  <th key={h} style={{ padding: '8px 12px', textAlign: 'left', color: 'var(--muted)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {live.map(row)}
              {showEnded && ended.map(row)}
            </tbody>
          </table>
          {ended.length > 0 && (
            <button type="button" className="btn btn-sm" style={{ marginTop: 12 }} onClick={() => setShowEnded((x) => !x)}>
              {showEnded ? 'Hide ended cadences' : `Show ended cadences (${ended.length})`}
            </button>
          )}
        </div>
      )}

      <NewCadenceModal open={creating} onClose={() => setCreating(false)} templates={data?.templates} />
      {person && <PersonProgress clId={person} onClose={() => setPerson(null)} onChanged={load} />}
    </div>
  );
}

export default function OutreachCadences({ cadenceId }) {
  return cadenceId ? <CadencePage id={cadenceId} /> : <CadenceList />;
}

