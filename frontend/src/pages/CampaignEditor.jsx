import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { del, post, put, qs } from '../api.js';
import { useApi, useDebounced } from '../hooks.js';
import { useOptions } from '../options.js';
import {
  Badge, Button, Callout, Card, ConfirmButton, Dot, Empty, ErrorNote, Field, Input, Loading, Modal, Select, StatusBadge, Tabs, Textarea, Toggle, cx, useAction, useToast,
} from '../components/ui.jsx';
import { IconPause, IconPlay, IconPlus, IconSend, IconTrash } from '../components/Icons.jsx';
import { fmtDate, label, n, timeUntil } from '../format.js';

const TAG_INSERT = {
  first_name: '{{first_name|there}}',
  suburb: '{{suburb|Sydney}}',
  personal_line: '{{personal_line|I came across your recent work and had a few ideas.}}',
  sender_first_name: '{{sender_first_name|The Human Studios team}}',
};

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
  const tone = lint.level === 'good' ? 'good' : lint.level === 'ok' ? 'warn' : 'bad';
  const text = { good: 'Reads like a personal email', ok: 'Mostly fine, a few things to tidy', risky: 'Fix these before sending' }[lint.level];
  return (
    <div className="rounded-lg border border-line bg-white p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="eyebrow">Inbox readiness</div>
          <div className="mt-1 flex items-center gap-2 text-[14px] font-medium"><Dot tone={tone} /> {text}</div>
        </div>
        <div className={cx('font-serif text-3xl', tone === 'good' ? 'text-good' : tone === 'warn' ? 'text-warn' : 'text-bad')}>{lint.score}</div>
      </div>
      {lint.issues.length > 0 && (
        <ul className="mt-3 space-y-1.5 border-t border-line pt-3 text-[12.5px] leading-relaxed">
          {lint.issues.map((i) => (
            <li key={i.code + i.message} className="flex gap-2">
              <span className="mt-1.5"><Dot tone={i.level === 'error' ? 'bad' : i.level === 'warn' ? 'warn' : 'neutral'} /></span>
              <span className={i.level === 'error' ? 'text-bad' : 'text-ink-soft'}>{i.message}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Preview({ campaignId, draft, steps, leads }) {
  const [stepOrder, setStepOrder] = useState(1);
  const [leadId, setLeadId] = useState('');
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-md border border-line-strong bg-white p-0.5">
          {steps.map((_, i) => (
            <button key={i} type="button" onClick={() => setStepOrder(i + 1)} className={cx('rounded px-2.5 py-1 text-[12.5px]', stepOrder === i + 1 ? 'bg-ink text-white' : 'text-ink-soft hover:text-ink')}>
              {i === 0 ? 'Email 1' : `Follow-up ${i}`}
            </button>
          ))}
        </div>
        <Select value={leadId} onChange={(e) => setLeadId(e.target.value)} className="w-auto flex-1 py-1.5 text-[13px]">
          <option value="">{leads.length ? 'First lead in campaign' : 'Sample lead'}</option>
          {leads.slice(0, 200).map((l) => <option key={l.lead_id} value={l.lead_id}>{l.company}</option>)}
        </Select>
      </div>

      <div className="overflow-hidden rounded-lg border border-line bg-white shadow-card">
        {preview?.error ? <p className="p-4 text-sm text-bad">{preview.error}</p> : !preview ? <Loading label="Rendering…" /> : (
          <>
            <div className="space-y-1 border-b border-line bg-paper/50 px-4 py-3 text-[12.5px]">
              <div><span className="inline-block w-14 text-ink-muted">From</span>{preview.from}</div>
              <div><span className="inline-block w-14 text-ink-muted">To</span>{preview.to || '—'}{preview.lead?.sample && <Badge className="ml-2">sample</Badge>}</div>
              <div className="font-medium"><span className="inline-block w-14 font-normal text-ink-muted">Subject</span>{preview.subject || <span className="text-bad">(no subject)</span>}</div>
            </div>
            {preview.html ? (
              <iframe title="Designed email preview" sandbox="" srcDoc={preview.html} className="h-[520px] w-full bg-white" />
            ) : (
              <div className="prose-email max-h-[560px] overflow-y-auto px-5 py-4 scrollbar-thin">{preview.text}</div>
            )}
          </>
        )}
      </div>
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
    <div className="card">
      <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
        <div className="flex items-center gap-3">
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-ink font-serif text-[13px] text-white">{index + 1}</span>
          {isFirst ? <span className="font-medium">First email</span> : (
            <span className="flex flex-wrap items-center gap-2 text-[13.5px]">
              Wait
              <Input type="number" min="1" max="60" value={step.delay_days} onChange={(e) => onChange({ delay_days: Number(e.target.value) || 1 })} className="w-16 py-1 text-center" />
              days, then reply in the same thread
              <span className="text-ink-muted">(sent on the next sending day, inside your hours)</span>
            </span>
          )}
        </div>
        {canRemove && <button type="button" onClick={onRemove} className="rounded p-1.5 text-ink-muted hover:bg-bad-soft hover:text-bad" title="Remove this email"><IconTrash size={16} /></button>}
      </div>
      <div className="space-y-4 px-5 py-4">
        <Field label={isFirst ? 'Subject' : 'Subject (optional)'} hint={isFirst ? 'Short and specific, like you’d write to one person. No exclamation marks.' : 'Leave empty to reply as “Re: your first subject”, which keeps it in the same thread.'}>
          <Input ref={subjectRef} value={step.subject} onFocus={() => { lastFocus.current = 'subject'; }} onChange={(e) => onChange({ subject: e.target.value })} placeholder={isFirst ? 'Quick idea for {{company}}' : 'Re: (first subject)'} />
        </Field>
        <Field label="Message">
          <Textarea ref={bodyRef} rows={isFirst ? 12 : 7} value={step.body_text} onFocus={() => { lastFocus.current = 'body_text'; }} onChange={(e) => onChange({ body_text: e.target.value })} className="font-sans" />
        </Field>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs text-ink-muted">Insert</span>
          {mergeTags.map((t) => (
            <button key={t.key} type="button" title={t.label} onClick={() => insert(t.key)} className="rounded border border-line-strong bg-paper px-2 py-0.5 font-mono text-[11.5px] text-ink-soft hover:border-ink-faint hover:text-ink">
              {t.key}
            </button>
          ))}
        </div>
        <p className="text-xs text-ink-muted">Your signature and the opt-out line are added below the message automatically.</p>
      </div>
    </div>
  );
}

function AddLeadsModal({ open, onClose, campaignId, onDone }) {
  const options = useOptions();
  const [f, setF] = useState({ vertical: '', lead_type: '', min_score: '40', sydney: '' });
  const query = qs({ ...f, has_email: 'true', status: 'new', not_in_campaign: 'true', page_size: 500 });
  const { data, loading } = useApi(open ? `/leads${query}` : null);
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
      </div>
      <div className="mt-5 rounded-md bg-paper px-4 py-3 text-sm">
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
      <div className="mb-6">
        <Link to="/campaigns" className="text-[13px] text-ink-muted">← Campaigns</Link>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <input
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1 py-0.5 font-serif text-[30px] leading-tight text-ink hover:border-line focus:border-gold focus:bg-white focus:outline-none"
              aria-label="Campaign name"
            />
            <StatusBadge status={c.status} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {dirty && <span className="text-xs text-warn">Unsaved changes</span>}
            <Button disabled={!dirty} loading={busy === 'save'} onClick={() => run('save', () => save())}>Save</Button>
            <Button disabled={!connected} title={connected ? '' : 'Connect Gmail first'} onClick={() => setModal('test')}><IconSend size={15} /> Send test</Button>
            {c.status === 'active' ? (
              <Button loading={busy === 'pause'} onClick={pause}><IconPause size={15} /> Pause</Button>
            ) : c.status !== 'completed' && (
              <Button variant="primary" loading={busy === 'start'} onClick={start}><IconPlay size={15} /> {c.status === 'paused' ? 'Resume' : 'Start'}</Button>
            )}
          </div>
        </div>
        {c.paused_reason && <p className="mt-2 text-sm text-warn">{c.paused_reason}</p>}
        {!connected && gmail && (
          <Callout tone="warn" className="mt-4" title="Gmail isn’t connected" action={<Link to="/settings/email" className="btn btn-secondary btn-sm no-underline hover:no-underline">Connect</Link>}>
            You can write and preview emails now. Connect hello@humanstudios.co to send tests and start the campaign.
          </Callout>
        )}
      </div>

      <div className="mb-6 grid grid-cols-3 gap-3 sm:grid-cols-6">
        {[['Leads', s.leads], ['Waiting', s.pending], ['In sequence', s.in_progress], ['Replied', s.replied], ['Bounced', s.bounced], ['Opted out', s.unsubscribed]].map(([k, v]) => (
          <div key={k} className="card px-4 py-3"><div className="eyebrow">{k}</div><div className="mt-1 font-serif text-2xl">{n(v || 0)}</div></div>
        ))}
      </div>

      <Tabs
        className="mb-6"
        value={tab}
        onChange={setTab}
        tabs={[{ key: 'emails', label: 'Emails' }, { key: 'leads', label: 'Leads', count: s.leads }, { key: 'settings', label: 'Settings' }]}
      />

      {tab === 'emails' && (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,440px)]">
          <div className="space-y-4">
            <Card bodyClassName="py-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="label mb-1">Format</div>
                  <div className="flex rounded-md border border-line-strong bg-white p-0.5">
                    {[['plain', 'Plain text · recommended'], ['html', 'Designed']].map(([k, l]) => (
                      <button key={k} type="button" onClick={() => setDraft({ ...draft, format: k })} className={cx('rounded px-3 py-1.5 text-[13px]', draft.format === k ? 'bg-ink text-white' : 'text-ink-soft hover:text-ink')}>{l}</button>
                    ))}
                  </div>
                </div>
                <p className="max-w-md text-xs leading-relaxed text-ink-muted">
                  {draft.format === 'plain'
                    ? 'Sent exactly like an email typed in Gmail: no images, no tracking, no HTML. This is what lands in Primary.'
                    : 'Adds a restrained Human Studios layout. Gmail is more likely to file designed emails under Promotions, so use it for people who already know you.'}
                </p>
              </div>
            </Card>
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
                onClick={() => setDraft({ ...draft, steps: [...draft.steps, { subject: '', body_text: 'Hi {{first_name|there}},\n\n\n\n{{sender_first_name|The Human Studios team}}', body_html: '', delay_days: 4 }] })}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-line-strong py-4 text-[13.5px] text-ink-soft hover:border-ink-faint hover:text-ink"
              >
                <IconPlus size={16} /> Add a follow-up
              </button>
            )}
            {draft.steps.length > 3 && <p className="text-xs text-warn">More than two follow-ups rarely helps and raises spam complaints. Three emails in total is the sweet spot.</p>}
          </div>
          <div className="xl:sticky xl:top-6 xl:self-start">
            <Preview campaignId={id} draft={draft} steps={draft.steps} leads={leads} />
          </div>
        </div>
      )}

      {tab === 'leads' && (
        <Card
          title="Leads in this campaign"
          subtitle="Each lead gets the sequence in order. It stops when they reply, bounce or opt out."
          actions={<Button variant="primary" size="sm" onClick={() => setModal('leads')}><IconPlus size={15} /> Add leads</Button>}
          bodyClassName="p-0"
        >
          {leads.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-[13.5px]">
                <thead className="table-head"><tr><th className="px-5 py-2.5">Company</th><th className="px-2 py-2.5">Email</th><th className="px-2 py-2.5">Status</th><th className="px-2 py-2.5">Next</th><th className="px-2 py-2.5">Last sent</th><th className="px-5 py-2.5" /></tr></thead>
                <tbody className="divide-y divide-line">
                  {leads.map((l) => (
                    <tr key={l.id}>
                      <td className="px-5 py-2.5 font-medium">{l.company}</td>
                      <td className="px-2 py-2.5">{l.email}</td>
                      <td className="px-2 py-2.5"><StatusBadge status={l.status} />{l.error && <div className="mt-1 max-w-[220px] text-xs text-bad">{l.error}</div>}</td>
                      <td className="px-2 py-2.5 text-ink-muted">
                        {['pending', 'in_progress'].includes(l.status) ? `${l.next_step === 1 ? 'Email 1' : `Follow-up ${l.next_step - 1}`} · ${c.status === 'active' ? timeUntil(l.next_send_at) : label(c.status)}` : '—'}
                      </td>
                      <td className="px-2 py-2.5 text-ink-muted">{l.last_sent_at ? fmtDate(l.last_sent_at) : '—'}</td>
                      <td className="px-5 py-2.5 text-right">
                        {!l.last_sent_at && (
                          <button type="button" className="text-xs text-ink-muted hover:text-bad" onClick={() => run('remove', async () => { await del(`/campaigns/${id}/leads/${l.id}`); await reload({ quiet: true }); })}>Remove</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="No leads yet" action={<Button variant="primary" onClick={() => setModal('leads')}>Add leads</Button>}>Add new leads with an email, filtered by sector, type and score.</Empty>
          )}
        </Card>
      )}

      {tab === 'settings' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card title="Campaign settings">
            <div className="space-y-5">
              <Field label="Daily limit for this campaign" hint="Optional. The account-wide limit and warm-up still apply.">
                <Input type="number" min="1" max="500" value={draft.daily_limit} onChange={(e) => setDraft({ ...draft, daily_limit: e.target.value })} placeholder="No extra limit" className="w-40" />
              </Field>
              <Toggle checked={draft.stop_on_reply} onChange={(v) => setDraft({ ...draft, stop_on_reply: v })} label="Stop when they reply" hint="Strongly recommended. Following up after a reply looks automated." />
              <Toggle checked={draft.quote_previous} onChange={(v) => setDraft({ ...draft, quote_previous: v })} label="Quote the previous email in follow-ups" hint="Like a real Gmail reply, so they have the context." />
              <div className="flex justify-end"><Button variant="primary" disabled={!dirty} loading={busy === 'save'} onClick={() => run('save', () => save())}>Save</Button></div>
            </div>
          </Card>
          <Card title="How sending works" subtitle="Set once for every campaign in Settings → Sending.">
            <ul className="space-y-2 text-[13.5px] leading-relaxed text-ink-soft">
              <li>• One email at a time, spaced out randomly across Sydney business hours.</li>
              <li>• Daily cap with a warm-up that grows slowly, plus an hourly cap.</li>
              <li>• At most two emails per company domain per day.</li>
              <li>• Every address is re-checked against unsubscribes and bounces right before it’s sent.</li>
              <li>• Sending pauses itself if bounces climb above the safe limit.</li>
            </ul>
            <Link to="/settings/sending" className="mt-4 inline-block text-[13px]">Sending settings →</Link>
          </Card>
          <Card title="Delete campaign" className="lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <p className="text-sm text-ink-muted">Removes the campaign and its schedule. Sent emails stay in your Gmail; leads stay in your list.</p>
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

