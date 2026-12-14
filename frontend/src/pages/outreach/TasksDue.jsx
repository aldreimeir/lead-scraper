// Today's tasks done by hand (calls, LinkedIn and Instagram messages), across cadences or for one.
import { useState } from 'react';
import { post } from '../../api.js';
import { useToast } from '../../components/ui.jsx';
import { ContactLinks, KindIcon, fmtDay } from './cadenceParts.jsx';
import { panelLabel } from './parts.jsx';

/** Today's tasks done by hand: calls, LinkedIn and Instagram messages. */
export default function TasksDue({ tasks, onOpen, onChanged, showCadence = true }) {
  const toast = useToast();
  const [busy, setBusy] = useState('');
  if (!tasks?.length) return null;
  async function act(t, action) {
    setBusy(`${action}${t.id}`);
    try {
      await post(`/outreach/people/${t.id}/${action}`, {});
      toast(action === 'done' ? `${t.kind_label} with ${t.business_name || t.email} done.` : 'Skipped.');
      onChanged?.();
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(''); }
  }
  return (
    <div className="glass" style={{ padding: 16, marginBottom: 16 }}>
      <div style={{ ...panelLabel, marginBottom: 10 }}>TASKS DUE TODAY · {tasks.length}</div>
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {tasks.map((t) => (
          <div key={t.id} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '10px 0', borderTop: '1px solid var(--border)', flexWrap: 'wrap' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, width: 150, flexShrink: 0, fontSize: 13, color: 'var(--text)', fontWeight: 600 }}>
              <KindIcon kind={t.kind} size={14} /> {t.kind_label}
            </span>
            <div style={{ flex: 1, minWidth: 220 }}>
              <button type="button" onClick={() => onOpen(t.id)} style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', textAlign: 'left', fontSize: 13, color: 'var(--text)' }}>
                {t.business_name || t.email}{t.contact_name ? <span style={{ color: 'var(--muted)' }}> · {t.contact_name}</span> : null}
              </button>
              {t.notes && <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2, whiteSpace: 'pre-wrap' }}>{t.notes}</div>}
              <div style={{ marginTop: 4 }}><ContactLinks phone={t.phone} instagram={t.instagram} linkedin={t.linkedin} website={t.website} /></div>
            </div>
            <div style={{ fontSize: 11, color: t.overdue ? 'var(--red)' : 'var(--muted)', whiteSpace: 'nowrap', paddingTop: 2 }}>
              {showCadence && <div style={{ color: 'var(--muted)' }}>{t.cadence_name}</div>}
              {t.overdue ? `Overdue since ${fmtDay(t.due_at)}` : 'Due today'}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="btn btn-sm btn-teal" disabled={busy === `done${t.id}`} onClick={() => act(t, 'done')}>Done</button>
              <button type="button" className="btn btn-sm" disabled={busy === `skip${t.id}`} onClick={() => act(t, 'skip')}>Skip</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

