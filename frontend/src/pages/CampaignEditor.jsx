import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { del, post, put, qs } from '../api.js';
import { useApi, useDebounced } from '../hooks.js';
import { useOptions } from '../options.js';
import {
  Badge, Button, Callout, Card, ConfirmButton, Empty, ErrorNote, Field, Input, Led, Loading, Modal, Segmented, Select, Stat, Status, StatusBadge, Tabs,
  Textarea, Toggle, cx, useAction, useToast,
} from '../components/ui.jsx';
import { IconMonitor, IconPause, IconPlay, IconPlus, IconSend, IconSmartphone, IconTrash, IconUsers } from '../components/Icons.jsx';
import { fmtDate, label, n, timeUntil } from '../format.js';

const TAG_INSERT = {
  first_name: '{{first_name|there}}',
  suburb: '{{suburb|Sydney}}',
  personal_line: '{{personal_line|I came across your recent work and had a few ideas.}}',
  sender_first_name: '{{sender_first_name|The Human Studios team}}',
};
const TONE = { active: 'run', paused: 'warn', draft: 'idle', completed: 'done' };
const LABEL = { active: 'Sending', paused: 'Paused', draft: 'Draft', completed: 'Finished' };

function fromData(data) {
  const c = data.campaign;
  return {
    name: c.name,
    format: c.format,
    daily_limit: c.daily_limit || '',
    stop_on_reply: c.stop_on_reply,
    quote_previous: c.quote_previous,
    steps: data.steps.map((s) => ({ subject: s.subject, body_text: s.body_text, body_html: s.body_html || '', delay_days: s.delay_days })),
  };
}

function LintPanel({ lint }) {
  if (!lint) return null;
  const tone = lint.level === 'good' ? 'done' : lint.level === 'ok' ? 'warn' : 'err';
  const text = { good: 'Reads like a personal email', ok: 'Mostly fine, a few things to tidy', risky: 'Fix these before sending' }[lint.level];
  return (
    <div className="glass">
      <div className="panel-body">
        <div className="readiness">
          <div>
            <div className="cap mb-2">Inbox readiness</div>
            <Status tone={tone}>{text}</Status>
          </div>
          <div className={cx('stat-n num', tone === 'done' ? 'good' : tone === 'err' ? 'bad' : '')}>{lint.score}</div>
        </div>
        {lint.issues.length > 0 && (
          <ul className="hairline mt-4 space-y-2 pt-3 text-[12.5px] leading-relaxed">
            {lint.issues.map((i) => (
              <li key={i.code + i.message} className="flex gap-2.5">
                <Led tone={i.level === 'error' ? 'err' : i.level === 'warn' ? 'warn' : 'idle'} small className="mt-1" />
                <span className={i.level === 'error' ? 'text-danger' : 'text-cream-300'}>{i.message}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Live preview in the RawLeads style: inbox chrome on metal, the message itself on paper, Desktop or Mobile. */
function Preview({ campaignId, draft, steps, leads }) {
  const [stepOrder, setStepOrder] = useState(1);
  const [leadId, setLeadId] = useState('');
  const [device, setDevice] = useState('desktop');
  const [preview, setPreview] = useState(null);
  const debounced = useDebounced(draft, 450);
  useEffect(() => { if (stepOrder > steps.length) setStepOrder(steps.length || 1); }, [steps.length, stepOrder]);
  useEffect(() => {
    if (!debounced) return;
    let cancelled = false;
    post(`/campaigns/${campaignId}/preview`, { step_order: stepOrder, lead_id: leadId || undefined, draft: debounced })
      .then((r) => { if (!cancelled) setPreview(r); })
      .catch((e) => { if (!cancelled) setPreview({ error: e.message }); });
    return () => { cancelled = true; };
  }, [campaignId, debounced, stepOrder, leadId]);

  const fromName = (preview?.from || '').replace(/\s*<.*$/, '') || 'Human Studios';
  const fromEmail = (preview?.from || '').match(/<([^>]+)>/)?.[1] || '';
  const mobile = device === 'mobile';
  const chrome = (
    <>
      <div className="mail-head">
        <div className="flex items-start justify-between gap-3">
          <div className="mail-subject min-w-0">{preview?.subject || <span className="text-danger">(no subject)</span>}</div>
          <span className="cap shrink-0">Inbox</span>
        </div>
        <div className="mail-from">
          <span className="mail-avatar o-fill">{fromName.charAt(0).toUpperCase()}</span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-semibold text-cream-100">{fromName} <span className="font-normal text-cream-500">&lt;{fromEmail}&gt;</span></div>
            <div className="truncate text-[11.5px] text-cream-500">to {preview?.to || 'recipient'}{preview?.lead?.sample ? ' (sample lead)' : ''}</div>
          </div>
          <span className="shrink-0 text-[11px] text-cream-500">just now</span>
        </div>
      </div>
      {preview?.html ? (
        <iframe title="Designed email preview" sandbox="" srcDoc={preview.html} className="mail-frame" />
      ) : (
        <div className={cx('mail-paper max-h-[600px] overflow-y-auto', mobile && 'mobile')}>{preview?.text}</div>
      )}
    </>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="cap">Live preview <span className="normal-case tracking-normal text-faint">· updates as you type</span></span>
        <Segmented
          value={device}
          onChange={setDevice}
          options={[['desktop', 'Desktop', <IconMonitor key="d" />], ['mobile', 'Mobile', <IconSmartphone key="m" />]]}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {steps.length > 1 && (
          <Segmented
            value={String(stepOrder)}
            onChange={(v) => setStepOrder(Number(v))}
            options={steps.map((_, i) => [String(i + 1), i === 0 ? 'Email 1' : `Follow-up ${i}`])}
          />
        )}
        <Select value={leadId} onChange={(e) => setLeadId(e.target.value)} className="min-w-[160px] flex-1 !py-2 text-[13px]" aria-label="Preview as lead">
          <option value="">{leads.length ? 'First lead in campaign' : 'Sample lead'}</option>
          {leads.slice(0, 200).map((l) => <option key={l.lead_id} value={l.lead_id}>{l.company}</option>)}
        </Select>
      </div>

      {preview?.error ? <Callout tone="bad">{preview.error}</Callout> : !preview ? <div className="well px-5"><Loading label="Rendering…" /></div> : (
        mobile
          ? <div className="mail mobile"><div className="mail-shell">{chrome}</div></div>
          : <div className="mail">{chrome}</div>
      )}
      {preview?.lint && <LintPanel lint={preview.lint} />}
    </div>
  );
}

function StepEditor({ index, step, onChange, onRemove, mergeTags, canRemove }) {
  const subjectRef = useRef(null);
  const bodyRef = useRef(null);
  const lastFocus = useRef('body_text');
  const insert = (key) => {
    const text = TAG_INSERT[key] || `{{${key}}}`;
    const field = lastFocus.current;
    const el = field === 'subject' ? subjectRef.current : bodyRef.current;
    if (!el) return;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    const value = el.value.slice(0, start) + text + el.value.slice(end);
    onChange({ [field]: value });
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(start + text.length, start + text.length); });
  };
  const isFirst = index === 0;
  return (
    <section className="glass">
      <div className="panel-head !items-center">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <span className="step-num">{index + 1}</span>
          {isFirst ? <span className="panel-title">First email</span> : (
            <span className="flex flex-wrap items-center gap-2 text-[13px] text-cream-300">
              Wait
              <Input type="number" min="1" max="60" value={step.delay_days} onChange={(e) => onChange({ delay_days: Number(e.target.value) || 1 })} className="w-16 !py-1.5 text-center" aria-label="Days to wait" />
              days, then reply in the same thread
              <span className="text-cream-500">(on the next sending day, inside your hours)</span>
            </span>
          )}
        </div>
        {canRemove && <button type="button" onClick={onRemove} className="kbtn" title="Remove this email" aria-label="Remove this email"><IconTrash size={13} /></button>}
      </div>
      <div className="panel-body space-y-4">
        <Field label={isFirst ? 'Subject' : 'Subject (optional)'} hint={isFirst ? 'Short and specific, like you’d write to one person. No exclamation marks.' : 'Leave empty to reply as “Re: your first subject”, which keeps it in the same thread.'}>
          <Input ref={subjectRef} value={step.subject} onFocus={() => { lastFocus.current = 'subject'; }} onChange={(e) => onChange({ subject: e.target.value })} placeholder={isFirst ? 'Quick idea for {{company}}' : 'Re: (first subject)'} />
        </Field>
        <Field label="Message">
          <Textarea ref={bodyRef} rows={isFirst ? 12 : 7} value={step.body_text} onFocus={() => { lastFocus.current = 'body_text'; }} onChange={(e) => onChange({ body_text: e.target.value })} />
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <span className="cap mr-1">Insert</span>
          {mergeTags.map((t) => (
            <button key={t.key} type="button" title={t.label} onClick={() => insert(t.key)} className="kbtn merge-key">{`{{${t.key}}}`}</button>
          ))}
        </div>
        <p className="fhint">Your signature and the opt-out line are added below the message automatically.</p>
      </div>
    </section>
  );
}

function AddLeadsModal({ open, onClose, campaignId, onDone }) {
  const options = useOptions();
  const [f, setF] = useState({ vertical: '', lead_type: '', min_score: '40', sydney: '', tag: '' });
  const query = qs({ ...f, has_email: 'true', status: 'new', not_in_campaign: 'true', page_size: 500 });
  const { data, loading } = useApi(open ? `/leads${query}` : null);
  const { data: tagData } = useApi(open ? '/leads/tags' : null);
  const [busy, run] = useAction();
  const toast = useToast();
  const add = () => run('add', async () => {
    const r = await post(`/campaigns/${campaignId}/leads`, { lead_ids: data.rows.map((x) => x.id) });
    const skipped = Object.entries(r.skipped || {}).map(([why, c]) => `${c} ${why}`).join(', ');
    toast(`Added ${r.added} leads.${skipped ? ` Skipped: ${skipped}.` : ''}`);
    onDone();
    onClose();
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add leads"
      subtitle="New leads with an email that aren’t in any campaign yet. You can also pick leads one by one on the Leads page."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!data?.rows?.length} loading={busy === 'add'} onClick={add}>Add {data ? n(data.rows.length) : ''} leads</Button></>}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Sector">
          <Select value={f.vertical} onChange={(e) => setF({ ...f, vertical: e.target.value })}>
            <option value="">All sectors</option>
            {options?.verticals.map((v) => <option key={v.key} value={v.key}>{v.label}</option>)}
          </Select>
        </Field>
        <Field label="Type">
          <Select value={f.lead_type} onChange={(e) => setF({ ...f, lead_type: e.target.value })}>
            <option value="">All types</option>
            {options?.leadTypes.map((v) => <option key={v.key} value={v.key}>{v.label}</option>)}
          </Select>
        </Field>
        <Field label="Minimum score">
          <Select value={f.min_score} onChange={(e) => setF({ ...f, min_score: e.target.value })}>
            {['0', '40', '60', '75'].map((v) => <option key={v} value={v}>{v === '0' ? 'Any' : `${v}+`}</option>)}
          </Select>
        </Field>
        <Field label="Sydney check">
          <Select value={f.sydney} onChange={(e) => setF({ ...f, sydney: e.target.value })}>
            <option value="">Verified or likely</option>
            <option value="high">Verified only</option>
          </Select>
        </Field>
        {(tagData?.tags || []).length > 0 && (
          <Field label="Tag" className="sm:col-span-2">
            <Select value={f.tag} onChange={(e) => setF({ ...f, tag: e.target.value })}>
              <option value="">Any tag</option>
              {tagData.tags.map((t) => <option key={t.tag} value={t.tag}>{t.tag} ({t.n})</option>)}
            </Select>
          </Field>
        )}
      </div>
      <div className="readout mt-5 flex items-center gap-3 text-[13px] text-cream-300">
        <Led tone={loading || !data ? 'queue' : data.rows.length ? 'done' : 'idle'} />
        {loading || !data ? 'Counting…' : data.rows.length ? `${n(data.rows.length)} leads match${data.total > data.rows.length ? ` (first ${n(data.rows.length)} of ${n(data.total)})` : ''}.` : 'No new leads match these filters.'}
      </div>
    </Modal>
  );
}

function TestModal({ open, onClose, campaignId, draft, leads, connectedEmail }) {
  const [to, setTo] = useState('');
  const [stepOrder, setStepOrder] = useState(1);
  const [busy, run] = useAction();
  useEffect(() => { if (open) setTo(connectedEmail || ''); }, [open, connectedEmail]);
  const send = () => run('send', async () => {
    await post(`/campaigns/${campaignId}/test`, { to, step_order: stepOrder, lead_id: leads[0]?.lead_id, draft });
    onClose();
  }, { success: `Test sent to ${to}.` });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Send a test"
      subtitle="Sent through Gmail exactly like the real thing, with “[Test]” in the subject."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy === 'send'} disabled={!to} onClick={send}><IconSend size={15} /> Send test</Button></>}
    >
      <div className="space-y-4">
        <Field label="Send to" hint="Tip: send to a personal Gmail address (not hello@ itself) to see which tab it lands in. For a spam score, use the address mail-tester.com gives you.">
          <Input value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Field label="Which email">
          <Select value={stepOrder} onChange={(e) => setStepOrder(Number(e.target.value))}>
            {draft.steps.map((_, i) => <option key={i} value={i + 1}>{i === 0 ? 'Email 1' : `Follow-up ${i}`}</option>)}
          </Select>
        </Field>
      </div>
    </Modal>
  );
}

export default function CampaignEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { refreshNav } = useOutletContext() || {};
  const { data, error, reload } = useApi(`/campaigns/${id}`);
  const { data: tpl } = useApi('/templates');
  const { data: gmail } = useApi('/gmail/status');
  const [draft, setDraft] = useState(null);
  const [tab, setTab] = useState('emails');
  const [modal, setModal] = useState(null);
  const [busy, run] = useAction();
  const toast = useToast();

  useEffect(() => { if (data && !draft) setDraft(fromData(data)); }, [data, draft]);
  const saved = useMemo(() => (data ? JSON.stringify(fromData(data)) : ''), [data]);
  const dirty = draft && JSON.stringify(draft) !== saved;

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data || !draft) return <Loading />;
  const c = data.campaign;
  const s = c.stats || {};
  const setStep = (i, patchObj) => setDraft((d) => ({ ...d, steps: d.steps.map((st, j) => (j === i ? { ...st, ...patchObj } : st)) }));

  const save = async ({ quiet } = {}) => {
    await put(`/campaigns/${id}`, { ...draft, daily_limit: draft.daily_limit ? Number(draft.daily_limit) : null });
    const fresh = await reload({ quiet: true });
    if (fresh) setDraft(fromData(fresh));
    if (!quiet) toast('Saved.');
  };
  const start = () => run('start', async () => {
    if (dirty) await save({ quiet: true });
    await post(`/campaigns/${id}/start`);
    await reload({ quiet: true });
    refreshNav?.();
  }, { success: 'Campaign started. Emails go out one at a time during Sydney business hours.' });
  const pause = () => run('pause', async () => { await post(`/campaigns/${id}/pause`); await reload({ quiet: true }); }, { success: 'Campaign paused.' });

  const leads = data.leads || [];
  const connected = gmail?.connected;

  return (
    <>
      <div className="trail cap"><Link to="/campaigns">← Campaigns</Link></div>
      <div className="section-head !mb-2 !flex-nowrap max-lg:!flex-wrap">
        <div className="flex min-w-0 flex-1 items-center gap-4 max-lg:basis-full">
          <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className="title-input" aria-label="Campaign name" />
          <Status tone={TONE[c.status]} className="shrink-0">{LABEL[c.status] || c.status}</Status>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {dirty && <span className="tag tag-yellow">Unsaved</span>}
          <Button disabled={!dirty} loading={busy === 'save'} onClick={() => run('save', () => save())}>Save</Button>
          <Button disabled={!connected} title={connected ? '' : 'Connect Gmail first'} onClick={() => setModal('test')}><IconSend size={14} /> Send test</Button>
          {c.status === 'active' ? (
            <Button loading={busy === 'pause'} onClick={pause}><IconPause size={14} /> Pause</Button>
          ) : c.status !== 'completed' && (
            <Button variant="primary" loading={busy === 'start'} onClick={start}><IconPlay size={14} /> {c.status === 'paused' ? 'Resume' : 'Start'}</Button>
          )}
        </div>
      </div>
      {c.paused_reason && <p className="mb-2 text-[13px] text-caution">{c.paused_reason}</p>}
      {!connected && gmail && (
        <Callout tone="warn" className="mb-4 mt-3" title="Gmail isn’t connected" action={<Link to="/settings/email" className="kbtn">Connect</Link>}>
          You can write and preview emails now. Connect hello@humanstudios.co to send tests and start the campaign.
        </Callout>
      )}

      <div className="stats-row mt-5 !grid-cols-3 lg:!grid-cols-6">
        <Stat label="Leads" value={n(s.leads || 0)} tone="cream" />
        <Stat label="Waiting" value={n(s.pending || 0)} tone="cream" />
        <Stat label="In sequence" value={n(s.in_progress || 0)} tone="cream" />
        <Stat label="Replied" value={n(s.replied || 0)} tone={s.replied ? 'good' : 'cream'} />
        <Stat label="Bounced" value={n(s.bounced || 0)} tone={s.bounced ? 'bad' : 'cream'} />
        <Stat label="Opted out" value={n(s.unsubscribed || 0)} tone="cream" />
      </div>

      <Tabs
        className="mb-6"
        value={tab}
        onChange={setTab}
        tabs={[{ key: 'emails', label: 'Emails' }, { key: 'leads', label: 'Leads', count: s.leads }, { key: 'settings', label: 'Settings' }]}
      />

      {tab === 'emails' && (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,460px)]">
          <div className="min-w-0 space-y-5">
            <div className="glass">
              <div className="panel-body flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="flabel">Format</div>
                  <Segmented value={draft.format} onChange={(k) => setDraft({ ...draft, format: k })} options={[['plain', 'Plain text · recommended'], ['html', 'Designed']]} />
                </div>
                <p className="sub max-w-md">
                  {draft.format === 'plain'
                    ? 'Sent exactly like an email typed in Gmail: no images, no tracking, no HTML. This is what lands in Primary.'
                    : 'Adds a restrained Human Studios layout. Gmail is more likely to file designed emails under Promotions, so use it for people who already know you.'}
                </p>
              </div>
            </div>
            {draft.steps.map((st, i) => (
              <StepEditor
                key={i}
                index={i}
                step={st}
                mergeTags={tpl?.mergeTags || []}
                canRemove={draft.steps.length > 1}
                onChange={(p) => setStep(i, p)}
                onRemove={() => setDraft({ ...draft, steps: draft.steps.filter((_, j) => j !== i) })}
              />
            ))}
            {draft.steps.length < 6 && (
              <button
                type="button"
                className="add-step"
                onClick={() => setDraft({ ...draft, steps: [...draft.steps, { subject: '', body_text: 'Hi {{first_name|there}},\n\n\n\n{{sender_first_name|The Human Studios team}}', body_html: '', delay_days: 4 }] })}
              >
                <IconPlus size={15} /> Add a follow-up
              </button>
            )}
            {draft.steps.length > 3 && <p className="text-[12.5px] text-caution">More than two follow-ups rarely helps and raises spam complaints. Three emails in total is the sweet spot.</p>}
          </div>
          <div className="min-w-0 xl:sticky xl:top-0 xl:self-start">
            <Preview campaignId={id} draft={draft} steps={draft.steps} leads={leads} />
          </div>
        </div>
      )}

      {tab === 'leads' && (
        <Card
          title="Leads in this campaign"
          subtitle="Each lead gets the sequence in order. It stops when they reply, bounce or opt out."
          actions={<Button variant="primary" size="sm" onClick={() => setModal('leads')}><IconPlus size={14} /> Add leads</Button>}
        >
          {leads.length ? (
            <div className="well">
              <div className="table-scroll">
                <table className="min-w-[760px]">
                  <thead><tr><th>Company</th><th>Email</th><th>Status</th><th>Next</th><th>Last sent</th><th aria-label="Actions" /></tr></thead>
                  <tbody>
                    {leads.map((l) => (
                      <tr key={l.id}>
                        <td className="td-main">{l.company}</td>
                        <td className="text-cream-300">{l.email}</td>
                        <td><StatusBadge status={l.status} />{l.error && <div className="mt-1 max-w-[220px] text-xs text-danger">{l.error}</div>}</td>
                        <td className="j-date">
                          {['pending', 'in_progress'].includes(l.status) ? `${l.next_step === 1 ? 'Email 1' : `Follow-up ${l.next_step - 1}`} · ${c.status === 'active' ? timeUntil(l.next_send_at) : label(c.status)}` : '—'}
                        </td>
                        <td className="j-date">{l.last_sent_at ? fmtDate(l.last_sent_at) : '—'}</td>
                        <td className="text-right">
                          {!l.last_sent_at && (
                            <button type="button" className="kbtn" title="Remove from campaign" onClick={() => run('remove', async () => { await del(`/campaigns/${id}/leads/${l.id}`); await reload({ quiet: true }); })}>Remove</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <Empty icon={<IconUsers size={22} />} title="No leads yet" action={<Button variant="primary" onClick={() => setModal('leads')}>Add leads</Button>}>Add new leads with an email, filtered by sector, type, score and tag.</Empty>
          )}
        </Card>
      )}

      {tab === 'settings' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card title="Campaign settings" footer={<Button variant="primary" disabled={!dirty} loading={busy === 'save'} onClick={() => run('save', () => save())}>Save</Button>}>
            <div className="space-y-5">
              <Field label="Daily limit for this campaign" hint="Optional. The account-wide limit and warm-up still apply.">
                <Input type="number" min="1" max="500" value={draft.daily_limit} onChange={(e) => setDraft({ ...draft, daily_limit: e.target.value })} placeholder="No extra limit" className="w-40" />
              </Field>
              <Toggle checked={draft.stop_on_reply} onChange={(v) => setDraft({ ...draft, stop_on_reply: v })} label="Stop when they reply" hint="Strongly recommended. Following up after a reply looks automated." />
              <Toggle checked={draft.quote_previous} onChange={(v) => setDraft({ ...draft, quote_previous: v })} label="Quote the previous email in follow-ups" hint="Like a real Gmail reply, so they have the context." />
            </div>
          </Card>
          <Card title="How sending works" subtitle="Set once for every campaign in Settings → Sending.">
            <ul className="space-y-2.5 text-[13px] leading-relaxed text-cream-300">
              {[
                'One email at a time, spaced out randomly across Sydney business hours.',
                'Daily cap with a warm-up that grows slowly, plus an hourly cap.',
                'At most two emails per company domain per day.',
                'Every address is re-checked against unsubscribes and bounces right before it’s sent.',
                'Sending pauses itself if bounces climb above the safe limit.',
              ].map((t) => <li key={t} className="flex gap-2.5"><Led tone="run" small className="mt-1.5 !animate-none" />{t}</li>)}
            </ul>
            <Link to="/settings/sending" className="link mt-4 inline-block text-[12.5px]">Sending settings →</Link>
          </Card>
          <Card title="Delete campaign" className="lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <p className="sub">Removes the campaign and its schedule. Sent emails stay in your Gmail; leads stay in your list.</p>
              <ConfirmButton confirmText="Delete campaign?" onConfirm={() => run('delete', async () => { await del(`/campaigns/${id}`); navigate('/campaigns'); }, { success: 'Campaign deleted.' })}>Delete campaign</ConfirmButton>
            </div>
          </Card>
        </div>
      )}

      <AddLeadsModal open={modal === 'leads'} onClose={() => setModal(null)} campaignId={id} onDone={() => reload({ quiet: true })} />
      <TestModal open={modal === 'test'} onClose={() => setModal(null)} campaignId={id} draft={draft} leads={leads} connectedEmail={gmail?.email} />
    </>
  );
}
