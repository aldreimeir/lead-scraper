import { useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, get, post, qs, SLOW } from '../api.js';
import { useApi, useDebounced, usePoll } from '../hooks.js';
import { useOptions, labelFor } from '../options.js';
import { PageHeader } from '../components/Layout.jsx';
import LeadDrawer, { SydneyBadge } from '../components/LeadDrawer.jsx';
import AddToCadenceModal from './outreach/AddToCadence.jsx';
import {
  Badge, Button, Callout, Checkbox, ConfirmButton, Empty, ErrorNote, Field, Input, Loading, Modal, Progress, Select, StatusBadge, Tabs, useAction, useToast, cx,
} from '../components/ui.jsx';
import { IconDownload, IconMail, IconPlus, IconSearch, IconSend, IconTag, IconTask, IconUpload, IconUsers } from '../components/Icons.jsx';
import { hostname, n, plural, ROLE_LABEL, TIER_LABEL } from '../format.js';

const FILTER_KEYS = ['search', 'vertical', 'lead_type', 'email_type', 'person', 'tier', 'status', 'sydney', 'has_email', 'job', 'not_in_campaign', 'tag', 'why_now', 'sort', 'page'];

// The People filter: what's known about the people at each business (found on their website, imported, or from Hunter).
const PERSON_FILTERS = [
  ['named', 'Someone named'],
  ['verified', 'Verified person’s email'],
  ['linkedin', 'LinkedIn page'],
  ['none', 'No one named yet'],
  ['finding', 'Finding people now'],
];

// The Email filter: the kind of address each lead's main email is, most worth emailing first.
const EMAIL_TYPES = ['personal', 'marketing', 'general', 'sales', 'support', 'other', 'third_party', 'none'];
const EMAIL_TYPE_LABEL = { ...ROLE_LABEL, none: 'No email' };

// Quick views across the top, like the source tabs in RawLeads.
const VIEWS = [
  { key: 'all', label: 'All', set: { status: '', has_email: '', not_in_campaign: '' } },
  { key: 'ready', label: 'Ready to contact', set: { status: 'new', has_email: 'true', not_in_campaign: 'true' } },
  { key: 'contacted', label: 'Contacted', set: { status: 'contacted', has_email: '', not_in_campaign: '' } },
  { key: 'replied', label: 'Replied', set: { status: 'replied', has_email: '', not_in_campaign: '' } },
  { key: 'booked', label: 'Booked a call', set: { status: 'booked', has_email: '', not_in_campaign: '' } },
  { key: 'form', label: 'Form only', set: { status: '', has_email: 'false', not_in_campaign: '' } },
];
const viewOf = (f) => VIEWS.find((v) => Object.entries(v.set).every(([k, val]) => (f[k] || '') === val))?.key || null;

function TagModal({ open, onClose, leadIds, tags, onDone }) {
  const [text, setText] = useState('');
  const [busy, run] = useAction();
  const toast = useToast();
  useEffect(() => { if (open) setText(''); }, [open]);
  const apply = (mode, tag) => run(mode, async () => {
    const r = await post('/leads/bulk-tag', { ids: leadIds, [mode]: [tag] }, SLOW);
    toast(mode === 'add' ? `Tagged ${n(r.updated)} lead${r.updated === 1 ? '' : 's'} “${r.add[0]}”.` : `Removed “${r.remove[0]}” from ${n(r.updated)}.`);
    onDone();
    onClose();
  });
  return (
    <Modal open={open} onClose={onClose} title="Tag leads" subtitle={`${n(leadIds.length)} selected. Tags are your own labels; filter by them any time.`}>
      <Field label="Add a tag">
        <div className="flex gap-2">
          <Input value={text} onChange={(e) => setText(e.target.value)} list="bulk-tag-list" placeholder="e.g. pitch in march" autoFocus onKeyDown={(e) => { if (e.key === 'Enter' && text.trim()) apply('add', text); }} />
          <datalist id="bulk-tag-list">{tags.map((t) => <option key={t.tag} value={t.tag} />)}</datalist>
          <Button variant="primary" disabled={!text.trim()} loading={busy === 'add'} onClick={() => apply('add', text)}>Add</Button>
        </div>
      </Field>
      {tags.length > 0 && (
        <div className="mt-6">
          <div className="flabel">Or remove one</div>
          <div className="flex flex-wrap gap-2">
            {tags.slice(0, 30).map((t) => (
              <button key={t.tag} type="button" className="chip cursor-pointer" disabled={busy === 'remove'} onClick={() => apply('remove', t.tag)} title={`Remove “${t.tag}” from the selected leads`}>
                {t.tag} <span className="chip-x !opacity-80">×</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}

// What an import did, line by line: new leads, leads it filled in, and why any rows or addresses were left out.
function ImportResult({ r }) {
  const list = (o) => Object.entries(o || {}).map(([why, count]) => `${n(count)} ${why}`).join(', ');
  const done = [
    r.added > 0 && `${plural(r.added, 'new lead')}`,
    r.updated > 0 && `${plural(r.updated, 'lead')} you already had, filled in with what was new`,
    r.contacts_added > 0 && `${plural(r.contacts_added, 'contact')} saved on their leads`,
    r.emails_set > 0 && `${plural(r.emails_set, 'lead')} now emailed by name instead of a general inbox`,
    r.unchanged > 0 && `${plural(r.unchanged, 'row')} with nothing new`,
  ].filter(Boolean);
  return (
    <div className="space-y-3 text-[13px]">
      <p className="cap">{r.source ? `${r.source} export` : 'CSV'} · {plural(r.total, 'row')}</p>
      {r.added || r.updated
        ? <ul className="space-y-1.5">{done.map((line) => <li key={line} className="text-cream-100">{line}</li>)}</ul>
        : <p className="text-cream-100">Nothing new: {r.unchanged ? `${r.unchanged === r.total ? 'every row matches' : `${plural(r.unchanged, 'row')} match`} a lead you already have, with the same details.` : 'no row could be added.'}</p>}
      {r.unverified > 0 && (
        <p className="sub">
          {plural(r.unverified, 'address', 'addresses')} {r.unverified === 1 ? 'isn’t' : 'aren’t'} marked verified in {r.source || 'the file'}. {r.unverified === 1 ? 'It’s' : 'They’re'} saved
          on the lead but only emailed if you pick {r.unverified === 1 ? 'it' : 'one'} in the lead’s panel, because guessed addresses bounce.
          {!r.source && ' For addresses you’ve checked yourself, add an email_status column saying verified and import the file again.'}
        </p>
      )}
      {Object.keys(r.skipped || {}).length > 0 && <p className="sub">Rows skipped: {list(r.skipped)}.</p>}
      {Object.keys(r.held || {}).length > 0 && <p className="sub">Addresses left out: {list(r.held)}.</p>}
    </div>
  );
}

function ImportModal({ open, onClose, onDone }) {
  const [file, setFile] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, run] = useAction();
  const reset = () => { setFile(null); setResult(null); };
  const close = () => { reset(); onClose(); };
  const upload = () => run('import', async () => {
    const form = new FormData();
    form.append('file', file);
    setResult(await api('/leads/import', { method: 'POST', form, ...SLOW }));
    onDone();
  });
  return (
    <Modal
      open={open}
      onClose={close}
      title="Import leads from CSV"
      footer={result
        ? <><Button onClick={reset}>Import another</Button><Button variant="primary" onClick={close}>Done</Button></>
        : <><Button onClick={close}>Cancel</Button><Button variant="primary" disabled={!file} loading={busy === 'import'} onClick={upload}>Import</Button></>}
    >
      {result ? <ImportResult r={result} /> : (
        <>
          <p className="sub mb-3">
            Apollo exports work as they are: names, job titles, verified emails, phone numbers, LinkedIn and industry each go in the right place.
            Other files are matched by column name: <span className="kbd">company</span> <span className="kbd">email</span> <span className="kbd">website</span>{' '}
            <span className="kbd">first_name</span> <span className="kbd">suburb</span> <span className="kbd">vertical</span> <span className="kbd">instagram</span> <span className="kbd">notes</span>.
          </p>
          <p className="sub mb-3">
            Only addresses the file marks verified are emailed: in your own sheets, add an <span className="kbd">email_status</span> column
            saying <span className="kbd">verified</span> next to the ones you’ve checked. The rest are saved on the lead, to pick by hand.
          </p>
          <p className="sub mb-4">
            A row for a business you already have adds its new contacts and details to that lead. A lead that hasn’t been emailed yet switches from
            a general inbox (hello@, info@) to the named person. Notes, personal lines and statuses are never overwritten.
          </p>
          <label className="copy-field cursor-pointer !py-2">
            <span className="kbtn pointer-events-none">Choose file</span>
            <span className="min-w-0 flex-1 truncate text-[13px] text-cream-300">{file ? file.name : 'No file chosen (.csv)'}</span>
            <input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] || null)} className="sr-only" />
          </label>
          <p className="fhint mt-3">Only import contacts you’re allowed to email: under the Spam Act, the address must be published for business enquiries or you must have consent.</p>
        </>
      )}
    </Modal>
  );
}

function AddLeadModal({ open, onClose, onDone }) {
  const options = useOptions();
  const empty = { company: '', email: '', website: '', first_name: '', suburb: '', vertical: '' };
  const [f, setF] = useState(empty);
  const [busy, run] = useAction();
  useEffect(() => { if (open) setF(empty); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = () => run('add', async () => {
    await post('/leads', f);
    onDone();
    onClose();
  }, { success: 'Lead added.' });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add a lead"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy === 'add'} disabled={!f.company && !f.website} onClick={save}>Add lead</Button></>}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Company"><Input value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })} autoFocus /></Field>
        <Field label="Website"><Input value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} placeholder="brand.com.au" /></Field>
        <Field label="Email"><Input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="First name"><Input value={f.first_name} onChange={(e) => setF({ ...f, first_name: e.target.value })} /></Field>
        <Field label="Suburb"><Input value={f.suburb} onChange={(e) => setF({ ...f, suburb: e.target.value })} /></Field>
        <Field label="Sector">
          <Select value={f.vertical} onChange={(e) => setF({ ...f, vertical: e.target.value })}>
            <option value="">—</option>
            {options?.verticals.map((v) => <option key={v.key} value={v.key}>{v.label}</option>)}
          </Select>
        </Field>
      </div>
    </Modal>
  );
}

function FilterSelect({ label, value, onChange, children }) {
  const id = useId();
  return (
    <div className="filter-group">
      <label className="flabel" htmlFor={id}>{label}</label>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="!py-2.5">{children}</Select>
    </div>
  );
}

export default function Leads() {
  const options = useOptions();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const filters = useMemo(() => Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) || ''])), [params]);
  const [search, setSearch] = useState(filters.search);
  const debounced = useDebounced(search, 300);
  const [selected, setSelected] = useState(new Set());
  const [openLead, setOpenLead] = useState(() => (/^\d+$/.test(params.get('lead') || '') ? { id: Number(params.get('lead')) } : null));
  const [modal, setModal] = useState(null);
  // A link to one lead (?lead=12, e.g. from a person's progress in Outreach) opens it; then tidy the address bar.
  useEffect(() => {
    if (params.get('lead')) setParams((p) => { p.delete('lead'); return p; }, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, run] = useAction();
  const toast = useToast();
  const { data: tagData, reload: reloadTags } = useApi('/leads/tags');
  const tags = tagData?.tags || [];

  const setFilter = (patchObj) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patchObj)) { if (v) next.set(k, v); else next.delete(k); }
    if (!('page' in patchObj)) next.delete('page');
    setParams(next, { replace: true });
  };
  useEffect(() => { if (debounced !== filters.search) setFilter({ search: debounced }); }, [debounced]); // eslint-disable-line react-hooks/exhaustive-deps

  const page = Number(filters.page) || 1;
  const query = qs({ ...filters, page, page_size: 50 });
  const { data, error, loading, reload } = useApi(`/leads${query}`);
  useEffect(() => { setSelected(new Set()); }, [query]);
  // While people are being found, the list keeps itself up to date.
  const findingNow = (data?.finding?.queued || 0) + (data?.finding?.working || 0);
  usePoll(() => reload({ quiet: true }), 10000, findingNow > 0);
  const findPeople = () => run('find', async () => {
    const r = await post('/leads/enrich', { ids: [...selected] }, SLOW);
    toast(`Finding people at ${n(r.queued)} lead${r.queued === 1 ? '' : 's'}. They’re done one at a time, while no search is running.`);
    setSelected(new Set());
    await reload({ quiet: true });
  });

  const rows = data?.rows || [];
  const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggleAll = () => setSelected(allOnPage ? new Set() : new Set(rows.map((r) => r.id)));
  const toggle = (id) => setSelected((s) => { const x = new Set(s); if (x.has(id)) x.delete(id); else x.add(id); return x; });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const activeFilters = FILTER_KEYS.filter((k) => !['page', 'sort', 'search'].includes(k) && filters[k]).length;
  const view = viewOf(filters);
  const refreshAll = () => { reload({ quiet: true }); reloadTags({ quiet: true }); };

  const selectAllMatching = () => run('all', async () => {
    const r = await get(`/leads${qs({ ...filters, page: 1, page_size: 500 })}`);
    setSelected(new Set(r.rows.map((x) => x.id)));
  });

  return (
    <>
      <PageHeader
        title="Leads"
        count={data ? n(data.total) : undefined}
        subtitle="Found leads are checked for a Sydney address on their own website (imported or hand-added ones are marked “Added manually”). Open a lead to personalise it before you email it."
        actions={(
          <>
            <Button onClick={() => setModal('import')}><IconUpload size={15} /> Import</Button>
            <a className="btn" href={`/api/leads/export.csv${qs({ ...filters, page: undefined })}`}><IconDownload size={15} /> Export</a>
            <Button onClick={() => setModal('add')}><IconPlus size={15} /> Add</Button>
            <Link to="/find" className="btn-teal"><IconSearch size={15} /> Find more</Link>
          </>
        )}
      />

      <div className="leads-bar">
        <Tabs
          tabs={VIEWS.map((v) => ({ key: v.key, label: v.label }))}
          value={view}
          onChange={(key) => setFilter(VIEWS.find((v) => v.key === key).set)}
        />
      </div>

      <div className="glass mb-5">
        <div className="panel-body !pb-4">
          <div className="relative mb-4">
            <IconSearch size={16} className="pointer-events-none absolute left-3.5 top-1/2 z-[1] -translate-y-1/2 text-cream-500" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search company, email, suburb…" className="!pl-10" aria-label="Search leads" />
          </div>
          <div className="filter-grid !mb-0 !border-0 !pb-0 !shadow-none">
            <FilterSelect label="Sector" value={filters.vertical} onChange={(v) => setFilter({ vertical: v })}>
              <option value="">All sectors</option>
              {options?.verticals.map((v) => <option key={v.key} value={v.key}>{v.label}</option>)}
            </FilterSelect>
            <FilterSelect label="Type" value={filters.lead_type} onChange={(v) => setFilter({ lead_type: v })}>
              <option value="">All types</option>
              {options?.leadTypes.map((v) => <option key={v.key} value={v.key}>{v.label}</option>)}
            </FilterSelect>
            <FilterSelect label="Email" value={filters.email_type} onChange={(v) => setFilter({ email_type: v })}>
              <option value="">Any email</option>
              {EMAIL_TYPES.map((k) => (
                <option key={k} value={k}>{EMAIL_TYPE_LABEL[k]}{data?.email_types ? ` (${n(data.email_types[k])})` : ''}</option>
              ))}
            </FilterSelect>
            <FilterSelect label="People" value={filters.person} onChange={(v) => setFilter({ person: v })}>
              <option value="">Anyone</option>
              {PERSON_FILTERS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </FilterSelect>
            <FilterSelect label="Tier" value={filters.tier} onChange={(v) => setFilter({ tier: v })}>
              <option value="">All tiers</option>
              {Object.entries(TIER_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </FilterSelect>
            <FilterSelect label="Sydney check" value={filters.sydney} onChange={(v) => setFilter({ sydney: v })}>
              <option value="">Any</option>
              <option value="high">Verified</option>
              <option value="medium">Likely</option>
              <option value="manual">Added manually</option>
            </FilterSelect>
            <FilterSelect label="Why now" value={filters.why_now} onChange={(v) => setFilter({ why_now: v })}>
              <option value="">Any</option>
              <option value="true">Any sign</option>
              <option value="changed">Changed in the last 90 days</option>
            </FilterSelect>
            <FilterSelect label="Tag" value={filters.tag} onChange={(v) => setFilter({ tag: v })}>
              <option value="">Any tag</option>
              {tags.map((t) => <option key={t.tag} value={t.tag}>{t.tag} ({t.n})</option>)}
            </FilterSelect>
            <FilterSelect label="Sort" value={filters.sort} onChange={(v) => setFilter({ sort: v })}>
              <option value="">Best first</option>
              <option value="newest">Newest</option>
              <option value="company">A–Z</option>
              <option value="suburb">By suburb</option>
            </FilterSelect>
          </div>
          {(activeFilters > 0 || filters.search) && (
            <div className="hairline mt-4 flex flex-wrap items-center gap-2 pt-3">
              {filters.job && <span className="chip">From search #{filters.job}<button type="button" className="chip-x" aria-label="Remove" onClick={() => setFilter({ job: '' })}>×</button></span>}
              {filters.not_in_campaign && <span className="chip">Not emailed yet<button type="button" className="chip-x" aria-label="Remove" onClick={() => setFilter({ not_in_campaign: '' })}>×</button></span>}
              {filters.tag && <span className="chip">Tag: {filters.tag}<button type="button" className="chip-x" aria-label="Remove" onClick={() => setFilter({ tag: '' })}>×</button></span>}
              <Button variant="ghost" size="sm" className="ml-auto" onClick={() => { setSearch(''); setParams(new URLSearchParams(), { replace: true }); }}>Clear all filters</Button>
            </div>
          )}
        </div>
      </div>

      {selected.size > 0 && (
        <div className="bulk-bar">
          <span className="count">{n(selected.size)} selected</span>
          {data && selected.size < data.total && data.total <= 500 && (
            <button type="button" className="kbtn" onClick={selectAllMatching}>Select all {n(data.total)}</button>
          )}
          <span className="flex-1" />
          <Button size="sm" variant="primary" onClick={() => navigate(`/outreach?leads=${[...selected].join(',')}`)}><IconSend size={13} /> Email selected</Button>
          <Button variant="key" onClick={() => setModal('cadence')} title="Put the selected leads into a sequence of emails, calls and messages"><IconTask size={13} /> Add to cadence</Button>
          <Button variant="key" onClick={() => setModal('tag')}><IconTag size={13} /> Tag</Button>
          <Button variant="key" loading={busy === 'find'} onClick={findPeople} title="Look for the people at each business: their website again, then Hunter when it’s on"><IconUsers size={13} /> Find people</Button>
          <ConfirmButton
            variant="key"
            size="sm"
            confirmText={`Delete ${selected.size}?`}
            onConfirm={() => run('delete', async () => { await post('/leads/bulk-delete', { ids: [...selected] }, SLOW); setSelected(new Set()); await reload({ quiet: true }); }, { success: 'Deleted.' })}
          >
            Delete
          </ConfirmButton>
          <Button variant="key" onClick={() => setSelected(new Set())}>Clear</Button>
        </div>
      )}

      <ErrorNote error={error} onRetry={reload} />
      {findingNow > 0 && (
        <Callout tone="info" title={`Finding people at ${n(findingNow)} lead${findingNow === 1 ? '' : 's'}`} className="mb-4">
          One lead at a time, while no search is running. Open a lead to see who was found.
        </Callout>
      )}
      <div className="well">
        {!data && loading ? <div className="px-5"><Loading /></div> : rows.length === 0 ? (
          <Empty
            icon={<IconUsers size={22} />}
            title={activeFilters || filters.search ? 'No leads match' : 'No leads yet'}
            action={!activeFilters && !filters.search && <Link to="/find" className="btn-teal">Find Sydney leads</Link>}
          >
            {activeFilters || filters.search ? 'Try clearing a filter.' : 'Run a search and verified Sydney brands will appear here.'}
          </Empty>
        ) : (
          <div className="table-scroll">
            <table className={cx('min-w-[980px]', loading && 'opacity-60')}>
              <thead>
                <tr>
                  <th className="w-10"><Checkbox checked={allOnPage} indeterminate={!allOnPage && rows.some((r) => selected.has(r.id))} onChange={toggleAll} title="Select this page" /></th>
                  <th>Company</th>
                  <th>Contact</th>
                  <th>Sector</th>
                  <th>Suburb</th>
                  <th className="!text-right">Score</th>
                  <th>Status</th>
                  <th className="w-12" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {rows.map((l) => (
                  <tr key={l.id} className={cx('clickable', selected.has(l.id) && 'selected')} onClick={() => setOpenLead({ id: l.id })}>
                    <td onClick={(e) => e.stopPropagation()}><Checkbox checked={selected.has(l.id)} onChange={() => toggle(l.id)} aria-label={`Select ${l.company}`} /></td>
                    <td className="max-w-[260px]">
                      <div className="td-main truncate">{l.company}</div>
                      <div className="td-sub truncate">{l.domain || hostname(l.website_url)}</div>
                      {l.tags?.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {l.tags.slice(0, 3).map((t) => <span key={t} className="tag tag-teal !normal-case !tracking-normal">{t}</span>)}
                          {l.tags.length > 3 && <span className="tag tag-gray">+{l.tags.length - 3}</span>}
                        </div>
                      )}
                    </td>
                    <td className="max-w-[260px]">
                      {l.email ? (
                        <>
                          <div className="truncate text-cream-100">{l.email}</div>
                          <div className="td-sub truncate" title={l.contact_name || undefined}>{ROLE_LABEL[l.email_role] || ROLE_LABEL.other}{l.contact_name || l.first_name ? ` · ${l.contact_name || l.first_name}` : ''}</div>
                        </>
                      ) : <span className="td-sub">{l.contact_form_url ? 'Contact form only' : 'No email'}</span>}
                      {['queued', 'working'].includes(l.finding)
                        ? <div className="td-sub">Finding people…</div>
                        : l.people_count > 0 && <div className="td-sub">{plural(l.people_count, 'person', 'people')} named</div>}
                    </td>
                    <td>
                      <div className="text-cream-100">{labelFor(options, 'verticals', l.vertical)}</div>
                      <div className="td-sub">{labelFor(options, 'leadTypes', l.lead_type)}</div>
                      {l.why_now?.length > 0 && <Badge tone="signal" className="mt-1.5" title={l.why_now.map((s) => s.label).join('\n')}>Why now · {l.why_now.length}</Badge>}
                    </td>
                    <td>
                      <div className="text-cream-100">{l.suburb || 'Sydney'}</div>
                      <div className="mt-1"><SydneyBadge confidence={l.sydney_confidence} /></div>
                    </td>
                    <td className="text-right">
                      <div className="stat-n !text-[22px]">{l.quality_score ?? '—'}</div>
                      {l.quality_score != null && <Progress value={l.quality_score} max={100} className="ml-auto mt-1.5 !w-14" />}
                      {l.tier && <div className="td-sub">{TIER_LABEL[l.tier] || l.tier}</div>}
                    </td>
                    <td>
                      <div className="flex flex-col items-start gap-1">
                        <StatusBadge status={l.status} />
                        {l.no_solicit && <Badge tone="warn">No-solicit</Badge>}
                      </div>
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      {l.email && !l.no_solicit && !['unsubscribed', 'bounced'].includes(l.status) && (
                        <button type="button" className="kbtn" title={`Email ${l.company}`} onClick={() => setOpenLead({ id: l.id, startWith: 'email' })}>
                          <IconMail size={13} />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {data && data.total > 0 && (
        <div className="pagination">
          <Button size="sm" disabled={page <= 1} onClick={() => setFilter({ page: String(page - 1) })}>Previous</Button>
          <span className="num">Page {page} of {pages} · {n(data.total)} leads</span>
          <Button size="sm" disabled={page >= pages} onClick={() => setFilter({ page: String(page + 1) })}>Next</Button>
        </div>
      )}

      {openLead && <LeadDrawer leadId={openLead.id} startWith={openLead.startWith} onClose={() => setOpenLead(null)} onChanged={refreshAll} />}
      <AddToCadenceModal open={modal === 'cadence'} onClose={() => setModal(null)} leadIds={[...selected]} onDone={() => { setSelected(new Set()); refreshAll(); }} />
      <TagModal open={modal === 'tag'} onClose={() => setModal(null)} leadIds={[...selected]} tags={tags} onDone={refreshAll} />
      <ImportModal open={modal === 'import'} onClose={() => setModal(null)} onDone={() => reload({ quiet: true })} />
      <AddLeadModal open={modal === 'add'} onClose={() => setModal(null)} onDone={() => reload({ quiet: true })} />
    </>
  );
}
