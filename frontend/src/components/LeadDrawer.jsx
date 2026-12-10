import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { del, patch, post } from '../api.js';
import { useApi } from '../hooks.js';
import { useOptions, labelFor } from '../options.js';
import {
  Badge, Button, Callout, ConfirmButton, Drawer, Field, Input, Loading, Modal, Select, StatusBadge, Textarea, useAction,
} from './ui.jsx';
import { IconExternal, IconGlobe, IconInstagram, IconMail, IconPhone } from './Icons.jsx';
import { fmtDate, hostname, label, ROLE_LABEL, shortUrl, TIER_LABEL } from '../format.js';

const SYD_TONE = { high: 'good', medium: 'info', low: 'warn' };
const SYD_LABEL = { high: 'Sydney verified', medium: 'Sydney likely', low: 'Sydney unclear' };

export function SydneyBadge({ confidence }) {
  if (!confidence) return null;
  if (confidence === 'manual') return <Badge>Added manually</Badge>;
  return <Badge tone={SYD_TONE[confidence] || 'neutral'}>{SYD_LABEL[confidence] || confidence}</Badge>;
}

function SendEmailModal({ lead, open, onClose, onSent }) {
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [busy, run] = useAction();
  useEffect(() => {
    if (open) {
      setSubject('');
      setBody(`Hi ${lead.first_name || 'there'},\n\n\n\nBest,\n`);
    }
  }, [open, lead.first_name]);
  const send = () => run('send', async () => {
    await post(`/leads/${lead.id}/send`, { subject, body_text: body });
    onSent();
    onClose();
  }, { success: `Sent to ${lead.email}.` });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Email ${lead.company}`}
      subtitle={`To ${lead.email} from your Gmail. Your signature and opt-out line are added automatically.`}
      wide
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy === 'send'} disabled={!subject.trim() || !body.trim()} onClick={send}>Send now</Button></>}
    >
      <div className="space-y-4">
        <Field label="Subject"><Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="A short, specific subject" autoFocus /></Field>
        <Field label="Message" hint="Plain text, like a normal Gmail message. It counts towards today’s sending limit."><Textarea rows={11} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

export default function LeadDrawer({ leadId, onClose, onChanged }) {
  const options = useOptions();
  const { data, reload } = useApi(leadId ? `/leads/${leadId}` : null);
  const [form, setForm] = useState(null);
  const [emailOpen, setEmailOpen] = useState(false);
  const [busy, run] = useAction();

  useEffect(() => {
    if (data?.lead) {
      const l = data.lead;
      setForm({ first_name: l.first_name || '', contact_name: l.contact_name || '', email: l.email || '', personal_line: l.personal_line || '', notes: l.notes || '', status: l.status });
    }
  }, [data]);

  if (!leadId) return null;
  const lead = data?.lead;
  const dirty = lead && form && ['first_name', 'contact_name', 'email', 'personal_line', 'notes', 'status'].some((k) => (form[k] || '') !== (lead[k] || ''));
  const save = () => run('save', async () => {
    const body = {};
    for (const k of ['first_name', 'contact_name', 'email', 'personal_line', 'notes', 'status']) if ((form[k] || '') !== (lead[k] || '')) body[k] = form[k] || null;
    await patch(`/leads/${lead.id}`, body);
    await reload({ quiet: true });
    onChanged?.();
  }, { success: 'Saved.' });

  return (
    <Drawer
      open
      onClose={onClose}
      title={lead?.company || 'Lead'}
      subtitle={lead && (
        <span className="flex flex-wrap items-center gap-2">
          {lead.website_url && <a href={lead.website_url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1"><IconGlobe size={14} />{hostname(lead.website_url)}</a>}
          {lead.instagram && <a href={lead.instagram} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1"><IconInstagram size={14} />Instagram</a>}
          <StatusBadge status={lead.status} />
        </span>
      )}
      actions={lead?.email && !data.suppressed && <Button size="sm" variant="primary" onClick={() => setEmailOpen(true)}><IconMail size={15} /> Email</Button>}
    >
      {!lead || !form ? <Loading /> : (
        <div className="space-y-6">
          {data.suppressed && <Callout tone="warn" title="Do not contact">This address unsubscribed, bounced or was blocked. It can’t be emailed.</Callout>}
          {lead.no_solicit && <Callout tone="warn" title="Their website asks not to be emailed">“{lead.no_solicit_evidence}”. Under the Spam Act, campaigns skip this lead.</Callout>}

          <section className="card p-5">
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <div className="eyebrow">Score</div>
                <div className="mt-1 font-serif text-4xl">{lead.quality_score ?? '—'}</div>
                <div className="mt-1 flex flex-wrap gap-1.5">{lead.tier && <Badge tone="gold">{TIER_LABEL[lead.tier] || lead.tier}</Badge>}</div>
              </div>
              <div>
                <div className="eyebrow">Sector</div>
                <div className="mt-1.5 text-[14px]">{labelFor(options, 'verticals', lead.vertical)}</div>
                <div className="text-xs text-ink-muted">{labelFor(options, 'leadTypes', lead.lead_type)}{lead.category ? ` · ${lead.category}` : ''}</div>
              </div>
              <div>
                <div className="eyebrow">Location</div>
                <div className="mt-1.5 text-[14px]">{[lead.suburb, lead.postcode].filter(Boolean).join(' ') || 'Sydney'}</div>
                <div className="mt-1"><SydneyBadge confidence={lead.sydney_confidence} /></div>
              </div>
            </div>
            {lead.description && <p className="mt-4 border-t border-line pt-4 text-[13.5px] leading-relaxed text-ink-soft">{lead.description}</p>}
          </section>

          <section>
            <h3 className="mb-3 text-lg">Contact</h3>
            <div className="card divide-y divide-line">
              <div className="flex items-start gap-3 px-4 py-3">
                <IconMail className="mt-0.5 shrink-0 text-ink-muted" />
                <div className="min-w-0 flex-1">
                  {lead.email ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{lead.email}</span>{lead.email_role && <Badge>{ROLE_LABEL[lead.email_role] || lead.email_role}</Badge>}</div>
                      {lead.email_source_url && <a href={lead.email_source_url} target="_blank" rel="noreferrer noopener" className="text-xs">Found on {shortUrl(lead.email_source_url)}</a>}
                    </>
                  ) : <span className="text-ink-muted">No public email{lead.contact_form_url ? ' — use their contact form' : ''}</span>}
                </div>
              </div>
              {lead.contact_form_url && (
                <a href={lead.contact_form_url} target="_blank" rel="noreferrer noopener" className="flex items-center gap-3 px-4 py-3 text-[13.5px]"><IconExternal className="text-ink-muted" /> Contact form</a>
              )}
              {lead.phone && <div className="flex items-center gap-3 px-4 py-3 text-[13.5px]"><IconPhone className="text-ink-muted" /> {lead.phone}</div>}
              {(lead.emails || []).filter((e) => e.email !== lead.email).length > 0 && (
                <div className="px-4 py-3">
                  <div className="eyebrow mb-2">Other addresses on their site</div>
                  <ul className="space-y-1.5">
                    {lead.emails.filter((e) => e.email !== lead.email).map((e) => (
                      <li key={e.email} className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                        <span>{e.email} <span className="text-ink-muted">· {ROLE_LABEL[e.role] || e.role}</span></span>
                        <button type="button" className="text-xs text-gold-dark hover:underline" onClick={() => setForm({ ...form, email: e.email })}>Use this one</button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </section>

          <section>
            <h3 className="mb-1 text-lg">Personalise</h3>
            <p className="mb-3 text-[13px] text-ink-muted">A specific line about them makes the biggest difference to replies (and to landing in Primary).</p>
            <div className="card space-y-4 p-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="First name" hint="Used in “Hi {{first_name|there}}”"><Input value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} placeholder="e.g. Sophie" /></Field>
                <Field label="Contact name / role"><Input value={form.contact_name} onChange={(e) => setForm({ ...form, contact_name: e.target.value })} placeholder="e.g. Sophie Lee, Marketing" /></Field>
              </div>
              <Field label="Email address"><Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
              <Field label="Personal line" hint="Fills {{personal_line}} in your templates. One sentence about their recent collection, launch, campaign or store.">
                <Textarea rows={2} value={form.personal_line} onChange={(e) => setForm({ ...form, personal_line: e.target.value })} placeholder="Loved the resort collection shoot at Palm Beach. The light in those images is beautiful." />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Status">
                  <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                    {['new', 'contacted', 'replied', 'bounced', 'unsubscribed'].map((s) => <option key={s} value={s}>{label(s)}</option>)}
                  </Select>
                </Field>
              </div>
              <Field label="Notes"><Textarea rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
              <div className="flex justify-end"><Button variant="primary" disabled={!dirty} loading={busy === 'save'} onClick={save}>Save changes</Button></div>
            </div>
          </section>

          {((lead.signals || []).length > 0 || lead.sydney_evidence) && (
            <section>
              <h3 className="mb-3 text-lg">Why this lead</h3>
              <div className="card space-y-4 p-4 text-[13px]">
                {lead.sydney_evidence && (
                  <div>
                    <div className="eyebrow mb-1">Sydney evidence</div>
                    <p className="leading-relaxed text-ink-soft">{lead.sydney_evidence}</p>
                  </div>
                )}
                {(lead.signals || []).length > 0 && (
                  <div>
                    <div className="eyebrow mb-1.5">Score breakdown</div>
                    <ul className="grid gap-1 sm:grid-cols-2">
                      {lead.signals.map((s) => <li key={s} className={s.startsWith('-') ? 'text-bad' : 'text-ink-soft'}>{s}</li>)}
                    </ul>
                  </div>
                )}
                <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-ink-muted">
                  {lead.price_median && <span>Typical price ${Math.round(lead.price_median)}</span>}
                  {lead.platform && <span>Site: {lead.platform}</span>}
                  {lead.abn && <span>ABN {lead.abn}</span>}
                  <span>Source: {lead.source}</span>
                  <span>Added {fmtDate(lead.created_at)}</span>
                </div>
              </div>
            </section>
          )}

          <section>
            <h3 className="mb-3 text-lg">Activity</h3>
            {data.campaigns.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-2">
                {data.campaigns.map((c) => (
                  <Link key={c.id} to={`/campaigns/${c.campaign_id}`} className="no-underline"><Badge tone="info">{c.name}: {label(c.status)}</Badge></Link>
                ))}
              </div>
            )}
            {data.messages.length ? (
              <ul className="card divide-y divide-line">
                {data.messages.map((m) => (
                  <li key={m.id} className="px-4 py-3">
                    <div className="flex items-center justify-between gap-3 text-[13px]">
                      <span className="flex items-center gap-2">
                        <Badge tone={m.direction === 'in' ? 'good' : 'neutral'}>{m.direction === 'in' ? label(m.kind) : m.kind === 'campaign' ? `Email ${m.step_order || ''}` : label(m.kind)}</Badge>
                        <span className="font-medium">{m.subject}</span>
                      </span>
                      <span className="shrink-0 text-xs text-ink-muted">{fmtDate(m.created_at)}</span>
                    </div>
                    {m.snippet && <p className="mt-1 line-clamp-2 text-xs text-ink-muted">{m.snippet}</p>}
                  </li>
                ))}
              </ul>
            ) : <p className="text-[13px] text-ink-muted">No emails yet.</p>}
          </section>

          <div className="flex justify-end border-t border-line pt-4">
            <ConfirmButton size="sm" confirmText="Delete this lead?" onConfirm={() => run('delete', async () => { await del(`/leads/${lead.id}`); onChanged?.(); onClose(); }, { success: 'Lead deleted.' })}>
              Delete lead
            </ConfirmButton>
          </div>
          <SendEmailModal lead={lead} open={emailOpen} onClose={() => setEmailOpen(false)} onSent={() => { reload({ quiet: true }); onChanged?.(); }} />
        </div>
      )}
    </Drawer>
  );
}
