import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, get, post, qs } from '../api.js';
import { useApi, useDebounced } from '../hooks.js';
import { useOptions, labelFor } from '../options.js';
import { PageHeader } from '../components/Layout.jsx';
import LeadDrawer, { SydneyBadge } from '../components/LeadDrawer.jsx';
import {
  Badge, Button, Checkbox, ConfirmButton, Empty, ErrorNote, Field, Input, Loading, Modal, Select, StatusBadge, useAction, useToast, cx,
} from '../components/ui.jsx';
import { IconDownload, IconPlus, IconSearch, IconUpload } from '../components/Icons.jsx';
import { hostname, n, ROLE_LABEL, TIER_LABEL } from '../format.js';

const FILTER_KEYS = ['search', 'vertical', 'lead_type', 'tier', 'status', 'sydney', 'has_email', 'job', 'not_in_campaign', 'sort', 'page'];

function AddToCampaignModal({ open, onClose, leadIds, onDone }) {
  const { data } = useApi(open ? '/campaigns' : null);
  const [campaignId, setCampaignId] = useState('');
  const [busy, run] = useAction();
  const toast = useToast();
  const campaigns = (data?.campaigns || []).filter((c) => c.status !== 'completed');
  useEffect(() => { if (campaigns.length && !campaignId) setCampaignId(String(campaigns[0].id)); }, [campaigns, campaignId]);
  const add = () => run('add', async () => {
    const r = await post(`/campaigns/${campaignId}/leads`, { lead_ids: leadIds });
    const skipped = Object.entries(r.skipped || {}).map(([why, count]) => `${count} ${why}`).join(', ');
    toast(`Added ${r.added} lead${r.added === 1 ? '' : 's'}.${skipped ? ` Skipped: ${skipped}.` : ''}`);
    onDone();
    onClose();
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add to campaign"
      subtitle={`${n(leadIds.length)} selected. Leads without an email, unsubscribed or already in another running campaign are skipped automatically.`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!campaignId} loading={busy === 'add'} onClick={add}>Add leads</Button></>}
    >
      {!data ? <Loading /> : campaigns.length ? (
        <Field label="Campaign">
          <Select value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
            {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.status})</option>)}
          </Select>
        </Field>
      ) : (
        <p className="text-sm text-ink-muted">You don’t have a campaign yet. <Link to="/campaigns">Create one first</Link>.</p>
      )}
    </Modal>
  );
}

function ImportModal({ open, onClose, onDone }) {
  const [file, setFile] = useState(null);
  const [busy, run] = useAction();
  const toast = useToast();
  const upload = () => run('import', async () => {
    const form = new FormData();
    form.append('file', file);
    const r = await api('/leads/import', { method: 'POST', form });
    const skipped = Object.entries(r.skipped || {}).map(([why, count]) => `${count} ${why}`).join(', ');
    toast(`Imported ${r.added} of ${r.total} rows.${skipped ? ` Skipped: ${skipped}.` : ''}`);
    onDone();
    onClose();
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Import leads from CSV"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!file} loading={busy === 'import'} onClick={upload}>Import</Button></>}
    >
      <p className="mb-4 text-sm leading-relaxed text-ink-soft">
        Columns are matched by name: <span className="kbd">company</span> <span className="kbd">email</span> <span className="kbd">website</span> <span className="kbd">first_name</span>{' '}
        <span className="kbd">suburb</span> <span className="kbd">vertical</span> <span className="kbd">instagram</span> <span className="kbd">notes</span>. Duplicates (same website) are skipped.
      </p>
      <input type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] || null)} className="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-line-strong file:bg-white file:px-3 file:py-2 file:text-sm" />
      <p className="hint mt-3">Only import contacts you’re allowed to email: under the Spam Act, the address must be published for business enquiries or you must have consent.</p>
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

export default function Leads() {
  const options = useOptions();
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) || ''])), [params]);
  const [search, setSearch] = useState(filters.search);
  const debounced = useDebounced(search, 300);
  const [selected, setSelected] = useState(new Set());
  const [openLead, setOpenLead] = useState(null);
  const [modal, setModal] = useState(null);
  const [busy, run] = useAction();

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

  const rows = data?.rows || [];
  const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggleAll = () => setSelected(allOnPage ? new Set() : new Set(rows.map((r) => r.id)));
  const toggle = (id) => setSelected((s) => { const x = new Set(s); if (x.has(id)) x.delete(id); else x.add(id); return x; });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const activeFilters = FILTER_KEYS.filter((k) => !['page', 'sort', 'search'].includes(k) && filters[k]).length;

  const selectAllMatching = () => run('all', async () => {
    const r = await get(`/leads${qs({ ...filters, page: 1, page_size: 500 })}`);
    setSelected(new Set(r.rows.map((x) => x.id)));
  });

  return (
    <>
      <PageHeader
        title="Leads"
        subtitle="Found leads are checked for a Sydney address on their own website (imported or hand-added ones are marked “Added manually”). Open a lead to personalise it before it goes into a campaign."
        actions={(
          <>
            <Button onClick={() => setModal('import')}><IconUpload size={16} /> Import</Button>
            <a className="btn btn-secondary no-underline hover:no-underline" href={`/api/leads/export.csv${qs({ ...filters, page: undefined })}`}><IconDownload size={16} /> Export</a>
            <Button onClick={() => setModal('add')}><IconPlus size={16} /> Add</Button>
            <Link to="/find" className="btn btn-primary no-underline hover:no-underline">Find more</Link>
          </>
        )}
      />

      <div className="card mb-4 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <IconSearch size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search company, email, suburb…" className="pl-9" />
          </div>
          <Select value={filters.vertical} onChange={(e) => setFilter({ vertical: e.target.value })} className="w-auto">
            <option value="">All sectors</option>
            {options?.verticals.map((v) => <option key={v.key} value={v.key}>{v.label}</option>)}
          </Select>
          <Select value={filters.lead_type} onChange={(e) => setFilter({ lead_type: e.target.value })} className="w-auto">
            <option value="">All types</option>
            {options?.leadTypes.map((v) => <option key={v.key} value={v.key}>{v.label}</option>)}
          </Select>
          <Select value={filters.tier} onChange={(e) => setFilter({ tier: e.target.value })} className="w-auto">
            <option value="">All tiers</option>
            {Object.entries(TIER_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
          <Select value={filters.status} onChange={(e) => setFilter({ status: e.target.value })} className="w-auto">
            <option value="">Any status</option>
            {['new', 'contacted', 'replied', 'bounced', 'unsubscribed'].map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
          </Select>
          <Select value={filters.has_email} onChange={(e) => setFilter({ has_email: e.target.value })} className="w-auto">
            <option value="">Email or form</option>
            <option value="true">Has email</option>
            <option value="false">Form only</option>
          </Select>
          <Select value={filters.sort} onChange={(e) => setFilter({ sort: e.target.value })} className="w-auto">
            <option value="">Best first</option>
            <option value="newest">Newest</option>
            <option value="company">A–Z</option>
            <option value="suburb">By suburb</option>
          </Select>
          {(activeFilters > 0 || filters.search) && (
            <Button variant="ghost" size="sm" onClick={() => { setSearch(''); setParams(new URLSearchParams(), { replace: true }); }}>Clear</Button>
          )}
        </div>
        {(filters.job || filters.not_in_campaign) && (
          <div className="mt-2 flex flex-wrap gap-2 text-xs">
            {filters.job && <Badge tone="info">From search #{filters.job} <button type="button" className="ml-1" onClick={() => setFilter({ job: '' })}>×</button></Badge>}
            {filters.not_in_campaign && <Badge tone="info">Not in any campaign <button type="button" className="ml-1" onClick={() => setFilter({ not_in_campaign: '' })}>×</button></Badge>}
          </div>
        )}
      </div>

      {selected.size > 0 && (
        <div className="sticky top-14 z-20 mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-ink bg-ink px-4 py-2.5 text-sm text-white shadow-pop lg:top-4">
          <span className="font-medium">{n(selected.size)} selected</span>
          {data && selected.size < data.total && data.total <= 500 && (
            <button type="button" className="text-white/70 underline-offset-2 hover:underline" onClick={selectAllMatching}>Select all {n(data.total)}</button>
          )}
          <span className="flex-1" />
          <Button size="sm" variant="gold" onClick={() => setModal('campaign')}>Add to campaign</Button>
          <ConfirmButton
            size="sm"
            variant="secondary"
            confirmText={`Delete ${selected.size}?`}
            onConfirm={() => run('delete', async () => { await post('/leads/bulk-delete', { ids: [...selected] }); setSelected(new Set()); await reload({ quiet: true }); }, { success: 'Deleted.' })}
          >
            Delete
          </ConfirmButton>
          <button type="button" className="text-white/70 hover:text-white" onClick={() => setSelected(new Set())}>Clear</button>
        </div>
      )}

      <ErrorNote error={error} onRetry={reload} />
      <div className="card overflow-hidden">
        {!data && loading ? <Loading /> : rows.length === 0 ? (
          <Empty title={activeFilters || filters.search ? 'No leads match' : 'No leads yet'} action={!activeFilters && !filters.search && <Link to="/find" className="btn btn-primary no-underline hover:no-underline">Find Sydney leads</Link>}>
            {activeFilters || filters.search ? 'Try clearing a filter.' : 'Run a search and verified Sydney brands will appear here.'}
          </Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className={cx('w-full min-w-[920px] text-[13.5px]', loading && 'opacity-60')}>
              <thead className="table-head">
                <tr>
                  <th className="w-10 px-4 py-2.5"><Checkbox checked={allOnPage} indeterminate={!allOnPage && rows.some((r) => selected.has(r.id))} onChange={toggleAll} /></th>
                  <th className="px-2 py-2.5">Company</th>
                  <th className="px-2 py-2.5">Contact</th>
                  <th className="px-2 py-2.5">Sector</th>
                  <th className="px-2 py-2.5">Suburb</th>
                  <th className="px-2 py-2.5 text-right">Score</th>
                  <th className="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((l) => (
                  <tr key={l.id} className={cx('cursor-pointer transition hover:bg-paper/70', selected.has(l.id) && 'bg-gold-soft/40')} onClick={() => setOpenLead(l.id)}>
                    <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}><Checkbox checked={selected.has(l.id)} onChange={() => toggle(l.id)} /></td>
                    <td className="max-w-[240px] px-2 py-3">
                      <div className="truncate font-medium">{l.company}</div>
                      <div className="truncate text-xs text-ink-muted">{l.domain || hostname(l.website_url)}</div>
                    </td>
                    <td className="max-w-[260px] px-2 py-3">
                      {l.email ? (
                        <>
                          <div className="truncate">{l.email}</div>
                          <div className="text-xs text-ink-muted">{ROLE_LABEL[l.email_role] || 'Email'}{l.first_name ? ` · ${l.first_name}` : ''}</div>
                        </>
                      ) : <span className="text-xs text-ink-muted">{l.contact_form_url ? 'Contact form only' : 'No email'}</span>}
                    </td>
                    <td className="px-2 py-3">
                      <div>{labelFor(options, 'verticals', l.vertical)}</div>
                      <div className="text-xs text-ink-muted">{labelFor(options, 'leadTypes', l.lead_type)}</div>
                    </td>
                    <td className="px-2 py-3">
                      <div>{l.suburb || 'Sydney'}</div>
                      <div className="mt-0.5"><SydneyBadge confidence={l.sydney_confidence} /></div>
                    </td>
                    <td className="px-2 py-3 text-right">
                      <div className="font-serif text-lg leading-none">{l.quality_score ?? '—'}</div>
                      {l.tier && <div className="mt-1 text-[11px] text-gold-dark">{TIER_LABEL[l.tier] || l.tier}</div>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-col items-start gap-1">
                        <StatusBadge status={l.status} />
                        {l.no_solicit && <Badge tone="warn">No-solicit</Badge>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-[13px] text-ink-muted">
            <span>{n(data.total)} leads</span>
            <div className="flex items-center gap-2">
              <Button size="sm" disabled={page <= 1} onClick={() => setFilter({ page: String(page - 1) })}>Previous</Button>
              <span>Page {page} of {pages}</span>
              <Button size="sm" disabled={page >= pages} onClick={() => setFilter({ page: String(page + 1) })}>Next</Button>
            </div>
          </div>
        )}
      </div>

      {openLead && <LeadDrawer leadId={openLead} onClose={() => setOpenLead(null)} onChanged={() => reload({ quiet: true })} />}
      <AddToCampaignModal open={modal === 'campaign'} onClose={() => setModal(null)} leadIds={[...selected]} onDone={() => { setSelected(new Set()); reload({ quiet: true }); }} />
      <ImportModal open={modal === 'import'} onClose={() => setModal(null)} onDone={() => reload({ quiet: true })} />
      <AddLeadModal open={modal === 'add'} onClose={() => setModal(null)} onDone={() => reload({ quiet: true })} />
    </>
  );
}
