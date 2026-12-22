// One person's progress through a cadence (or a "Send to N leads" send): where they're up to, every
// email they got (the exact words, and which A/B version), their replies, tasks done by hand, and what
// happens next. Opens when an email is clicked in History, in a cadence's People list or on a lead.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, post } from '../api.js';
import { Drawer, ConfirmButton, useToast } from './ui.jsx';
import {
  KindIcon, StateBadge, ContactLinks, fmtDay,
} from '../pages/outreach/cadenceParts.jsx';
import { fmtWhen, panelLabel } from '../pages/outreach/parts.jsx';
import { SentFiles } from '../pages/outreach/attachments.jsx';

const IN_LABEL = {
  reply: 'Replied', negative: 'Replied: not interested', unsubscribe: 'Asked to unsubscribe', complaint: 'Called it spam',
  bounce: 'Bounced', soft_bounce: 'Temporary bounce (mailbox full or busy)', auto_reply: 'Out-of-office reply',
};
const IN_TONE = { reply: 'var(--green)', negative: 'var(--yellow)', unsubscribe: 'var(--yellow)', complaint: 'var(--red)', bounce: 'var(--red)', soft_bounce: 'var(--yellow)', auto_reply: 'var(--muted)' };

function summary(p) {
  const current = p.steps.find((s) => s.state === 'current');
  const lastIn = [...p.timeline].reverse().find((t) => t.type === 'email_in');
  switch (p.state) {
    case 'paused': return `Paused at step ${p.step}${current ? ` (${current.name})` : ''}. Nothing happens until you resume them.`;
    case 'task_due': return current?.overdue ? `${current.name} overdue: it was due ${fmtDay(current.at)}.` : `${current?.name || 'Task'} due today.`;
    case 'waiting':
      if (p.campaign.status === 'draft') return 'Waiting for the cadence to start.';
      if (p.campaign.status !== 'active') return 'The cadence is paused, so they wait.';
      if (!current) return 'In the cadence.';
      if (current.kind === 'email') return new Date(current.at) <= new Date() ? `${current.name} goes out with the next emails (Sydney hours, within today’s limit).` : `${current.name} goes out ${fmtDay(current.at)}, unless they reply.`;
      return `${current.name} due ${fmtDay(current.at)}.`;
    case 'replied': return lastIn ? `${IN_LABEL[lastIn.kind] || 'Replied'} ${fmtDay(lastIn.at)}. Nothing more goes to them.` : 'Replied. Nothing more goes to them.';
    case 'finished': return 'Finished every step without replying.';
    case 'opted_out': return 'Opted out: never emailed again.';
    case 'bounced': return 'Their email bounced: never emailed again.';
    case 'removed': return 'Taken out of this sequence.';
    case 'failed': return p.error ? `Couldn’t be sent: ${p.error}` : 'Couldn’t be sent.';
    case 'skipped': return p.error || 'Skipped.';
    default: return '';
  }
}

const MARK = { sent: '✓', done: '✓', skipped: '↷', passed: '✓', current: '●', upcoming: '○', not_reached: '–' };

function StepList({ steps }) {
  return (
    <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' }}>
      {steps.map((s) => {
        const on = s.state === 'current';
        const dim = s.state === 'upcoming' || s.state === 'not_reached';
        let when = '';
        if (s.state === 'sent') when = `Sent ${fmtWhen(s.at)}`;
        else if (s.state === 'done') when = `Done ${fmtWhen(s.at)}`;
        else if (s.state === 'skipped') when = `Skipped ${fmtWhen(s.at)}`;
        else if (s.state === 'passed') when = 'Passed';
        else if (s.state === 'current') when = s.paused ? 'Paused here' : s.overdue ? `Overdue since ${fmtDay(s.at)}` : s.kind === 'email' && new Date(s.at) <= new Date() ? 'Next to go out' : `Due ${fmtDay(s.at)}`;
        else if (s.state === 'upcoming') when = s.at ? `Around ${fmtDay(s.at)}` : '';
        else if (s.state === 'not_reached') when = 'Not reached';
        // A step still to come is named in grey rather than faded: fading took its grey text below 4.5:1.
        return (
          <li key={s.id} style={{ display: 'flex', gap: 10, padding: '9px 0', borderBottom: '1px solid var(--border)' }}>
            <span style={{ width: 16, textAlign: 'center', color: on ? 'var(--text)' : 'var(--muted)', fontSize: 12, lineHeight: '18px', flexShrink: 0 }}>{MARK[s.state]}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: dim ? 'var(--muted)' : 'var(--text)', fontWeight: on ? 700 : 400 }}>
                <KindIcon kind={s.kind} size={13} />
                <span>{s.name}</span>
                {s.version && <span className="tag tag-gray" title="The A/B version they got">Version {s.version}</span>}
                <span style={{ marginLeft: 'auto', fontSize: 11, color: s.overdue ? 'var(--red)' : 'var(--muted)', fontWeight: 400, whiteSpace: 'nowrap' }}>{when}</span>
              </div>
              {s.subject && <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.subject}</div>}
              {s.kind !== 'email' && s.notes && (on || s.state === 'upcoming') && <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2, whiteSpace: 'pre-wrap' }}>{s.notes}</div>}
              {s.note && <div style={{ fontSize: 12, color: 'var(--text)', marginTop: 2, whiteSpace: 'pre-wrap' }}>“{s.note}”</div>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function TimelineItem({ t }) {
  const [open, setOpen] = useState(false);
  let title;
  let tone = 'var(--text)';
  if (t.type === 'email_out') title = `${t.step || 'Email'} sent${t.version ? ` · version ${t.version}` : ''}`;
  else if (t.type === 'email_in') { title = IN_LABEL[t.kind] || 'Email received'; tone = IN_TONE[t.kind] || 'var(--text)'; }
  else {
    title = {
      added: 'Added', task_done: `${t.step || 'Task'} done`, step_skipped: `${t.step || 'Step'} skipped`, paused: 'Paused', resumed: 'Resumed',
      removed: 'Taken out',
    }[t.kind] || t.kind;
  }
  const long = t.body && t.body.length > 240;
  return (
    <li style={{ display: 'flex', gap: 12, padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
      <span style={{ width: 108, flexShrink: 0, fontSize: 11, color: 'var(--muted)', lineHeight: '18px' }}>{fmtWhen(t.at)}</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, color: tone, fontWeight: t.type === 'event' ? 400 : 600 }}>{title}</div>
        {t.subject && <div style={{ fontSize: 12, color: 'var(--text)', marginTop: 2 }}>{t.subject}</div>}
        {t.note && <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2, whiteSpace: 'pre-wrap' }}>{t.note}</div>}
        {t.body && (
          <div style={{ marginTop: 6, fontSize: 12, lineHeight: 1.55, color: 'var(--dim)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', borderLeft: '1px solid var(--border)', paddingLeft: 10 }}>
            {open || !long ? t.body : `${t.body.slice(0, 240).trimEnd()}…`}
            {long && <button type="button" className="link" style={{ display: 'block', marginTop: 4, fontSize: 11, background: 'none', border: 0, padding: 0, cursor: 'pointer' }} onClick={() => setOpen((x) => !x)}>{open ? 'Show less' : 'Show the whole email'}</button>}
          </div>
        )}
        {t.type === 'email_out' && <SentFiles files={t.attachments} />}
      </div>
    </li>
  );
}

export default function PersonProgress({ clId, onClose, onChanged }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const toast = useToast();

  const load = useCallback(async () => {
    try { setData(await api(`/outreach/people/${clId}`)); setErr(''); } catch (e) { setErr(e.message); }
  }, [clId]);
  useEffect(() => { setData(null); setNote(''); load(); }, [load]);

  async function act(action, message) {
    setBusy(action);
    try {
      await post(`/outreach/people/${clId}/${action}`, action === 'done' ? { note } : {});
      setNote('');
      if (message) toast(message);
      await load();
      onChanged?.();
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(''); }
  }

  const p = data;
  const current = p?.steps.find((s) => s.state === 'current');
  const cadence = p?.campaign.origin === 'cadence';
  return (
    <Drawer
      open
      onClose={onClose}
      title={p ? (p.person.business_name || p.person.email) : 'Loading…'}
      subtitle={p && (
        <span>
          {p.person.contact_name ? `${p.person.contact_name} · ` : ''}{p.person.email}
          {' · '}
          {cadence
            ? <Link to={`/outreach/cadences/${p.campaign.id}`} className="link" onClick={onClose}>{p.campaign.name}</Link>
            : <Link to={`/outreach/history?campaign=${p.campaign.id}`} className="link" onClick={onClose}>{p.campaign.name}</Link>}
        </span>
      )}
    >
      {err && <div className="err-bar">{err}</div>}
      {!p && !err && <div style={{ textAlign: 'center', padding: 40 }}><span className="spin" /></div>}
      {p && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <StateBadge state={p.state} />
              <span style={{ fontSize: 13, color: 'var(--text)', lineHeight: 1.5 }}>{summary(p)}</span>
            </div>
            <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
              <ContactLinks phone={p.person.phone} instagram={p.person.instagram} linkedin={p.person.linkedin} website={p.person.website} />
              {p.person.lead_id && <Link to={`/leads?lead=${p.person.lead_id}`} className="link" style={{ fontSize: 12 }} onClick={onClose}>Open lead</Link>}
            </div>
          </div>

          {(p.actions.done || p.actions.skip || p.actions.pause || p.actions.resume || p.actions.remove) && (
            <div className="glass" style={{ padding: 14 }}>
              {p.actions.done && current && (
                <div style={{ marginBottom: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: 'var(--text)', marginBottom: 6 }}>
                    <KindIcon kind={current.kind} size={13} /> {current.name}
                  </div>
                  {current.notes && <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8, whiteSpace: 'pre-wrap' }}>{current.notes}</div>}
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="How did it go? (optional)" aria-label="Note" style={{ flex: 1, fontSize: 13 }}
                      onKeyDown={(e) => { if (e.key === 'Enter') act('done', `${current.name} done.`); }} />
                    <button type="button" className="btn btn-sm btn-teal" disabled={busy === 'done'} onClick={() => act('done', `${current.name} done.`)}>{busy === 'done' ? '…' : 'Mark done'}</button>
                  </div>
                </div>
              )}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {p.actions.skip && (
                  <button type="button" className="btn btn-sm" disabled={busy === 'skip'} onClick={() => act('skip', 'Skipped.')}
                    title={current?.kind === 'email' ? 'Don’t send this email: move on to the next step' : 'Move on to the next step without doing this one'}>
                    Skip {current ? current.name : 'step'}
                  </button>
                )}
                {p.actions.pause && <button type="button" className="btn btn-sm" disabled={busy === 'pause'} onClick={() => act('pause', 'Paused.')}>Pause</button>}
                {p.actions.resume && <button type="button" className="btn btn-sm btn-teal" disabled={busy === 'resume'} onClick={() => act('resume', 'Resumed.')}>Resume</button>}
                {p.actions.remove && (
                  <ConfirmButton size="sm" confirmText="Take them out?" onConfirm={() => act('remove', 'Taken out.')}>
                    {cadence ? 'Remove from cadence' : 'Stop emails to them'}
                  </ConfirmButton>
                )}
              </div>
            </div>
          )}

          <div>
            <div style={{ ...panelLabel, marginBottom: 4 }}>STEPS</div>
            <StepList steps={p.steps} />
          </div>

          <div>
            <div style={{ ...panelLabel, marginBottom: 4 }}>WHAT HAPPENED</div>
            <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {p.timeline.map((t, i) => <TimelineItem key={`${t.type}${t.at}${i}`} t={t} />)}
            </ol>
            <p style={{ fontSize: 11, color: 'var(--muted)', marginTop: 10, lineHeight: 1.5 }}>
              Replies are what count here. Opens and clicks aren’t tracked: tracking pushes cold email into Promotions or spam.
            </p>
          </div>
        </div>
      )}
    </Drawer>
  );
}
