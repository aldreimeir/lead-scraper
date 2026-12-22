import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { del, patch, post, SLOW } from '../api.js';
import { useApi, usePoll } from '../hooks.js';
import { useOptions, labelFor } from '../options.js';
import {
  Badge, Button, Callout, ConfirmButton, Drawer, Field, Input, Loading, Modal, Select, StatusBadge, Textarea, useAction, useFieldControl,
} from './ui.jsx';
import { IconExternal, IconGlobe, IconInstagram, IconMail, IconPhone, IconUsers } from './Icons.jsx';
import { fmtDate, hostname, label, ROLE_LABEL, shortUrl, TIER_LABEL } from '../format.js';
import { AttachmentPicker, SentFiles, attachmentIds } from '../pages/outreach/attachments.jsx';

const SYD_TONE = { high: 'good', medium: 'info', low: 'warn' };
const SYD_LABEL = { high: 'Sydney verified', medium: 'Sydney likely', low: 'Sydney unclear' };

export function SydneyBadge({ confidence }) {
  if (!confidence) return null;
  if (confidence === 'manual') return <Badge>Added manually</Badge>;
  return <Badge tone={SYD_TONE[confidence] || 'neutral'}>{SYD_LABEL[confidence] || confidence}</Badge>;
}

/** Multi-chip input for a lead's own tags. */
export function TagInput({ value, onChange, suggestions = [] }) {
  const [text, setText] = useState('');
  const tie = useFieldControl();
  const add = (raw) => {
    const t = raw.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 40);
    if (t && !value.includes(t) && value.length < 20) onChange([...value, t]);
    setText('');
  };
  return (
    <div className="chip-box">
      {value.map((t) => (
        <span key={t} className="chip">
          {t}
          <button type="button" className="chip-x" aria-label={`Remove ${t}`} onClick={() => onChange(value.filter((x) => x !== t))}>×</button>
        </span>
      ))}
      <input
        {...tie}
        className="chip-input"
        value={text}
        list="lead-tag-suggestions"
        placeholder={value.length ? '' : 'Add a tag and press Enter'}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ',') && text.trim()) { e.preventDefault(); add(text); }
          if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={() => text.trim() && add(text)}
      />
      <datalist id="lead-tag-suggestions">{suggestions.filter((s) => !value.includes(s)).map((s) => <option key={s} value={s} />)}</datalist>
    </div>
  );
}

function SendEmailModal({ lead, open, onClose, onSent, firstEmail }) {
  const { data: meta } = useApi(open ? '/outreach/meta' : null);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [files, setFiles] = useState([]);
  const [busy, run] = useAction();
  useEffect(() => {
    if (open) {
      setSubject('');
      setBody(`Hi ${lead.first_name || 'there'},\n\n\n\nBest,\n`);
      setFiles([]);
    }
  }, [open, lead.first_name]);
  // Outside sending hours or over a limit it waits in the queue and goes first, and the answer says why.
  const send = () => run('send', async () => {
    const out = await post(`/leads/${lead.id}/send`, { subject, body_text: body, attachment_ids: attachmentIds(files) }, SLOW);
    onSent();
    onClose();
    return out;
  }, { success: (out) => (out?.queued ? out.message : `Sent to ${lead.email}.`) });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Email ${lead.company}`}
      subtitle={`To ${lead.email} from your Gmail, in plain text. Your ${meta?.booking ? 'booking line, ' : ''}signature and opt-out line are added automatically.`}
      wide
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy === 'send'} disabled={!subject.trim() || !body.trim()} onClick={send}><IconMail size={15} /> Send now</Button></>}
    >
      <div className="space-y-4">
        <Field label="Subject"><Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="A short, specific subject" autoFocus /></Field>
        <Field label="Message" hint="Plain text, like a normal Gmail message. It keeps to the sending hours and limits: if it can’t go now, it waits in the queue and goes first."><Textarea rows={11} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
        <div>
          <div className="flabel">Files</div>
          <AttachmentPicker boxed={false} files={files} onChange={setFiles} firstEmail={firstEmail} />
        </div>
      </div>
    </Modal>
  );
}

// When their own website was last read for changes, and "Check now" (src/watch/ on the server).
function WatchLine({ watch, website, onCheck, busy }) {
  if (!website) return null;
  if (!watch?.enabled) return <p className="sub mt-3">Change tracking is off (Settings → Data sources).</p>;
  const due = watch.watched && watch.next_check_at && new Date(watch.next_check_at) <= new Date();
  let text;
  if (due) text = 'Their website will be read again in the next few minutes, unless a search is running.';
  else if (watch.checked_at) {
    text = `Their website was last read ${fmtDate(watch.checked_at, { time: false })}${watch.next_check_at ? `, and is read again about ${fmtDate(watch.next_check_at, { time: false })}` : ''}.`;
    if (watch.attempts > 0) text += ' It couldn’t be read on the last try.';
  } else if (watch.next_check_at) text = `Their website is first read for changes about ${fmtDate(watch.next_check_at, { time: false })}.`;
  else text = 'Their website is read about once a month, and what changes shows here.';
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
      <p className="sub">{text}</p>
      {!due && <Button size="sm" onClick={onCheck} loading={busy}>Check now</Button>}
    </div>
  );
}

const SIGN_SOURCE = { site: 'New on their website', press: 'In the trade press' };
// The person a "new marketing lead" or "new head" sign names ("New Head of Marketing: Jane Smith"), for the greeting.
function signPerson(sign) {
  if (!['new_marketing_lead', 'new_leader'].includes(sign?.key)) return null;
  const m = /^New (.+?)(?: on their team)?: (.+)$/.exec(String(sign.label || ''));
  return m ? { title: m[1], name: m[2], first: m[2].split(/\s+/)[0] } : null;
}

function Section({ title, sub, children, className }) {
  return (
    <section className={className}>
      <div className="cap mb-1">{title}</div>
      {sub && <p className="sub mb-3">{sub}</p>}
      <div className={sub ? '' : 'mt-2'}>{children}</div>
    </section>
  );
}

const FIELDS = ['first_name', 'contact_name', 'email', 'personal_line', 'notes', 'status'];

// What's known about a person's address: who checked it and what they said.
const CHECK_LABEL = {
  valid: 'verified by Hunter',
  verified: 'verified in the imported file',
  unverified: 'not verified',
  invalid: 'doesn’t take mail',
  accept_all: 'can’t be checked: their server accepts everything',
  webmail: 'a personal webmail address',
  disposable: 'a throwaway address',
  unknown: 'couldn’t be checked',
};
const CHECK_TONE = { valid: 'text-done', verified: 'text-done', invalid: 'text-danger' };
const SOURCE_LABEL = { website: 'their website', apollo: 'Apollo', import: 'an import', hunter: 'Hunter' };

/** Where each thing about a person came from, in one line. */
function personSources(p) {
  const parts = [<span key="who">Named by {SOURCE_LABEL[p.source] || p.source}{p.source_url ? <> on <a href={p.source_url} target="_blank" rel="noreferrer noopener" className="link">{shortUrl(p.source_url)}</a></> : ''}</span>];
  if (p.email && p.email_source && p.email_source !== p.source) parts.push(<span key="email">email from {SOURCE_LABEL[p.email_source] || p.email_source}</span>);
  if (p.linkedin_url && p.linkedin_source && p.linkedin_source !== p.source) parts.push(<span key="li">LinkedIn from {SOURCE_LABEL[p.linkedin_source] || p.linkedin_source}</span>);
  return parts.reduce((acc, el, i) => (i ? [...acc, ' · ', el] : [el]), []);
}

function findingLine(enrichment, finder) {
  if (enrichment?.state === 'queued') return 'Waiting its turn: people are found while no search is running.';
  if (enrichment?.state === 'working') return 'Looking now…';
  if (enrichment?.note) return `${enrichment.note} ${fmtDate(enrichment.finished_at)}.`;
  return finder?.hunter
    ? 'Reads their team, about, contact and press pages again, then asks Hunter.'
    : 'Reads their team, about, contact and press pages again. Hunter is off (Settings → Data sources).';
}

/** The people at the business: name, title, LinkedIn page and their own address, each with where it came from. */
function People({ data, onUse, onFind, finding, busy }) {
  const { lead, people = [], enrichment, finder } = data;
  const listed = new Set((lead.emails || []).map((e) => e.email));
  return (
    <Section title="People" sub="Who works there, from their own website, your imports and Hunter. Only addresses we’ve seen on their website are emailed without you choosing.">
      {people.length > 0 ? (
        <ul className="well">
          {people.map((p) => (
            <li key={p.id} className="jrow !block !py-3 text-[13px]">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="min-w-0">
                  <span className="font-semibold text-cream-100">{p.full_name}</span>
                  {p.title && <span className="text-cream-500"> · {p.title}</span>}
                </span>
                {p.linkedin_url && <a href={p.linkedin_url} target="_blank" rel="noreferrer noopener" className="link inline-flex items-center gap-1 text-xs">LinkedIn <IconExternal size={12} /></a>}
              </div>
              {p.email && (
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 break-all text-cream-300">
                    {p.email}
                    <span className={CHECK_TONE[p.verification] || 'text-cream-500'}> · {CHECK_LABEL[p.verification] || 'not checked'}</span>
                    {!p.published_url && p.email_source === 'hunter' && <span className="text-cream-500"> · not seen on their website</span>}
                  </span>
                  {p.email !== lead.email && listed.has(p.email) && (
                    <button type="button" className="kbtn" onClick={() => onUse(p)}>Use this one</button>
                  )}
                </div>
              )}
              <div className="mt-1 text-xs text-cream-500">
                {personSources(p)}
                {p.published_url && <> · seen on <a href={p.published_url} target="_blank" rel="noreferrer noopener" className="link">{shortUrl(p.published_url)}</a></>}
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="sub">No one named yet.</p>}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button size="sm" onClick={onFind} loading={busy} disabled={finding}><IconUsers size={14} /> {people.length ? 'Find people again' : 'Find people'}</Button>
        <span className="text-xs text-cream-500" role="status">{findingLine(enrichment, finder)}</span>
      </div>
    </Section>
  );
}

export default function LeadDrawer({ leadId, onClose, onChanged, startWith }) {
  const options = useOptions();
  const { data, reload } = useApi(leadId ? `/leads/${leadId}` : null);
  const { data: tagData } = useApi('/leads/tags');
  const [form, setForm] = useState(null);
  const [emailOpen, setEmailOpen] = useState(false);
  // The personal line being edited started from the suggested one ("Edit first"): saved as drafted, not written.
  const [fromDraft, setFromDraft] = useState(false);
  const [busy, run] = useAction();

  useEffect(() => {
    if (data?.lead) {
      const l = data.lead;
      setForm({ first_name: l.first_name || '', contact_name: l.contact_name || '', email: l.email || '', personal_line: l.personal_line || '', notes: l.notes || '', status: l.status, tags: l.tags || [] });
      setFromDraft(false);
    }
  }, [data]);
  useEffect(() => {
    if (startWith === 'email' && data?.lead?.email && !data.suppressed && !data.lead.no_solicit) setEmailOpen(true);
  }, [startWith, data]);
  // While people are being found, the panel keeps itself up to date.
  const finding = ['queued', 'working'].includes(data?.enrichment?.state);
  usePoll(() => reload({ quiet: true }), 5000, Boolean(leadId && finding));
  // After "Check now", until their website has been read.
  const checking = Boolean(data?.watch?.watched && data.watch.next_check_at && new Date(data.watch.next_check_at) <= new Date());
  usePoll(() => reload({ quiet: true }), 10000, Boolean(leadId && checking));
  const checkNow = () => run('watch', async () => {
    await post(`/leads/${leadId}/watch`, {});
    await reload({ quiet: true });
  });
  const findPeople = () => run('find', async () => {
    await post(`/leads/${leadId}/enrich`, {});
    await reload({ quiet: true });
    onChanged?.();
  });

  if (!leadId) return null;
  const lead = data?.lead;
  const tagsDirty = lead && form && (form.tags || []).join('|') !== (lead.tags || []).join('|');
  // "Jane Smith, Founder" → "Jane", offered as the greeting name when the inbox is generic.
  const namedFirst = /^\p{Lu}[\p{L}'’-]+\s+\S/u.test(form?.contact_name || '') ? form.contact_name.split(/\s+/)[0] : null;
  const dirty = lead && form && (tagsDirty || FIELDS.some((k) => (form[k] || '') !== (lead[k] || '')));
  const save = () => run('save', async () => {
    const body = {};
    for (const k of FIELDS) if ((form[k] || '') !== (lead[k] || '')) body[k] = form[k] || null;
    if ('personal_line' in body) body.personal_line_source = fromDraft ? 'drafted' : 'written';
    if (tagsDirty) body.tags = form.tags;
    await patch(`/leads/${lead.id}`, body);
    await reload({ quiet: true });
    onChanged?.();
  }, { success: 'Saved.' });
  // "Use this line": the suggestion becomes the lead's personal line straight away.
  const useDraft = () => run('draft', async () => {
    await patch(`/leads/${lead.id}`, { personal_line: data.draft.text, personal_line_source: 'drafted' });
    await reload({ quiet: true });
    onChanged?.();
  }, { success: 'Personal line saved.' });
  const showDraft = Boolean(data?.draft) && form && !String(form.personal_line || '').trim();
  const canEmail = lead?.email && !data.suppressed && !lead.no_solicit;
  // Addresses that belong to someone in People are shown there instead.
  const peopleEmails = new Set((data?.people || []).map((p) => p.email).filter(Boolean));
  const otherAddresses = (lead?.emails || []).filter((e) => e.email !== lead.email && !peopleEmails.has(e.email));

  return (
    <Drawer
      open
      onClose={onClose}
      title={lead?.company || 'Lead'}
      subtitle={lead && (
        <span className="flex flex-wrap items-center gap-3">
          {lead.website_url && <a href={lead.website_url} target="_blank" rel="noreferrer noopener" className="link inline-flex items-center gap-1"><IconGlobe size={14} />{hostname(lead.website_url)}</a>}
          {lead.instagram && <a href={lead.instagram} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1"><IconInstagram size={14} />Instagram</a>}
          <StatusBadge status={lead.status} />
        </span>
      )}
      actions={canEmail && <Button size="sm" variant="primary" onClick={() => setEmailOpen(true)}><IconMail size={15} /> Email</Button>}
    >
      {!lead || !form ? <Loading /> : (
        <div className="space-y-7">
          {data.suppressed && <Callout tone="warn" title="Do not contact">This address unsubscribed, bounced or was blocked. It can’t be emailed.</Callout>}
          {lead.no_solicit && <Callout tone="warn" title="Their website asks not to be emailed">“{lead.no_solicit_evidence}”. Under the Spam Act, Outreach skips this lead.</Callout>}

          <div className="grid grid-cols-3 gap-3">
            <div className="stat-card !py-4">
              <div className="stat-l">Score</div>
              <div className="stat-n num">{lead.quality_score ?? '—'}</div>
              <div className="mt-2">{lead.tier ? <Badge tone="signal">{TIER_LABEL[lead.tier] || lead.tier}</Badge> : null}</div>
            </div>
            <div className="stat-card !py-4">
              <div className="stat-l">Sector</div>
              <div className="text-[14px] font-semibold text-cream-100">{labelFor(options, 'verticals', lead.vertical)}</div>
              <div className="mt-1 text-xs text-cream-500">{labelFor(options, 'leadTypes', lead.lead_type)}{lead.category ? ` · ${lead.category}` : ''}</div>
            </div>
            <div className="stat-card !py-4">
              <div className="stat-l">Location</div>
              <div className="text-[14px] font-semibold text-cream-100">{[lead.suburb, lead.postcode].filter(Boolean).join(' ') || 'Sydney'}</div>
              <div className="mt-2"><SydneyBadge confidence={lead.sydney_confidence} /></div>
            </div>
          </div>
          {lead.description && <p className="sub -mt-2">{lead.description}</p>}
          {['agency', 'distributor'].includes(lead.lead_type) && (lead.vendors || []).length > 0 && (
            <p className="sub -mt-2">Luxury brands named on their site: {lead.vendors.join(', ')}</p>
          )}

          {((lead.why_now || []).length > 0 || lead.website_url) && (
            <Section title="Why now" sub="Signs on their website, and news about them, that now may be a good time to write.">
              {(lead.why_now || []).length > 0 ? (
                <ul className="well">
                  {lead.why_now.map((s) => (
                    <li key={s.key} className="jrow !block !py-3 text-[13px]">
                      <div className="font-semibold text-cream-100">{s.label}</div>
                      {s.evidence && <div className="mt-0.5 text-xs text-cream-500">“{s.evidence}”</div>}
                      {s.seen_at && (
                        <div className="mt-0.5 text-xs text-cream-500">
                          {SIGN_SOURCE[s.source] || SIGN_SOURCE.site} · {fmtDate(s.seen_at, { time: false })}
                          {s.url && <> · <a href={s.url} target="_blank" rel="noreferrer noopener" className="link">{s.source === 'press' ? 'Read it' : 'See the page'}</a></>}
                        </div>
                      )}
                      {(() => {
                        const person = signPerson(s);
                        if (!person || !form || lead.email_role === 'personal' || form.first_name === person.first) return null;
                        return (
                          <div className="mt-1 text-xs text-cream-500">
                            <button type="button" className="link font-semibold" onClick={() => setForm({ ...form, first_name: person.first, contact_name: `${person.name}, ${person.title}` })}>Greet {person.first} by name</button>
                            {' '}if {lead.email || 'their inbox'} reaches them, then save.
                          </div>
                        );
                      })()}
                    </li>
                  ))}
                </ul>
              ) : <p className="sub">Nothing yet.</p>}
              <WatchLine watch={data.watch} website={lead.website_url || lead.domain} onCheck={checkNow} busy={busy === 'watch'} />
            </Section>
          )}

          <Section title="Contact">
            <div className="well">
              <div className="jrow !grid" style={{ gridTemplateColumns: 'auto minmax(0,1fr)' }}>
                <IconMail className="mt-0.5 text-cream-500" />
                <div className="min-w-0">
                  {lead.email ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2"><span className="font-semibold text-cream-100">{lead.email}</span>{lead.email_role && <Badge>{ROLE_LABEL[lead.email_role] || lead.email_role}</Badge>}</div>
                      {lead.email_source_url && <a href={lead.email_source_url} target="_blank" rel="noreferrer noopener" className="link text-xs">Found on {shortUrl(lead.email_source_url)}</a>}
                    </>
                  ) : <span className="text-cream-500">No public email{lead.contact_form_url ? ' — use their contact form' : ''}</span>}
                </div>
              </div>
              {lead.contact_form_url && (
                <a href={lead.contact_form_url} target="_blank" rel="noreferrer noopener" className="jrow !grid text-[13px] no-underline" style={{ gridTemplateColumns: 'auto minmax(0,1fr)' }}>
                  <IconExternal className="text-cream-500" /><span className="link">Contact form</span>
                </a>
              )}
              {lead.phone && <div className="jrow !grid text-[13px]" style={{ gridTemplateColumns: 'auto minmax(0,1fr)' }}><IconPhone className="text-cream-500" />{lead.phone}</div>}
              {otherAddresses.length > 0 && (
                <div className="jrow !block">
                  <div className="cap mb-2">Other addresses</div>
                  <ul className="space-y-1.5">
                    {otherAddresses.map((e) => (
                      <li key={e.email} className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                        <span className="min-w-0 text-cream-100">
                          {e.email}
                          <span className="text-cream-500">
                            {e.name ? ` · ${[e.name, e.title].filter(Boolean).join(', ')}` : ''} · {ROLE_LABEL[e.role] || e.role}
                            {e.verified === false ? ' · not verified' : ''}
                          </span>
                        </span>
                        <button
                          type="button"
                          className="kbtn"
                          // Someone named in an import: greet them and name them too.
                          onClick={() => setForm({ ...form, email: e.email, ...(e.name ? { first_name: e.name.split(/\s+/)[0], contact_name: [e.name, e.title].filter(Boolean).join(', ') } : {}) })}
                        >
                          Use this one
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </Section>

          <People
            data={data}
            finding={finding}
            busy={busy === 'find'}
            onFind={findPeople}
            onUse={(p) => setForm({ ...form, email: p.email, first_name: p.full_name.split(/\s+/)[0], contact_name: [p.full_name, p.title].filter(Boolean).join(', ') })}
          />

          <Section title="Personalise" sub="A specific line about them makes the biggest difference to replies (and to landing in Primary).">
            <div className="glass">
              <div className="panel-body space-y-4 !py-5">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    label="First name"
                    hint={namedFirst && !form.first_name
                      ? <>Their site names {form.contact_name}. <button type="button" className="link font-semibold" onClick={() => setForm({ ...form, first_name: namedFirst })}>Greet {namedFirst} by name</button> if this inbox reaches them.</>
                      : 'Used in “Hi {{first_name|there}}”'}
                  >
                    <Input value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} placeholder="e.g. Sophie" />
                  </Field>
                  <Field label="Contact name / role"><Input value={form.contact_name} onChange={(e) => setForm({ ...form, contact_name: e.target.value })} placeholder="e.g. Sophie Lee, Marketing" /></Field>
                </div>
                <Field label="Email address"><Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
                <Field label="Personal line" hint="Fills {{personal_line}} in your templates. One sentence about their recent collection, launch, campaign or store.">
                  <Textarea rows={2} value={form.personal_line} onChange={(e) => setForm({ ...form, personal_line: e.target.value })} placeholder="Loved the resort collection shoot at Palm Beach. The light in those images is beautiful." />
                </Field>
                {showDraft && (
                  <div className="well !p-4">
                    <div className="cap mb-1.5">Suggested line</div>
                    <p className="text-[13.5px] leading-relaxed text-cream-100">{data.draft.text}</p>
                    <p className="mt-1.5 text-xs leading-relaxed text-cream-500">
                      {data.draft.sign.key === 'clients'
                        ? `From the brands named on their site (${data.draft.sign.evidence})`
                        : `From “${data.draft.sign.label}” (Why now, above)`} and {data.draft.project_from === 'sector' && data.draft.sector
                        ? `your line for ${labelFor(options, 'verticals', data.draft.sector)}`
                        : 'your line for every other sector'} in Settings → Sender &amp; signature. Check it’s right before you use it.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="primary" loading={busy === 'draft'} onClick={useDraft}>Use this line</Button>
                      <Button size="sm" onClick={() => { setForm({ ...form, personal_line: data.draft.text }); setFromDraft(true); }}>Edit first</Button>
                    </div>
                  </div>
                )}
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Status">
                    <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                      {['new', 'contacted', 'replied', 'booked', 'bounced', 'unsubscribed'].map((s) => <option key={s} value={s}>{label(s)}</option>)}
                    </Select>
                  </Field>
                  <Field label="Tags" hint="Your own labels, e.g. “met at event”. Filter by them on the Leads page.">
                    <TagInput value={form.tags} onChange={(tags) => setForm({ ...form, tags })} suggestions={(tagData?.tags || []).map((t) => t.tag)} />
                  </Field>
                </div>
                <Field label="Notes"><Textarea rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
              </div>
              <div className="panel-foot"><Button variant="primary" disabled={!dirty} loading={busy === 'save'} onClick={save}>Save changes</Button></div>
            </div>
          </Section>

          {((lead.signals || []).length > 0 || lead.sydney_evidence) && (
            <Section title="Why this lead">
              <div className="readout space-y-4 !p-4 text-[13px]">
                {lead.sydney_evidence && (
                  <div>
                    <div className="flabel">Sydney evidence</div>
                    <p className="leading-relaxed text-cream-300">{lead.sydney_evidence}</p>
                  </div>
                )}
                {(lead.signals || []).length > 0 && (
                  <div>
                    <div className="flabel">Score breakdown</div>
                    <ul className="grid gap-1 sm:grid-cols-2">
                      {lead.signals.map((s) => <li key={s} className={s.startsWith('-') ? 'text-danger' : 'text-cream-300'}>{s}</li>)}
                    </ul>
                  </div>
                )}
                <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-cream-500">
                  {lead.price_median && <span>Typical price ${Math.round(lead.price_median)}</span>}
                  {lead.platform && <span>Site: {lead.platform}</span>}
                  {lead.abn && <span>ABN {lead.abn}</span>}
                  <span>Source: {lead.source}</span>
                  <span>Added {fmtDate(lead.created_at)}</span>
                </div>
              </div>
            </Section>
          )}

          <Section title="Activity">
            {data.campaigns.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-2">
                {data.campaigns.map((c) => (
                  // Opens this person's progress in History: every email, reply and step.
                  <Link key={c.id} to={`/outreach/history?campaign=${c.campaign_id}&person=${c.id}`} className="no-underline" title="See every email, reply and step">
                    <Badge tone="info">
                      {c.origin === 'cadence' ? 'Cadence: ' : ''}{c.name}: {c.paused_at && ['pending', 'in_progress'].includes(c.status) ? 'paused' : label(c.status)}
                    </Badge>
                  </Link>
                ))}
              </div>
            )}
            {data.messages.length ? (
              <div className="well">
                {data.messages.map((m) => (
                  <div key={m.id} className="jrow !block !py-3">
                    <div className="flex items-center justify-between gap-3 text-[13px]">
                      <span className="flex min-w-0 items-center gap-2">
                        <Badge tone={m.direction === 'in' ? 'good' : 'neutral'}>{m.direction === 'in' ? label(m.kind) : m.kind === 'campaign' ? `Email ${m.step_order || ''}` : label(m.kind)}</Badge>
                        <span className="truncate font-semibold text-cream-100">{m.subject}</span>
                      </span>
                      <span className="j-date shrink-0">{fmtDate(m.created_at)}</span>
                    </div>
                    {m.snippet && <p className="mt-1 line-clamp-2 text-xs text-cream-500">{m.snippet}</p>}
                    <SentFiles files={m.attachments} />
                  </div>
                ))}
              </div>
            ) : <p className="sub">No emails yet.</p>}
          </Section>

          <div className="hairline flex justify-end pt-4">
            <ConfirmButton size="sm" confirmText="Delete this lead?" onConfirm={() => run('delete', async () => { await del(`/leads/${lead.id}`); onChanged?.(); onClose(); }, { success: 'Lead deleted.' })}>
              Delete lead
            </ConfirmButton>
          </div>
          <SendEmailModal lead={lead} open={emailOpen} firstEmail={!data.messages.length} onClose={() => setEmailOpen(false)} onSent={() => { reload({ quiet: true }); onChanged?.(); }} />
        </div>
      )}
    </Drawer>
  );
}
