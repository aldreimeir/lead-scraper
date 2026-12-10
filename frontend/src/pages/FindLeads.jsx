import { useCallback, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { del, patch, post } from '../api.js';
import { useApi, useLocalStorage, usePoll } from '../hooks.js';
import { useOptions, labelFor } from '../options.js';
import { PageHeader } from '../components/Layout.jsx';
import {
  Badge, Button, Callout, Card, Chip, ConfirmButton, Empty, ErrorNote, Field, Loading, Progress, Select, StatusBadge, Textarea, Toggle, Input, cx, useAction,
} from '../components/ui.jsx';
import { IconRefresh, IconChevron } from '../components/Icons.jsx';
import { fmtDate, n, timeAgo } from '../format.js';

const QUALITY = [
  { value: 0, label: 'Any quality' },
  { value: 40, label: 'Good and up (recommended)' },
  { value: 60, label: 'Strong only' },
  { value: 75, label: 'Best only' },
];

const DEFAULT_FORM = {
  verticals: ['fashion', 'beauty', 'fragrance', 'luxury'],
  lead_types: [],
  areas: ['all'],
  target_count: 50,
  min_score: 40,
  require_email: true,
  strict_hq: false,
  keywords: '',
  seed_urls: '',
  sources: [],
  schedule: '',
};

function toggleIn(list, key) {
  return list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
}

function SearchForm({ options, onStarted }) {
  const [form, setForm] = useLocalStorage('hs.find.form', DEFAULT_FORM);
  const [advanced, setAdvanced] = useState(false);
  const [busy, run] = useAction();
  const set = (patchObj) => setForm((f) => ({ ...f, ...patchObj }));
  const sources = options.sources;
  const missingKeys = sources.filter((s) => s.needsKey && !s.available);
  const civicOnly = form.verticals.length === 1 && form.verticals[0] === 'gov_civic';

  const submit = () => run('start', async () => {
    const body = {
      ...form,
      areas: form.areas.includes('all') ? [] : form.areas,
      seed_urls: form.seed_urls,
      schedule: form.schedule || null,
    };
    const r = await post('/scrape-jobs', body);
    onStarted(r.job);
  }, { success: 'Search started. Leads appear as they’re verified.' });

  return (
    <Card eyebrow="New search" title="What are you looking for?" subtitle="Every result is checked on its own website: Sydney base, sector fit, quality signals and a real contact email.">
      <div className="space-y-7">
        <div>
          <div className="label">Sectors</div>
          <div className="grid gap-2 sm:grid-cols-2">
            {options.verticals.map((v) => {
              const on = form.verticals.includes(v.key);
              return (
                <button
                  key={v.key}
                  type="button"
                  onClick={() => set({ verticals: toggleIn(form.verticals, v.key) })}
                  className={cx('rounded-lg border px-4 py-3 text-left transition', on ? 'border-ink bg-ink text-white' : 'border-line-strong bg-white hover:border-ink-faint')}
                >
                  <div className="text-[14px] font-medium">{v.label}</div>
                  <div className={cx('mt-0.5 text-xs leading-relaxed', on ? 'text-white/70' : 'text-ink-muted')}>{v.hint}</div>
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <div className="label">Type of lead <span className="font-normal text-ink-muted">· leave empty for all</span></div>
          <div className="flex flex-wrap gap-2">
            {options.leadTypes.map((t) => (
              <Chip key={t.key} active={form.lead_types.includes(t.key)} title={t.hint} onClick={() => set({ lead_types: toggleIn(form.lead_types, t.key) })}>{t.label}</Chip>
            ))}
          </div>
        </div>

        <div>
          <div className="label">Where in Sydney</div>
          <div className="flex flex-wrap gap-2">
            {options.areas.map((a) => (
              <Chip
                key={a.key}
                active={form.areas.includes(a.key)}
                onClick={() => {
                  if (a.key === 'all') return set({ areas: ['all'] });
                  const next = toggleIn(form.areas.filter((x) => x !== 'all'), a.key);
                  return set({ areas: next.length ? next : ['all'] });
                }}
              >
                {a.label}
              </Chip>
            ))}
          </div>
          <p className="hint">Only businesses you can meet in Sydney are kept. Brands from elsewhere with no Sydney presence are filtered out.</p>
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="How many leads" hint="The search stops when it reaches this many verified leads.">
            <div className="flex items-center gap-3">
              <input type="range" min="10" max="300" step="10" value={form.target_count} onChange={(e) => set({ target_count: Number(e.target.value) })} className="flex-1 accent-[#151413]" />
              <Input type="number" min="1" max="500" value={form.target_count} onChange={(e) => set({ target_count: Number(e.target.value) || 1 })} className="w-20 text-center" />
            </div>
          </Field>
          <Field label="Quality bar" hint="Score combines price point, press, brand signals and how direct the email is.">
            <Select value={form.min_score} onChange={(e) => set({ min_score: Number(e.target.value) })}>
              {QUALITY.map((q) => <option key={q.value} value={q.value}>{q.label}</option>)}
            </Select>
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Toggle checked={form.require_email} onChange={(v) => set({ require_email: v })} label="Only leads with an email" hint="Off: also keeps brands with just a contact form." />
          <Toggle checked={form.strict_hq} onChange={(v) => set({ strict_hq: v })} label="Sydney head office only" hint="Off: brands with a Sydney flagship or studio count too." />
        </div>

        <div>
          <button type="button" onClick={() => setAdvanced(!advanced)} className="flex items-center gap-1.5 text-[13px] font-medium text-ink-soft hover:text-ink">
            <IconChevron size={15} className={cx('transition', advanced && 'rotate-90')} /> More options
          </button>
          {advanced && (
            <div className="mt-4 space-y-5 rounded-lg border border-line bg-paper/50 p-4">
              <Field label="Keywords" hint="Optional. Narrows web and map searches, e.g. “bridal”, “sustainable”, “menswear”, “skincare clinic”.">
                <Input value={form.keywords} onChange={(e) => set({ keywords: e.target.value })} placeholder="e.g. resort wear, bridal" />
              </Field>
              <Field label="Websites you already know" hint="One per line. They go through exactly the same checks.">
                <Textarea rows={3} value={form.seed_urls} onChange={(e) => set({ seed_urls: e.target.value })} placeholder={'https://example.com.au\nexamplelabel.com'} />
              </Field>
              <div>
                <div className="label">Sources</div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {sources.map((s) => {
                    const on = form.sources.length ? form.sources.includes(s.key) : s.defaultOn;
                    return (
                      <Toggle
                        key={s.key}
                        checked={s.available && on}
                        disabled={!s.available}
                        onChange={() => {
                          const current = form.sources.length ? form.sources : sources.filter((x) => x.defaultOn && x.available).map((x) => x.key);
                          set({ sources: toggleIn(current, s.key) });
                        }}
                        label={s.label}
                        hint={s.available ? null : `Needs ${s.needsKey}`}
                      />
                    );
                  })}
                </div>
                {form.sources.length > 0 && <button type="button" className="mt-2 text-xs text-gold-dark hover:underline" onClick={() => set({ sources: [] })}>Reset to recommended sources</button>}
              </div>
              <Field label="Repeat" hint="Re-runs the same search automatically and only adds leads you don’t have yet.">
                <Select value={form.schedule || ''} onChange={(e) => set({ schedule: e.target.value })} className="sm:w-60">
                  <option value="">Just once</option>
                  <option value="daily">Every day</option>
                  <option value="weekly">Every week</option>
                </Select>
              </Field>
            </div>
          )}
        </div>

        {missingKeys.length > 0 && (
          <Callout tone="gold" title="Get more (and better) leads with a search key">
            Free sources (OpenStreetMap, Sydney editorial, the curated list) work out of the box. Adding {missingKeys.map((s) => s.needsKey).join(' or ')} unlocks Google Maps and web search
            coverage. See <Link to="/settings/sources">Settings → Data sources</Link>.
          </Callout>
        )}
        {civicOnly && form.require_email && (
          <p className="text-xs text-ink-muted">Tip: councils and agencies often route enquiries through forms. Turn off “Only leads with an email” to keep those too.</p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
          <button type="button" className="text-[13px] text-ink-muted hover:text-ink" onClick={() => setForm(DEFAULT_FORM)}>Reset</button>
          <Button variant="primary" className="px-6" loading={busy === 'start'} disabled={!form.verticals.length} onClick={submit}>
            Start search
          </Button>
        </div>
      </div>
    </Card>
  );
}

function JobDetail({ jobId, running }) {
  const { data, reload } = useApi(`/scrape-jobs/${jobId}`);
  usePoll(() => reload({ quiet: true }), 2500, running);
  if (!data) return <div className="px-5 pb-4"><Loading /></div>;
  const log = [...(data.job.log || [])].reverse();
  const sourceStats = Object.entries(data.job.source_stats || {});
  return (
    <div className="grid gap-5 border-t border-line bg-paper/40 px-5 py-4 lg:grid-cols-2">
      <div>
        <div className="eyebrow mb-2">Activity</div>
        <div className="max-h-72 overflow-y-auto rounded-md border border-line bg-white p-3 font-mono text-[11.5px] leading-relaxed scrollbar-thin">
          {log.length ? log.slice(0, 250).map((l, i) => (
            <div key={i} className={cx(l.level === 'error' ? 'text-bad' : l.level === 'skip' ? 'text-ink-faint' : l.level === 'ok' ? 'text-good' : l.level === 'warn' ? 'text-warn' : 'text-ink-soft')}>
              <span className="text-ink-faint">{new Date(l.t).toLocaleTimeString('en-AU', { hour12: false, timeZone: 'Australia/Sydney' })} </span>{l.msg}
            </div>
          )) : <span className="text-ink-faint">Starting…</span>}
        </div>
        {sourceStats.length > 0 && (
          <div className="mt-4">
            <div className="eyebrow mb-2">Sources</div>
            <table className="w-full text-[12.5px]">
              <thead><tr className="text-left text-ink-muted"><th className="py-1 font-medium">Source</th><th className="font-medium">Found</th><th className="font-medium">New</th><th className="font-medium">Leads</th></tr></thead>
              <tbody>
                {sourceStats.map(([k, s]) => (
                  <tr key={k} className="border-t border-line"><td className="py-1.5">{k.replace(/_/g, ' ')}</td><td>{n(s.found)}</td><td>{n(s.new)}</td><td>{n(s.qualified)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div>
        <div className="eyebrow mb-2">Leads found ({data.leads.length})</div>
        {data.leads.length ? (
          <ul className="max-h-[420px] divide-y divide-line overflow-y-auto rounded-md border border-line bg-white scrollbar-thin">
            {data.leads.map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="min-w-0">
                  <div className="truncate text-[13.5px] font-medium">{l.company}</div>
                  <div className="truncate text-xs text-ink-muted">{l.email || 'Contact form only'} · {l.suburb || 'Sydney'}</div>
                </div>
                <span className="shrink-0 font-serif text-lg">{l.quality_score}</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-ink-muted">{running ? 'Verified leads will appear here.' : 'No leads from this search.'}</p>}
        <Link to={`/leads?job=${jobId}`} className="mt-3 inline-block text-[13px]">Open these leads →</Link>
      </div>
    </div>
  );
}

function JobRow({ job, options, onChanged, expanded, onToggle }) {
  const [busy, run] = useAction();
  const running = job.status === 'running' || job.status === 'queued';
  const rejects = Object.entries(job.reject_stats || {}).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const area = job.areas?.length ? job.areas.map((a) => labelFor(options, 'areas', a)).join(', ') : 'All of Greater Sydney';
  return (
    <li className="card overflow-hidden">
      <div className="px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <button type="button" onClick={onToggle} className="min-w-0 flex-1 text-left">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[15px] font-medium">{job.verticals.map((v) => labelFor(options, 'verticals', v)).join(' · ')}</span>
              <StatusBadge status={job.status} />
              {job.schedule && <Badge tone="gold">Repeats {job.schedule}</Badge>}
              {job.parent_id && <Badge>Scheduled run</Badge>}
            </div>
            <div className="mt-1 text-xs text-ink-muted">
              {area}{job.lead_types?.length ? ` · ${job.lead_types.map((t) => labelFor(options, 'leadTypes', t)).join(', ')}` : ''}{job.keywords ? ` · “${job.keywords}”` : ''} · {timeAgo(job.created_at)}
            </div>
          </button>
          <div className="flex flex-wrap items-center gap-2">
            {running ? (
              <Button size="sm" loading={busy === 'cancel'} onClick={() => run('cancel', async () => { await post(`/scrape-jobs/${job.id}/cancel`); await onChanged(); })}>Stop</Button>
            ) : (
              <>
                <Link to={`/leads?job=${job.id}`} className="btn btn-secondary btn-sm no-underline hover:no-underline">View leads</Link>
                <Button size="sm" variant="ghost" loading={busy === 'rerun'} onClick={() => run('rerun', async () => { await post(`/scrape-jobs/${job.id}/rerun`); await onChanged(); }, { success: 'Search started again.' })}>
                  <IconRefresh size={15} /> Run again
                </Button>
              </>
            )}
          </div>
        </div>

        <div className="mt-4 flex items-center gap-4">
          <Progress value={job.qualified} max={job.target_count} tone={running ? 'gold' : job.status === 'failed' ? 'bad' : 'ink'} className="flex-1" />
          <span className="shrink-0 text-[13px]"><span className="font-serif text-lg">{job.qualified}</span><span className="text-ink-muted"> / {job.target_count} leads</span></span>
        </div>
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-ink-muted">
          <span>{n(job.discovered)} found</span>
          <span>{n(job.crawled)} websites checked</span>
          <span>{n(job.emails_found)} with email</span>
          <span>{n(job.duplicates)} already known</span>
          {job.finished_at && job.started_at && <span>took {Math.max(1, Math.round((new Date(job.finished_at) - new Date(job.started_at)) / 1000))} s</span>}
        </div>
        {job.stage && <p className={cx('mt-2 text-[13px]', running ? 'text-ink' : 'text-ink-muted')}>{running && <span className="animate-soft-pulse">● </span>}{job.stage}</p>}
        {job.error && <p className="mt-2 text-[13px] text-bad">{job.error}</p>}
        {rejects.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {rejects.map(([k, v]) => <Badge key={k} title="Filtered out">{options.rejectLabels[k] || k}: {v}</Badge>)}
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-4 text-[13px]">
          <button type="button" onClick={onToggle} className="font-medium text-ink-soft hover:text-ink">{expanded ? 'Hide details' : 'Details & activity'}</button>
          {!running && !job.parent_id && (
            <label className="flex items-center gap-2 text-ink-muted">
              Repeat
              <select
                className="rounded border border-line-strong bg-white px-2 py-1 text-[12.5px]"
                value={job.schedule || ''}
                onChange={(e) => run('schedule', async () => { await patch(`/scrape-jobs/${job.id}/schedule`, { schedule: e.target.value || null }); await onChanged(); }, { success: e.target.value ? `Repeats ${e.target.value}.` : 'Schedule removed.' })}
              >
                <option value="">never</option>
                <option value="daily">daily</option>
                <option value="weekly">weekly</option>
              </select>
              {job.schedule && job.next_run_at && <span className="text-xs">next {fmtDate(job.next_run_at)}</span>}
            </label>
          )}
          {!running && (
            <ConfirmButton size="sm" variant="ghost" confirmText="Delete search?" onConfirm={() => run('delete', async () => { await del(`/scrape-jobs/${job.id}`); await onChanged(); })}>
              Delete
            </ConfirmButton>
          )}
        </div>
      </div>
      {expanded && <JobDetail jobId={job.id} running={running} />}
    </li>
  );
}

export default function FindLeads() {
  const options = useOptions();
  const { refreshNav } = useOutletContext() || {};
  const { data, error, reload, setData } = useApi('/scrape-jobs');
  const [expanded, setExpanded] = useState(null);
  const jobs = data?.jobs || [];
  const active = jobs.some((j) => j.status === 'running' || j.status === 'queued');
  const refresh = useCallback(async () => { await reload({ quiet: true }); refreshNav?.(); }, [reload, refreshNav]);
  usePoll(() => reload({ quiet: true }), 2500, active);

  if (!options) return <Loading />;
  return (
    <>
      <PageHeader
        eyebrow="Sydney only"
        title="Find leads"
        subtitle="High-end fashion, beauty, fragrance and luxury brands, concept stores, consumer tech, outdoor labels and civic institutions you can meet in person in Sydney."
      />
      <div className="grid gap-6 xl:grid-cols-5">
        <div className="xl:col-span-3">
          <SearchForm
            options={options}
            onStarted={(job) => {
              setData((d) => ({ jobs: [job, ...(d?.jobs || [])] }));
              setExpanded(job.id);
              refresh();
              window.scrollTo({ top: document.getElementById('searches')?.offsetTop - 20 || 0, behavior: 'smooth' });
            }}
          />
        </div>
        <div className="space-y-6 xl:col-span-2">
          <Card eyebrow="How it works" title="Verified, not just scraped">
            <ol className="space-y-3 text-[13.5px] leading-relaxed text-ink-soft">
              <li><span className="font-medium text-ink">1. Discover.</span> Google Maps and web search (with a key), OpenStreetMap, Sydney editorial like Broadsheet, and a curated list of Sydney labels and institutions.</li>
              <li><span className="font-medium text-ink">2. Visit each website.</span> Contact, about, press and stockist pages are read in parallel, so a site takes about two seconds.</li>
              <li><span className="font-medium text-ink">3. Verify Sydney.</span> Addresses, “designed in Sydney” statements, store locators and 02 numbers. Interstate and overseas brands without a Sydney base are dropped.</li>
              <li><span className="font-medium text-ink">4. Pick the best inbox.</span> Marketing, PR and named people first, then hello@ and info@. No-reply, privacy and support inboxes are skipped, and so are sites that ask not to be emailed.</li>
              <li><span className="font-medium text-ink">5. Score.</span> Price point, luxury signals, press and stockists, social presence and email quality.</li>
            </ol>
          </Card>
        </div>
      </div>

      <div id="searches" className="mt-10">
        <h2 className="mb-4 text-2xl">Searches</h2>
        <ErrorNote error={error} onRetry={reload} />
        {!data && !error && <Loading />}
        {data && !jobs.length && (
          <div className="card"><Empty title="No searches yet">Start one above. You can leave this page; searches keep running in the background.</Empty></div>
        )}
        <ul className="space-y-4">
          {jobs.map((j) => (
            <JobRow key={j.id} job={j} options={options} onChanged={refresh} expanded={expanded === j.id} onToggle={() => setExpanded(expanded === j.id ? null : j.id)} />
          ))}
        </ul>
      </div>
    </>
  );
}
