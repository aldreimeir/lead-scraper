// Outreach → Cadences → one cadence: its steps (emails with A/B versions, and tasks you do yourself),
// the people in it and how far each has got, and its results (replies per step and per version).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, del, post, put, qs, SLOW } from '../../api.js';
import { usePoll } from '../../hooks.js';
import { ConfirmButton, Modal, Tabs, useToast } from '../../components/ui.jsx';
import { IconArrowDown, IconArrowUp, IconPlus, IconTrash } from '../../components/Icons.jsx';
import PersonProgress from '../../components/PersonProgress.jsx';
import TasksDue from './TasksDue.jsx';
import { MERGE_TAGS, insertAtCaret } from './builder.jsx';
import { InboxCheck, MergeTag, PlainEmailBody, ReadingPane, fmtWhen, panelLabel } from './parts.jsx';
import { AttachmentPicker, AttachmentStrip, FileMark, attachmentIds } from './attachments.jsx';
import { CadenceStatus, KIND_LABEL, KindIcon, StateBadge, fmtDay, pct } from './cadenceParts.jsx';

const KINDS = ['email', 'call', 'linkedin', 'instagram', 'task'];
const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const MAX_STEPS = 12;
const MAX_VERSIONS = 4;
const uid = () => Math.random().toString(36).slice(2, 10);
const TASK_HINT = {
  call: 'Call them. The task shows their phone number when the website lists one.',
  linkedin: 'Message them on LinkedIn (connect first if you need to).',
  instagram: 'Message them on Instagram from the studio account.',
  task: 'Anything else you want to do for this person.',
};

// ---------------------------------------------------------------------------
// The steps as the editor holds them, and as the server takes them
// ---------------------------------------------------------------------------
const newVersion = (from) => ({
  key: uid(), id: null, label: null, subject: from?.subject || '', body_text: from?.body_text || '', attachments: from?.attachments || [], active: true, sent: 0,
});

function toDraft(steps) {
  return steps.map((s) => ({
    key: `s${s.id}`, id: s.id, kind: s.kind, delay_days: s.delay_days, new_thread: Boolean(s.new_thread), notes: s.notes || '',
    variants: (s.variants || []).map((v) => ({
      key: `v${v.id}`, id: v.id, label: v.label, subject: v.subject || '', body_text: v.body_text || '', attachments: v.attachments || [], active: v.active, sent: v.sent || 0,
    })),
    // Letters this step has used, removed versions included: a new version gets the next one (as the server does).
    used: [...(s.variants || []), ...(s.removed_versions || [])].map((v) => v.label),
    removed: s.removed_versions || [],
  }));
}

const clampDelay = (s, i) => {
  if (i === 0) return 0;
  const n = Number.parseInt(s.delay_days, 10);
  return Math.min(60, Math.max(s.kind === 'email' ? 1 : 0, Number.isFinite(n) ? n : 3));
};

/** What the server takes (and what "unsaved changes" compares). */
function toPayload(draft) {
  return draft.map((s, i) => {
    const ownSubject = i === 0 || (s.kind === 'email' && s.new_thread);
    return {
      id: s.id || undefined, kind: s.kind, delay_days: clampDelay(s, i), new_thread: i > 0 && s.kind === 'email' && s.new_thread,
      notes: s.notes.trim(),
      variants: s.kind === 'email'
        ? s.variants.map((v) => ({
          id: v.id || undefined, subject: ownSubject ? v.subject.replace(/[\r\n]+/g, ' ').trim() : '', body_text: v.body_text.trim(),
          attachment_ids: attachmentIds(v.attachments), active: v.active,
        }))
        : [],
    };
  });
}

/** The letter each version shows: its own, or the one the server will give a new version. */
function versionLabels(step) {
  const used = new Set(step.used);
  return step.variants.map((v) => {
    if (v.label) return v.label;
    const l = LETTERS.find((x) => !used.has(x)) || '?';
    used.add(l);
    return l;
  });
}

function stepDays(draft) {
  let day = 1;
  return draft.map((s, i) => {
    if (i) day += clampDelay(s, i);
    return day;
  });
}

/** "Email 2", "Call", … as the person's progress panel names them. */
function stepNames(draft) {
  let n = 0;
  return draft.map((s) => {
    if (s.kind !== 'email') return KIND_LABEL[s.kind] || 'Task';
    n += 1;
    return `Email ${n}`;
  });
}

function describe(draft) {
  const counts = {};
  draft.forEach((s) => { counts[s.kind] = (counts[s.kind] || 0) + 1; });
  const parts = KINDS.filter((k) => counts[k]).map((k) => {
    const n = counts[k];
    const word = { email: 'email', call: 'call', linkedin: 'LinkedIn message', instagram: 'Instagram message', task: 'task' }[k];
    return `${n} ${word}${n === 1 ? '' : 's'}`;
  });
  const days = stepDays(draft);
  const last = days[days.length - 1] || 1;
  return `${parts.join(', ')} over ${last} day${last === 1 ? '' : 's'}`;
}

// ---------------------------------------------------------------------------
// Steps: the editor (left) and the selected email as Gmail shows it (right)
// ---------------------------------------------------------------------------
function StepHeader({ step, index, day, name, count, onKind, onMove, onRemove, readOnly, canMoveUp, canMoveDown }) {
  const sentHere = step.variants.some((v) => v.sent > 0) || step.removed.some((v) => v.sent > 0);
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
      <span style={{ ...panelLabel, minWidth: 86 }}>DAY {day} · STEP {index + 1}</span>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--text)' }} onClick={(e) => e.stopPropagation()}>
        <KindIcon kind={step.kind} size={14} />
        {index === 0 ? (
          <span style={{ fontSize: 13, fontWeight: 600 }} title="The first step is always an email: it starts the conversation the later steps follow up">{name}</span>
        ) : (
          <select value={step.kind} disabled={readOnly} onChange={(e) => onKind(e.target.value)} aria-label={`Step ${index + 1}: what happens`}
            style={{ fontSize: 13, padding: '3px 6px', width: 'auto' }}>
            {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        )}
      </span>
      {!readOnly && (
        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 4 }} onClick={(e) => e.stopPropagation()}>
          <button type="button" className="icon-btn" disabled={!canMoveUp} onClick={() => onMove(-1)} aria-label={`Move step ${index + 1} up`} title="Move up"><IconArrowUp size={15} /></button>
          <button type="button" className="icon-btn" disabled={!canMoveDown} onClick={() => onMove(1)} aria-label={`Move step ${index + 1} down`} title="Move down"><IconArrowDown size={15} /></button>
          {count > 1 && (
            <button type="button" className="icon-btn" aria-label={`Remove step ${index + 1}`} title="Remove this step"
              onClick={() => { if (!sentHere || window.confirm(`Remove step ${index + 1}? Emails have gone out from it, and its results on the Results tab go too.`)) onRemove(); }}>
              <IconTrash size={15} />
            </button>
          )}
        </span>
      )}
    </div>
  );
}

function VersionTabs({ step, labels, selected, onSelect, onAdd, readOnly }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
      {step.variants.map((v, vi) => {
        const on = vi === selected;
        // A switched-off version is struck through, and grey unless it's the one open. Grey text at full strength reads at
        // 6:1 or more; fading the tab instead took it below 4.5:1 on the light theme.
        const grey = !v.active && !on;
        return (
          <button key={v.key} type="button" className={`pill${on ? ' active' : ''}`} onClick={() => onSelect(vi)} aria-pressed={on}
            title={v.active ? `Version ${labels[vi]}: ${v.sent} sent` : `Version ${labels[vi]} is switched off`}
            style={{ textDecoration: v.active ? 'none' : 'line-through', color: grey ? 'var(--muted)' : undefined }}>
            {labels[vi]}
            {v.sent > 0 && <span className="pill-count" style={grey ? { opacity: 1 } : undefined}>{v.sent}</span>}
          </button>
        );
      })}
      {!readOnly && step.variants.length < MAX_VERSIONS && (
        <button type="button" className="btn btn-sm" onClick={onAdd} title="Test another version of this email: each person gets one, split evenly">
          <IconPlus size={13} /> {step.variants.length === 1 ? 'A/B test this email' : 'Add a version'}
        </button>
      )}
    </div>
  );
}

function EmailEditor({ step, index, selected, onSelect, onChange, onThread, readOnly }) {
  const bodyRef = useRef(null);
  const labels = versionLabels(step);
  const v = step.variants[selected] || step.variants[0];
  const ownSubject = index === 0 || step.new_thread;
  const live = step.variants.filter((x) => x.active).length;
  const setVersion = (patch) => onChange((s) => ({ ...s, variants: s.variants.map((x, i) => (i === selected ? { ...x, ...patch } : x)) }));
  const setBody = (text) => setVersion({ body_text: text });
  if (!v) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 }} onClick={(e) => e.stopPropagation()}>
      {index > 0 && (
        <div className="pill-group" role="radiogroup" aria-label="How this email is sent">
          {[[false, 'Reply in the same thread'], [true, 'New email with its own subject']].map(([val, label]) => (
            <button key={label} type="button" role="radio" aria-checked={step.new_thread === val} className={`pill${step.new_thread === val ? ' active' : ''}`}
              disabled={readOnly} onClick={() => onThread(val)}>{label}</button>
          ))}
        </div>
      )}
      <VersionTabs step={step} labels={labels} selected={selected} onSelect={onSelect} readOnly={readOnly}
        onAdd={() => {
          onChange((s) => ({ ...s, variants: [...s.variants, newVersion(s.variants[selected] || s.variants[0])] }));
          onSelect(step.variants.length);
        }} />
      {step.variants.length > 1 && (
        <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.5 }}>
          Each person gets one version, split evenly between the ones switched on. Change one thing at a time (the subject, or the first line), so you know what made the difference.
        </div>
      )}
      {ownSubject ? (
        <div>
          <label className="flabel" htmlFor={`subj-${step.key}`}>Subject{step.variants.length > 1 ? ` (version ${labels[selected]})` : ''}</label>
          <input id={`subj-${step.key}`} value={v.subject} disabled={readOnly} onChange={(e) => setVersion({ subject: e.target.value })}
            placeholder={index === 0 ? 'A short, lower-key subject, e.g. A thought on {{business}}' : 'Subject of the new email'} style={{ width: '100%' }} maxLength={200} />
        </div>
      ) : (
        <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.5 }}>
          Goes as a reply to your last email (“Re: …”), with it quoted below, so it reads as a nudge rather than a new pitch.
        </div>
      )}
      <div>
        <label className="flabel" htmlFor={`body-${step.key}`}>Email{step.variants.length > 1 ? ` (version ${labels[selected]})` : ''}</label>
        <textarea id={`body-${step.key}`} ref={bodyRef} value={v.body_text} disabled={readOnly} onChange={(e) => setBody(e.target.value)} rows={index === 0 ? 11 : 7}
          placeholder={index === 0 ? 'Hi {{first_name|there}},\n\n{{personal_line}}\n\n…' : 'Hi {{first_name|there}}, just bringing this back to the top of your inbox…'}
          style={{ width: '100%', resize: 'vertical', fontFamily: 'monospace', fontSize: 12, lineHeight: 1.55 }} />
        {!readOnly && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
            {MERGE_TAGS.map((tag) => <MergeTag key={tag} tag={tag} onClick={() => insertAtCaret(bodyRef.current, v.body_text, setBody, tag)} title="Insert at the cursor" />)}
          </div>
        )}
      </div>
      {(!readOnly || v.attachments?.length > 0) && (
        <div>
          <div className="flabel">Files{step.variants.length > 1 ? ` (version ${labels[selected]})` : ''}</div>
          <AttachmentPicker key={v.key} boxed={false} files={v.attachments || []} disabled={readOnly} firstEmail={index === 0 || step.new_thread}
            onChange={(files) => setVersion({ attachments: files })} />
        </div>
      )}
      {step.variants.length > 1 && !readOnly && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 12 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--text)', cursor: 'pointer' }}>
            <input type="checkbox" checked={v.active} disabled={v.active && live <= 1} onChange={(e) => setVersion({ active: e.target.checked })} style={{ accentColor: 'var(--teal)' }} />
            Send version {labels[selected]}
          </label>
          {v.active && live <= 1 && <span style={{ color: 'var(--muted)' }}>(at least one version has to be on)</span>}
          <button type="button" className="btn btn-sm" style={{ marginLeft: 'auto' }}
            disabled={step.variants.filter((x, i) => i !== selected && x.active).length === 0}
            title={v.sent ? 'Taken out of the test; its results are kept' : 'Delete this version'}
            onClick={() => {
              onChange((s) => ({ ...s, variants: s.variants.filter((_, i) => i !== selected) }));
              onSelect(Math.max(0, selected - 1));
            }}>
            Remove version {labels[selected]}
          </button>
        </div>
      )}
    </div>
  );
}

function StepCard({ step, index, day, name, count, selected, version, onSelect, onSelectVersion, onChange, onKind, onThread, onMove, onRemove, readOnly, canMoveUp, canMoveDown }) {
  const labels = versionLabels(step);
  const first = step.variants.find((v) => v.active) || step.variants[0];
  const summary = step.kind === 'email'
    ? (index === 0 || step.new_thread ? first?.subject : '') || (first?.body_text || '').split('\n').find((l) => l.trim()) || 'No words yet'
    : step.notes || TASK_HINT[step.kind];
  return (
    <div className="glass" role="group" aria-label={`Step ${index + 1}: ${name}`} onClick={selected ? undefined : onSelect}
      style={{ padding: 14, cursor: selected ? 'default' : 'pointer', borderColor: selected ? 'var(--text)' : undefined }}>
      <StepHeader step={step} index={index} day={day} name={name} count={count} onKind={onKind} onMove={onMove} onRemove={onRemove}
        readOnly={readOnly} canMoveUp={canMoveUp} canMoveDown={canMoveDown} />
      {!selected && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, fontSize: 12, color: 'var(--muted)', minWidth: 0 }}>
          {step.kind === 'email' && step.variants.length > 1 && (
            <span className="tag tag-gray" title="A/B test">{labels.filter((_, i) => step.variants[i].active).join(' / ')}</span>
          )}
          {step.kind === 'email' && index > 0 && !step.new_thread && <span style={{ flexShrink: 0 }}>Reply ·</span>}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: step.kind === 'email' ? 'var(--text)' : 'var(--muted)' }}>{summary}</span>
          {step.kind === 'email' && (() => {
            const names = [...new Set(step.variants.filter((x) => x.active).flatMap((x) => (x.attachments || []).map((f) => f.filename)))];
            return <FileMark count={names.length} names={names} />;
          })()}
        </div>
      )}
      {selected && step.kind === 'email' && (
        <EmailEditor step={step} index={index} selected={version} onSelect={onSelectVersion} onChange={onChange} onThread={onThread} readOnly={readOnly} />
      )}
      {selected && step.kind !== 'email' && (
        <div style={{ marginTop: 12 }} onClick={(e) => e.stopPropagation()}>
          <label className="flabel" htmlFor={`notes-${step.key}`}>Notes for you (shown with the task)</label>
          <textarea id={`notes-${step.key}`} value={step.notes} disabled={readOnly} rows={3} maxLength={2000}
            onChange={(e) => onChange((s) => ({ ...s, notes: e.target.value }))}
            placeholder={{ call: 'e.g. Ask who looks after the brand; mention the email from Monday.', linkedin: 'e.g. Connect with the founder and reference their new store.', instagram: 'e.g. Reply to a recent post first, then send a short DM.', task: 'What to do.' }[step.kind]}
            style={{ width: '100%', resize: 'vertical', fontSize: 13 }} />
          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 6, lineHeight: 1.5 }}>
            {TASK_HINT[step.kind]} It shows up in today’s tasks on the day; mark it done (or skip it) and the next step follows on.
          </div>
        </div>
      )}
    </div>
  );
}

function WaitRow({ step, index, day, onChange, readOnly }) {
  const min = step.kind === 'email' ? 1 : 0;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0 8px 18px', marginLeft: 14, borderLeft: '1px solid var(--border)', fontSize: 12, color: 'var(--muted)' }}>
      <span>then wait</span>
      <input type="number" min={min} max={60} value={step.delay_days} disabled={readOnly} aria-label={`Days before step ${index + 1}`}
        onChange={(e) => onChange((s) => ({ ...s, delay_days: e.target.value === '' ? '' : Number(e.target.value) }))}
        onBlur={() => onChange((s) => ({ ...s, delay_days: clampDelay(s, index) }))}
        style={{ width: 58, fontSize: 12, padding: '3px 6px', fontVariantNumeric: 'tabular-nums' }} />
      <span>day{clampDelay(step, index) === 1 ? '' : 's'}</span>
      <span style={{ color: 'var(--dim)' }}>→ day {day}</span>
    </div>
  );
}

function PreviewPane({ draft, index, version, readOnly }) {
  const toast = useToast();
  const step = draft[index];
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [testTo, setTestTo] = useState(() => localStorage.getItem('hs_test_to') || '');
  const [sending, setSending] = useState(false);
  const seq = useRef(0);
  const body = useMemo(() => JSON.stringify({ steps: toPayload(draft), step_index: index, variant_index: version }), [draft, index, version]);
  const isEmail = step?.kind === 'email';

  useEffect(() => {
    if (!isEmail) return undefined;
    const id = ++seq.current;
    setLoading(true);
    const t = setTimeout(() => {
      post('/cadences/preview', JSON.parse(body))
        .then((p) => { if (id === seq.current) { setPreview(p); setErr(''); } })
        .catch((e) => { if (id === seq.current) setErr(e.message); })
        .finally(() => { if (id === seq.current) setLoading(false); });
    }, 400);
    return () => clearTimeout(t);
  }, [body, isEmail]);

  async function sendTest() {
    const to = testTo.trim();
    if (!to) { toast('Enter the address to send the test to.', 'bad'); return; }
    setSending(true);
    try {
      const r = await post('/cadences/test', { ...JSON.parse(body), to }, SLOW);
      localStorage.setItem('hs_test_to', to);
      toast(`Test sent to ${r.to}, written for ${r.as}.`);
    } catch (e) { toast(e.message, 'bad'); } finally { setSending(false); }
  }

  if (!step) return null;
  if (!isEmail) {
    return (
      <div className="glass" style={{ padding: 18, fontSize: 13, lineHeight: 1.6, color: 'var(--text)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, marginBottom: 6 }}>
          <KindIcon kind={step.kind} /> {KIND_LABEL[step.kind]}: done by you
        </div>
        <p style={{ color: 'var(--muted)', margin: 0 }}>
          On the day, it appears under <b style={{ color: 'var(--text)' }}>Tasks due today</b> on the Cadences page and in this cadence’s People tab, with the
          lead’s phone, Instagram and LinkedIn links from their website. Press <b style={{ color: 'var(--text)' }}>Done</b> (with a note, if you like) or <b style={{ color: 'var(--text)' }}>Skip</b>,
          and the next step follows on. If they reply to an email first, the task is cancelled.
        </p>
      </div>
    );
  }
  const m = /^(.*?)\s*<([^>]+)>$/.exec(preview?.from || '');
  const labels = versionLabels(step);
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
        <span style={panelLabel}>PREVIEW</span>
        <span style={{ fontSize: 12, color: 'var(--muted)' }}>
          Step {index + 1}{step.variants.length > 1 ? `, version ${labels[version] || labels[0]}` : ''}
          {preview?.lead ? ` · written for ${preview.lead.sample ? 'a sample lead' : preview.lead.business_name}` : ''}
          {preview?.thread === 'reply' ? ' · sent as a reply' : ''}
        </span>
      </div>
      <ReadingPane subject={preview?.subject} fromName={m?.[1]} fromEmail={m?.[2]} to={preview?.to} compact>
        <PlainEmailBody text={preview?.text} placeholder={loading ? 'Loading…' : 'Write the email to see it here.'}>
          <AttachmentStrip files={preview?.attachments} />
        </PlainEmailBody>
      </ReadingPane>
      <InboxCheck lint={preview?.lint} loading={loading} error={err} />
      {!readOnly && (
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <input type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="Send a test to…" aria-label="Send a test to" style={{ flex: 1, fontSize: 13 }}
            onKeyDown={(e) => { if (e.key === 'Enter') sendTest(); }} />
          <button type="button" className="btn btn-sm" disabled={sending} onClick={sendTest}>{sending ? 'Sending…' : 'Send test'}</button>
        </div>
      )}
    </div>
  );
}

function StepsTab({ draft, setDraft, sel, setSel, readOnly, issues, dirty }) {
  const toast = useToast();
  const days = stepDays(draft);
  const names = stepNames(draft);
  const index = Math.max(0, draft.findIndex((s) => s.key === sel.key));
  const step = draft[index];

  const update = (i, fn) => setDraft((d) => d.map((s, k) => (k === i ? fn(s) : s)));
  const fix = (d) => d.map((s, i) => ({ ...s, delay_days: clampDelay(s, i), new_thread: i > 0 && s.kind === 'email' && s.new_thread }));

  function setKind(i, kind) {
    update(i, (s) => ({
      ...s, kind,
      variants: kind === 'email' && !s.variants.length ? [newVersion()] : s.variants,
      delay_days: kind === 'email' ? Math.max(1, Number(s.delay_days) || 0) : s.delay_days,
      new_thread: kind === 'email' ? s.new_thread : false,
    }));
  }
  function move(i, dir) {
    const j = i + dir;
    if (j < 0 || j >= draft.length) return;
    const next = [...draft];
    [next[i], next[j]] = [next[j], next[i]];
    if (next[0].kind !== 'email') { toast('The first step has to be an email.', 'bad'); return; }
    setDraft(fix(next));
  }
  function remove(i) {
    const next = draft.filter((_, k) => k !== i);
    if (!next.length) { toast('A cadence needs at least one step.', 'bad'); return; }
    if (next[0].kind !== 'email') { toast('The first step has to be an email: move an email up first.', 'bad'); return; }
    setDraft(fix(next));
    setSel({ key: next[Math.max(0, i - 1)].key, v: 0 });
  }
  function add(kind) {
    if (draft.length >= MAX_STEPS) { toast(`A cadence can have up to ${MAX_STEPS} steps.`, 'bad'); return; }
    const s = { key: uid(), id: null, kind, delay_days: kind === 'email' ? 3 : 1, new_thread: false, notes: '', variants: kind === 'email' ? [newVersion()] : [], used: [], removed: [] };
    setDraft((d) => [...d, s]);
    setSel({ key: s.key, v: 0 });
  }

  const errors = issues.filter((i) => i.level === 'error');
  const warnings = issues.filter((i) => i.level !== 'error' && i.level !== 'info');
  return (
    <div className="builder-grid" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 20, alignItems: 'start' }}>
      <div>
        {!dirty && (errors.length > 0 || warnings.length > 0) && (
          <div className="glass" style={{ padding: '10px 14px', marginBottom: 12 }}>
            <div style={{ ...panelLabel, marginBottom: 6 }}>{errors.length ? 'FIX BEFORE STARTING' : 'WORTH A LOOK'}</div>
            {[...errors, ...warnings].map((i) => (
              <div key={i.message} style={{ display: 'flex', gap: 8, fontSize: 12, lineHeight: 1.5, color: 'var(--text)' }}>
                <span style={{ width: 7, height: 7, borderRadius: '50%', background: i.level === 'error' ? 'var(--red)' : 'var(--yellow)', flexShrink: 0, marginTop: 5 }} />
                <span>{i.message}</span>
              </div>
            ))}
          </div>
        )}
        {draft.map((s, i) => (
          <div key={s.key}>
            {i > 0 && <WaitRow step={s} index={i} day={days[i]} readOnly={readOnly} onChange={(fn) => update(i, fn)} />}
            <StepCard step={s} index={i} day={days[i]} name={names[i]} count={draft.length}
              selected={s.key === step?.key} version={s.key === step?.key ? sel.v : 0}
              onSelect={() => setSel({ key: s.key, v: 0 })} onSelectVersion={(v) => setSel({ key: s.key, v })}
              onChange={(fn) => update(i, fn)} onKind={(k) => setKind(i, k)} onThread={(val) => update(i, (x) => ({ ...x, new_thread: val }))}
              onMove={(dir) => move(i, dir)} onRemove={() => remove(i)} readOnly={readOnly}
              canMoveUp={i > 0 && (i > 1 || s.kind === 'email')} canMoveDown={i < draft.length - 1 && (i > 0 || draft[1]?.kind === 'email')} />
          </div>
        ))}
        <p style={{ fontSize: 11, color: 'var(--muted)', margin: '10px 0 0', lineHeight: 1.5 }}>
          Days count from when each person starts. A step that lands on a weekend, a public holiday or the Christmas break moves to the next working day,
          and emails go out in Sydney business hours within the day’s limit.
        </p>
        {!readOnly && draft.length < MAX_STEPS && (
          <div style={{ marginTop: 14 }}>
            <div style={{ ...panelLabel, marginBottom: 6 }}>ADD A STEP</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {KINDS.map((k) => (
                <button key={k} type="button" className="btn btn-sm" onClick={() => add(k)}>
                  <KindIcon kind={k} size={13} /> {KIND_LABEL[k]}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <div style={{ position: 'sticky', top: 80, minWidth: 0 }}>
        <PreviewPane draft={draft} index={index} version={sel.v} readOnly={readOnly} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------
const PEOPLE_VIEWS = [['', 'All', 'all'], ['active', 'In it now', 'active'], ['tasks', 'Tasks due', 'tasks'], ['paused', 'Paused', 'paused'],
  ['replied', 'Replied', 'replied'], ['finished', 'Finished', 'finished'], ['stopped', 'Stopped', 'stopped']];

/** "today", "tomorrow" or "Tue 16 Dec", in Sydney time. */
function dayWord(iso) {
  const key = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' });
  const d = new Date(iso);
  if (key(d) === key(new Date())) return 'today';
  if (key(d) === key(new Date(Date.now() + 86400000))) return 'tomorrow';
  return fmtDay(iso);
}

function nextLine(p) {
  if (p.state === 'replied' && p.last_in) return `${p.last_in.kind === 'reply' ? 'Replied' : 'Answered'} ${fmtDay(p.last_in.at)}`;
  if (!p.due_at) return p.error || '';
  if (p.paused) return `Paused at step ${p.step}`;
  const what = p.next_kind === 'email' || !p.next_kind ? 'Email' : KIND_LABEL[p.next_kind];
  if (new Date(p.due_at) <= new Date()) return p.next_kind === 'email' || !p.next_kind ? 'Email goes out next' : `${what} due ${dayWord(p.due_at) === 'today' ? 'today' : `since ${fmtDay(p.due_at)}`}`;
  return `${what} ${dayWord(p.due_at)}`;
}

export function AddPeopleModal({ open, onClose, cadence, onAdded }) {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [show, setShow] = useState('ready');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const seq = useRef(0);

  useEffect(() => { if (open) { setPicked(new Set()); setResult(null); setSearch(''); setShow('ready'); } }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    const id = ++seq.current;
    setLoading(true);
    const t = setTimeout(() => {
      api(`/outreach/recipients${qs({ search: search.trim(), show: show === 'all' ? 'all' : '' })}`)
        .then((d) => { if (id === seq.current) setData(d); })
        .catch((e) => { if (id === seq.current) toast(e.message, 'bad'); })
        .finally(() => { if (id === seq.current) setLoading(false); });
    }, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [open, search, show, toast]);

  const leads = data?.leads || [];
  const ready = leads.filter((l) => l.ready);
  const allOn = ready.length > 0 && ready.every((l) => picked.has(l.id));
  const toggle = (l) => setPicked((s) => { const n = new Set(s); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n; });

  async function add() {
    setBusy(true);
    try {
      const r = await post(`/cadences/${cadence.id}/people`, { lead_ids: [...picked] });
      setResult(r);
      onAdded?.();
    } catch (e) {
      if (e.data?.skipped) setResult({ added: 0, skipped: e.data.skipped, warnings: [], message: e.message });
      else toast(e.message, 'bad');
    } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={onClose} wide title={`Add people to ${cadence?.name || 'the cadence'}`}
      subtitle="Leads with an email who can be contacted now. Each starts at step 1 on their own clock, and stops as soon as they reply."
      footer={result ? <button type="button" className="btn btn-teal" onClick={onClose}>Done</button> : (
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-teal" disabled={busy || !picked.size} onClick={add}>
            {busy ? 'Adding…' : `Add ${picked.size || ''} ${picked.size === 1 ? 'person' : 'people'}`.replace('  ', ' ')}
          </button>
        </>
      )}>
      {result ? <AddResult result={result} /> : (
        <>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search brand, email, suburb…" aria-label="Search leads" style={{ flex: 1, minWidth: 180, fontSize: 13 }} autoFocus />
            <select value={show} onChange={(e) => setShow(e.target.value)} aria-label="Show" style={{ width: 'auto', fontSize: 13 }}>
              <option value="ready">Ready to contact</option>
              <option value="all">All with email</option>
            </select>
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>{data ? `${data.ready} ready of ${data.total}` : ''}{picked.size ? ` · ${picked.size} picked` : ''}</span>
          </div>
          <div className="table-wrap" style={{ maxHeight: 360, overflowY: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th style={{ width: 34 }}>
                    <input type="checkbox" checked={allOn} disabled={!ready.length} aria-label="Pick every lead shown that’s ready"
                      onChange={() => setPicked((s) => { const n = new Set(s); ready.forEach((l) => (allOn ? n.delete(l.id) : n.add(l.id))); return n; })} style={{ accentColor: 'var(--teal)' }} />
                  </th>
                  <th>Brand</th><th>Email</th><th>Location</th>
                </tr>
              </thead>
              <tbody>
                {loading && !leads.length && <tr><td colSpan={4} style={{ textAlign: 'center', padding: 20 }}><span className="spin" /></td></tr>}
                {!loading && !leads.length && <tr><td colSpan={4} style={{ textAlign: 'center', padding: 16, color: 'var(--muted)' }}>No leads match.</td></tr>}
                {leads.map((l) => {
                  const on = picked.has(l.id);
                  return (
                    <tr key={l.id} onClick={() => l.ready && toggle(l)} title={l.blocked || undefined}
                      style={{ cursor: l.ready ? 'pointer' : 'not-allowed', opacity: l.ready ? 1 : 0.55, background: on ? 'var(--select-bg)' : '' }}>
                      <td><input type="checkbox" checked={on} disabled={!l.ready} onChange={() => toggle(l)} onClick={(e) => e.stopPropagation()} aria-label={`Pick ${l.business_name}`} style={{ accentColor: 'var(--teal)' }} /></td>
                      <td className="td-main">
                        <div style={{ fontWeight: 600 }}>{l.business_name || '—'}</div>
                        <div style={{ fontSize: 11, color: l.blocked ? 'var(--yellow)' : 'var(--muted)' }}>{l.blocked || [l.sector_label, l.contact_name].filter(Boolean).join(' · ')}</div>
                      </td>
                      <td style={{ fontSize: 12 }}>{l.email}</td>
                      <td style={{ fontSize: 12, color: 'var(--muted)' }}>{l.location || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p style={{ fontSize: 11, color: 'var(--muted)', marginTop: 8, lineHeight: 1.5 }}>
            Tip: on the Leads page you can filter by sector, email type and more, then add everyone selected with “Add to cadence”.
          </p>
        </>
      )}
    </Modal>
  );
}

/** What happened when people were added: how many, who was left out and why, and anything to know. */
export function AddResult({ result }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, lineHeight: 1.55, color: 'var(--text)' }}>
      <div style={{ fontWeight: 600 }}>
        {result.added ? `Added ${result.added} ${result.added === 1 ? 'person' : 'people'}.` : (result.message || 'Nobody was added.')}
      </div>
      {result.skipped?.length > 0 && (
        <div>
          <div style={{ ...panelLabel, marginBottom: 4 }}>LEFT OUT</div>
          {result.skipped.map((s) => <div key={s.reason} style={{ fontSize: 12, color: 'var(--muted)' }}>{s.count} × {s.reason}</div>)}
        </div>
      )}
      {(result.warnings || []).map((w) => <div key={w} style={{ fontSize: 12, color: 'var(--yellow)' }}>⚠ {w}</div>)}
    </div>
  );
}

function PeopleTab({ cadence, onChanged }) {
  const [view, setView] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [err, setErr] = useState('');
  const [adding, setAdding] = useState(false);
  const [person, setPerson] = useState(null);

  const load = useCallback(async () => {
    try {
      const [p, t] = await Promise.all([
        api(`/cadences/${cadence.id}/people${qs({ view, search: search.trim(), page })}`),
        api(`/cadences/tasks${qs({ cadence: cadence.id })}`),
      ]);
      setData(p); setTasks(t.tasks); setErr('');
    } catch (e) { setErr(e.message); }
  }, [cadence.id, view, search, page]);
  useEffect(() => {
    const t = setTimeout(load, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, search]);
  usePoll(load, 30000, true);
  const changed = () => { load(); onChanged?.(); };

  const counts = data?.counts || {};
  const people = data?.people || [];
  const ended = cadence.status === 'completed';
  return (
    <div>
      {err && <div className="err-bar">{err}</div>}
      <TasksDue tasks={tasks} onOpen={setPerson} onChanged={changed} showCadence={false} />
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
        <div className="pill-group">
          {PEOPLE_VIEWS.map(([k, label, countKey]) => (
            <button key={k || 'all'} type="button" className={`pill${view === k ? ' active' : ''}`} onClick={() => { setView(k); setPage(1); }}>
              {label}{counts[countKey] != null && <span className="pill-count">{counts[countKey]}</span>}
            </button>
          ))}
        </div>
        <input style={{ maxWidth: 220, fontSize: 13, marginLeft: 'auto' }} placeholder="Search email or brand…" value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }} aria-label="Search people" />
        {!ended && <button type="button" className="btn btn-sm btn-teal" onClick={() => setAdding(true)}><IconPlus size={13} /> Add people</button>}
      </div>

      {!data ? <div style={{ textAlign: 'center', padding: 30 }}><span className="spin" /></div> : !people.length ? (
        <div style={{ color: 'var(--muted)', fontSize: 13, padding: '32px 0', textAlign: 'center', lineHeight: 1.6 }}>
          {counts.all ? 'Nobody matches.' : (
            <>
              Nobody in this cadence yet.
              {!ended && <div style={{ marginTop: 10 }}><button type="button" className="btn btn-teal" onClick={() => setAdding(true)}>Add people</button></div>}
            </>
          )}
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)' }}>
                {['Person', 'Status', 'Step', 'Next', 'Emails sent', 'Added'].map((h) => (
                  <th key={h} style={{ padding: '8px 12px', textAlign: 'left', color: 'var(--muted)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.id} className="clickable" style={{ borderBottom: '1px solid var(--border)', cursor: 'pointer' }} onClick={() => setPerson(p.id)}
                  tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') setPerson(p.id); }} aria-label={`Open ${p.business_name || p.email}`}>
                  <td style={{ padding: '9px 12px', color: 'var(--text)' }}>
                    <div style={{ fontWeight: 600 }}>{p.business_name || p.email}</div>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>{[p.contact_name, p.email].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td style={{ padding: '9px 12px' }}><StateBadge state={p.state} /></td>
                  <td style={{ padding: '9px 12px', color: 'var(--muted)', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                    {['finished', 'replied'].includes(p.state) ? '—' : `${Math.min(p.step, p.steps)} of ${p.steps}`}
                  </td>
                  <td style={{ padding: '9px 12px', color: p.state === 'task_due' ? 'var(--yellow)' : 'var(--muted)', fontSize: 12 }}>{nextLine(p)}</td>
                  <td style={{ padding: '9px 12px', color: 'var(--text)', fontVariantNumeric: 'tabular-nums' }}>{p.sent_count}</td>
                  <td style={{ padding: '9px 12px', color: 'var(--muted)', fontSize: 12, whiteSpace: 'nowrap' }}>{fmtDay(p.added_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data?.pages > 1 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
          <button type="button" className="btn btn-sm" disabled={page <= 1} onClick={() => setPage((x) => x - 1)}>‹ Previous</button>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>Page {data.page} of {data.pages}</span>
          <button type="button" className="btn btn-sm" disabled={page >= data.pages} onClick={() => setPage((x) => x + 1)}>Next ›</button>
        </div>
      )}
      <AddPeopleModal open={adding} onClose={() => setAdding(false)} cadence={cadence} onAdded={changed} />
      {person && <PersonProgress clId={person} onClose={() => setPerson(null)} onChanged={changed} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Results: replies per step and per A/B version
// ---------------------------------------------------------------------------
function RateBar({ value, max, ink = 'var(--text)' }) {
  const w = max > 0 && value != null ? Math.max(value > 0 ? 3 : 0, Math.round((value / max) * 100)) : 0;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 140 }}>
      <span style={{ flex: 1, height: 6, background: 'var(--border)', position: 'relative', minWidth: 70 }} aria-hidden="true">
        <span style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${w}%`, background: ink }} />
      </span>
      <span style={{ width: 44, textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: ink }}>{pct(value)}</span>
    </span>
  );
}

const VERDICT_TONE = { winner: 'var(--green)', no_difference: 'var(--muted)', too_early: 'var(--muted)' };

function ResultsTab({ cadence, names, days, onChanged, readOnly }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    try { setData(await api(`/cadences/${cadence.id}/results`)); setErr(''); } catch (e) { setErr(e.message); }
  }, [cadence.id]);
  useEffect(() => { load(); }, [load]);
  usePoll(load, 60000, true);

  async function pickWinner(step, v) {
    try {
      await post(`/cadences/${cadence.id}/steps/${step.id}/winner`, { variant_id: v.id });
      toast(`Only version ${v.label} goes out from now on.`);
      await load();
      onChanged?.();
    } catch (e) { toast(e.message, 'bad'); }
  }

  if (err) return <div className="err-bar">{err}</div>;
  if (!data) return <div style={{ textAlign: 'center', padding: 30 }}><span className="spin" /></div>;
  const t = data.totals;
  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 18 }}>
        {[
          ['PEOPLE EMAILED', t.contacted],
          ['REPLIED', t.replied, t.reply_rate != null ? `${pct(t.reply_rate)} of people emailed` : ''],
          ['EMAILS SENT', t.emails_sent],
        ].map(([label, value, sub]) => (
          <div key={label} className="glass" style={{ padding: '12px 14px' }}>
            <div style={panelLabel}>{label}</div>
            <div style={{ fontSize: 22, fontWeight: 600, color: 'var(--text)', marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
            {sub && <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>{sub}</div>}
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {data.steps.map((s, i) => {
          const name = names[i] || KIND_LABEL[s.kind];
          if (s.kind !== 'email') {
            return (
              <div key={s.id} className="glass" style={{ padding: '12px 14px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ ...panelLabel, minWidth: 86 }}>DAY {days[i]} · STEP {i + 1}</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: 'var(--text)' }}><KindIcon kind={s.kind} /> {name}</span>
                <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--muted)' }}>{s.done} done · {s.skipped} skipped · {s.at_step} waiting at this step</span>
              </div>
            );
          }
          const showVersions = s.versions.length > 1;
          const max = Math.max(0, ...s.versions.map((v) => v.reply_rate || 0));
          const live = s.versions.filter((v) => v.live);
          return (
            <div key={s.id} className="glass" style={{ padding: '12px 14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ ...panelLabel, minWidth: 86 }}>DAY {days[i]} · STEP {i + 1}</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: 'var(--text)' }}><KindIcon kind="email" /> {name}</span>
                <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--muted)', fontVariantNumeric: 'tabular-nums' }}>
                  {s.sent} sent · {s.replies} {s.replies === 1 ? 'reply' : 'replies'} ({pct(s.reply_rate)}) · {s.no_thanks} no thanks · {s.bounced} bounced
                  {s.at_step ? ` · ${s.at_step} waiting` : ''}
                </span>
              </div>
              {showVersions && (
                <>
                  <div style={{ overflowX: 'auto', marginTop: 10 }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--border)' }}>
                          {['Version', 'Subject', 'Sent', 'Replies', 'Reply rate', 'No thanks', 'Bounced', ''].map((h, k) => (
                            <th key={h || k} style={{ padding: '6px 8px', textAlign: 'left', color: 'var(--muted)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {s.versions.map((v) => {
                          // A version that's off or removed reads in grey, at full strength: faded, it fell to 2.7:1.
                          const ink = v.live ? 'var(--text)' : 'var(--muted)';
                          return (
                            <tr key={v.id} style={{ borderBottom: '1px solid var(--border)' }}>
                              <td style={{ padding: '7px 8px', fontWeight: 700, color: ink, whiteSpace: 'nowrap' }}>
                                {v.label}
                                {s.verdict?.state === 'winner' && s.verdict.leader === v.label && <span className="tag tag-green" style={{ marginLeft: 6 }}>Ahead</span>}
                                {!v.live && <span className="tag tag-gray" style={{ marginLeft: 6 }}>{v.removed ? 'Removed' : 'Off'}</span>}
                              </td>
                              <td style={{ padding: '7px 8px', color: ink, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={v.subject || ''}>
                                {v.subject || <span style={{ color: 'var(--muted)' }}>{i === 0 ? '—' : 'Reply in thread'}</span>}
                              </td>
                              <td style={{ padding: '7px 8px', fontVariantNumeric: 'tabular-nums', color: ink }}>{v.sent}</td>
                              <td style={{ padding: '7px 8px', fontVariantNumeric: 'tabular-nums', color: ink }}>{v.replies}</td>
                              <td style={{ padding: '7px 8px' }}><RateBar value={v.reply_rate} max={max} ink={ink} /></td>
                              <td style={{ padding: '7px 8px', fontVariantNumeric: 'tabular-nums', color: ink }}>{v.no_thanks}</td>
                              <td style={{ padding: '7px 8px', fontVariantNumeric: 'tabular-nums', color: ink }}>{v.bounced}</td>
                              <td style={{ padding: '7px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                                {!readOnly && v.live && live.length > 1 && (
                                  <ConfirmButton size="sm" confirmText={`Only send ${v.label}?`} onConfirm={() => pickWinner(s, v)}
                                    title={`Switch the other versions off: everyone from now on gets version ${v.label}`}>Pick {v.label}</ConfirmButton>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {s.verdict && <div style={{ fontSize: 12, marginTop: 8, color: VERDICT_TONE[s.verdict.state] || 'var(--muted)', lineHeight: 1.5 }}>{s.verdict.message}</div>}
                </>
              )}
            </div>
          );
        })}
      </div>
      <p style={{ fontSize: 11, color: 'var(--muted)', marginTop: 14, lineHeight: 1.6, maxWidth: 760 }}>
        Each reply, “no thanks” and bounce counts towards the last email the person got before it. “No thanks” counts replies saying they’re not interested,
        unsubscribes and spam reports. Opens and clicks aren’t tracked: tracking pixels and rewritten links push cold email into Promotions or spam, so replies are what decide a test.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------
export default function CadencePage({ id }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [detail, setDetail] = useState(null);
  const [err, setErr] = useState('');
  const [draft, setDraft] = useState([]);
  const [name, setName] = useState('');
  const [sel, setSel] = useState({ key: null, v: 0 });
  const [tab, setTab] = useState('steps');
  const [busy, setBusy] = useState('');
  const [problems, setProblems] = useState([]);
  const [adding, setAdding] = useState(false);

  const saved = useMemo(() => (detail ? JSON.stringify(toPayload(toDraft(detail.steps))) : ''), [detail]);
  const stepsDirty = Boolean(detail) && JSON.stringify(toPayload(draft)) !== saved;
  const nameDirty = Boolean(detail) && name.trim() !== detail.cadence.name;
  const dirty = stepsDirty || nameDirty;
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  const apply = useCallback((d, { keepDraft = false } = {}) => {
    setDetail(d);
    if (!keepDraft) {
      const next = toDraft(d.steps);
      setDraft(next);
      setName(d.cadence.name);
      setSel((s) => (next.some((x) => x.key === s.key) ? s : { key: next[0]?.key || null, v: 0 }));
    }
  }, []);

  const load = useCallback(async () => {
    try { apply(await api(`/cadences/${id}`), { keepDraft: dirtyRef.current }); setErr(''); } catch (e) { setErr(e.status === 404 ? 'This cadence no longer exists.' : e.message); }
  }, [id, apply]);
  useEffect(() => { setDetail(null); load(); }, [load]);
  usePoll(load, 30000, Boolean(detail) && !busy);

  // Leaving the page with unsaved changes: the browser asks first.
  useEffect(() => {
    if (!dirty) return undefined;
    const onLeave = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [dirty]);

  async function run(key, fn, success) {
    setBusy(key); setProblems([]);
    try {
      const out = await fn();
      if (success) toast(success);
      return out;
    } catch (e) {
      toast(e.message, 'bad');
      if (e.data?.problems?.length > 1) setProblems(e.data.problems);
      else if (e.data?.issues?.length) setProblems(e.data.issues.map((x) => x.message));
      return undefined;
    } finally { setBusy(''); }
  }

  const save = () => run('save', async () => {
    const body = { name: name.trim() };
    if (stepsDirty) body.steps = toPayload(draft);
    const d = await put(`/cadences/${id}`, body);
    apply(d);
    return d;
  }, 'Saved.');

  async function start() {
    if (dirty && !(await save())) return;
    const d = await run('start', () => post(`/cadences/${id}/start`), detail.cadence.status === 'paused' ? 'Resumed.' : 'Started. Emails go out with the next sending window.');
    if (d) apply(d);
  }
  const pause = async () => { const d = await run('pause', () => post(`/cadences/${id}/pause`), 'Paused: nothing goes out until you resume it.'); if (d) apply(d); };
  const end = async () => { const d = await run('end', () => post(`/cadences/${id}/end`), 'Ended. Everyone still in it has stopped.'); if (d) apply(d); };
  const copy = async () => {
    const d = await run('copy', () => post('/cadences', { copy_of: Number(id) }), 'Copied.');
    if (d) navigate(`/outreach/cadences/${d.cadence.id}`);
  };
  const remove = async () => {
    const ok = await run('delete', () => del(`/cadences/${id}`), 'Deleted.');
    if (ok) navigate('/outreach/cadences');
  };
  const back = (e) => {
    if (dirty && !window.confirm('Leave without saving your changes?')) e.preventDefault();
  };

  if (err && !detail) {
    return (
      <div>
        <Link to="/outreach/cadences" className="link" style={{ fontSize: 12 }}>‹ All cadences</Link>
        <div className="err-bar" style={{ marginTop: 12 }}>{err}</div>
      </div>
    );
  }
  if (!detail) return <div style={{ textAlign: 'center', padding: 40 }}><span className="spin" /></div>;

  const c = detail.cadence;
  const readOnly = c.status === 'completed';
  const n = c.counts;
  const days = stepDays(draft);
  const names = stepNames(draft);
  const savedDays = stepDays(toDraft(detail.steps));
  const savedNames = stepNames(toDraft(detail.steps));
  return (
    <div>
      <Link to="/outreach/cadences" className="link" style={{ fontSize: 12 }} onClick={back}>‹ All cadences</Link>

      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginTop: 10, marginBottom: 6, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 260 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <input className="title-input sm" value={name} onChange={(e) => setName(e.target.value)} disabled={readOnly} aria-label="Cadence name" maxLength={120}
              title={readOnly ? undefined : 'Click to rename'} style={{ width: `calc(${Math.max(10, name.length + 1)}ch + 18px)`, maxWidth: '100%' }} />
            <CadenceStatus status={c.status} />
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4, lineHeight: 1.5 }}>
            {describe(draft)}{c.ab_test ? ' · A/B test running' : ''}
            {' · '}{n.active + n.paused} in it now{n.tasks_due ? ` · ${n.tasks_due} task${n.tasks_due === 1 ? '' : 's'} due` : ''} · {n.emails_sent} email{n.emails_sent === 1 ? '' : 's'} sent · {n.replied} replied{c.reply_rate != null ? ` (${pct(c.reply_rate)})` : ''}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {c.status === 'draft' && <button type="button" className="btn btn-teal" disabled={Boolean(busy)} onClick={start}>{busy === 'start' ? 'Starting…' : 'Start cadence'}</button>}
          {c.status === 'paused' && <button type="button" className="btn btn-teal" disabled={Boolean(busy)} onClick={start}>{busy === 'start' ? 'Resuming…' : 'Resume'}</button>}
          {c.status === 'active' && <button type="button" className="btn" disabled={Boolean(busy)} onClick={pause}>Pause</button>}
          {c.status !== 'completed' && c.status !== 'draft' && (
            <ConfirmButton confirmText="Everyone in it stops. End?" onConfirm={end} disabled={Boolean(busy)}>End cadence</ConfirmButton>
          )}
          <button type="button" className="btn" disabled={Boolean(busy)} onClick={copy} title="A new draft with the same steps and words">Copy</button>
          {!n.emails_sent && (
            <ConfirmButton confirmText="Delete it?" onConfirm={remove} disabled={Boolean(busy)}>Delete</ConfirmButton>
          )}
        </div>
      </div>

      {problems.length > 0 && (
        <div className="err-bar" style={{ marginTop: 8 }}>
          {problems.map((p) => <div key={p}>{p}</div>)}
        </div>
      )}
      {c.status === 'draft' && (
        <div style={{ fontSize: 12, color: 'var(--muted)', margin: '8px 0 0', lineHeight: 1.5 }}>
          Nothing goes out until you press Start.{' '}
          {n.people ? `${n.people} ${n.people === 1 ? 'person is' : 'people are'} waiting.` : <>Next: <button type="button" className="link" style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', fontSize: 12 }} onClick={() => setAdding(true)}>add people</button>, then press Start.</>}
        </div>
      )}
      {c.status === 'active' && <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 8 }}>Running. Changes you save apply to everyone in it from their next step.</div>}
      {readOnly && <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 8 }}>This cadence has ended{c.ended_at ? ` (${fmtWhen(c.ended_at)})` : ''}. Copy it to change it and use it again.</div>}

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, margin: '18px 0 16px', flexWrap: 'wrap' }}>
        <Tabs value={tab} onChange={setTab} tabs={[
          { key: 'steps', label: 'Steps' },
          { key: 'people', label: 'People', count: n.people },
          { key: 'results', label: 'Results' },
        ]} />
        {dirty && !readOnly && (
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>Unsaved changes</span>
            <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={() => apply(detail)}>Discard</button>
            <button type="button" className="btn btn-sm btn-teal" disabled={Boolean(busy)} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
          </div>
        )}
      </div>

      {tab === 'steps' && <StepsTab draft={draft} setDraft={setDraft} sel={sel} setSel={setSel} readOnly={readOnly} issues={detail.issues || []} dirty={stepsDirty} />}
      {tab === 'people' && <PeopleTab cadence={c} onChanged={load} />}
      {tab === 'results' && <ResultsTab cadence={c} names={dirty ? savedNames : names} days={dirty ? savedDays : days} onChanged={load} readOnly={readOnly} />}
      <AddPeopleModal open={adding} onClose={() => setAdding(false)} cadence={c} onAdded={load} />
    </div>
  );
}
