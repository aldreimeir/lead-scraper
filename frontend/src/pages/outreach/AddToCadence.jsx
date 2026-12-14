// "Add to cadence" on the Leads page: puts the selected leads into a cadence (a draft, running or
// paused one), or into a new one started from a Human Studios sequence.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, post } from '../../api.js';
import { Modal, useToast } from '../../components/ui.jsx';
import { AddResult } from './CadencePage.jsx';
import { CadenceStatus, StepStrip } from './cadenceParts.jsx';

export default function AddToCadenceModal({ open, onClose, leadIds, onDone }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [data, setData] = useState(null);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!open) return;
    setResult(null);
    api('/cadences').then((d) => {
      setData(d);
      const live = d.cadences.filter((c) => c.status !== 'completed');
      setPick(live[0] ? String(live[0].id) : `new:${d.templates[0]?.key || 'blank'}`);
    }).catch((e) => toast(e.message, 'bad'));
  }, [open, toast]);

  async function add() {
    setBusy(true);
    let id = pick;
    try {
      if (pick.startsWith('new:')) id = String((await post('/cadences', { template: pick.slice(4) })).cadence.id);
      const r = await post(`/cadences/${id}/people`, { lead_ids: leadIds });
      setResult({ ...r, cadenceId: id });
      onDone?.();
    } catch (e) {
      if (e.data?.skipped) setResult({ added: 0, skipped: e.data.skipped, warnings: [], message: e.message, cadenceId: id.startsWith('new:') ? null : id });
      else toast(e.message, 'bad');
    } finally { setBusy(false); }
  }

  const live = (data?.cadences || []).filter((c) => c.status !== 'completed');
  const count = leadIds.length;
  const option = (value, title, sub, extra) => (
    <label key={value} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '10px 12px', border: '1px solid var(--border)', cursor: 'pointer', background: pick === value ? 'var(--select-bg)' : 'transparent' }}>
      <input type="radio" name="add-to-cadence" checked={pick === value} onChange={() => setPick(value)} style={{ marginTop: 3, accentColor: 'var(--teal)' }} />
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{title}{extra}</span>
        <span style={{ display: 'block', fontSize: 12, color: 'var(--muted)', marginTop: 3 }}>{sub}</span>
      </span>
    </label>
  );
  return (
    <Modal open={open} onClose={onClose} title={`Add ${count} lead${count === 1 ? '' : 's'} to a cadence`}
      subtitle="Each starts at step 1 on their own clock and stops as soon as they reply. Leads who can’t be contacted right now are left out, with the reason."
      footer={result ? (
        <>
          {result.cadenceId && <button type="button" className="btn" onClick={() => { onClose(); navigate(`/outreach/cadences/${result.cadenceId}`); }}>Open the cadence</button>}
          <button type="button" className="btn btn-teal" onClick={onClose}>Done</button>
        </>
      ) : (
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-teal" disabled={busy || !pick || !data} onClick={add}>{busy ? 'Adding…' : `Add ${count} lead${count === 1 ? '' : 's'}`}</button>
        </>
      )}>
      {result ? <AddResult result={result} /> : !data ? <div style={{ textAlign: 'center', padding: 20 }}><span className="spin" /></div> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {live.map((c) => option(
            String(c.id), c.name,
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><StepStrip steps={c.steps} /> · {c.counts.active + c.counts.paused} in it now</span>,
            <CadenceStatus status={c.status} />,
          ))}
          <div className="flabel" style={{ marginTop: live.length ? 10 : 0 }}>{live.length ? 'Or start a new one (a draft: nothing goes out until you press Start)' : 'Start a new cadence (a draft: nothing goes out until you press Start)'}</div>
          {data.templates.map((t) => option(`new:${t.key}`, t.name, `${t.steps} emails. ${t.description}`))}
        </div>
      )}
    </Modal>
  );
}
