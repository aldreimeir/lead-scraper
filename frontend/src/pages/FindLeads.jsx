import { useCallback, useEffect, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { del, patch, post } from '../api.js';
import { useApi, useLocalStorage, usePoll } from '../hooks.js';
import { useOptions, labelFor } from '../options.js';
import { PageHeader } from '../components/Layout.jsx';
import JobConsole, { elapsedSeconds, fmtElapsed, jobProgress, leadsAfter } from '../components/JobConsole.jsx';
import NightlySearch from './find/NightlySearch.jsx';
import {
  Badge, Button, Callout, Card, Chip, ConfirmButton, Empty, ErrorNote, Field, Input, Loading, MiniStat, Progress, Range, Segmented, Select,
  Status, Textarea, Toggle, cx, useAction, useScrollRegion,
} from '../components/ui.jsx';
import { IconChevron, IconRefresh, IconSearch, IconStop, IconUsers } from '../components/Icons.jsx';
import { ROLE_LABEL, fmtClock, fmtDate, n, timeAgo } from '../format.js';

const QUALITY = [
  ['0', 'Any'],
  ['40', 'Good +'],
  ['60', 'Strong'],
  ['75', 'Best'],
];
const QUALITY_HINT = {
  0: 'Keeps everything that passes the Sydney and sector checks.',
  40: 'Recommended. Drops thin sites and weak contact details.',
  60: 'Only brands with clear quality signals and a good inbox.',
  75: 'Only the strongest matches: price point, press and a direct email.',
};

const DEFAULT_FORM = {
  verticals: ['fashion', 'leather', 'beauty', 'fragrance', 'luxury', 'furniture'],
  lead_types: [],
  areas: ['all'],
  target_count: 50,
  min_score: 40,
  require_email: true,
  strict_hq: false,
  refresh_only: false,
  find_people: false,
  keywords: '',
  seed_urls: '',
  sources: [],
  sources_v: 2,
  schedule: '',
};

const JOB_TONE = { running: 'run', queued: 'queue', done: 'done', failed: 'err', cancelled: 'warn' };
const JOB_LABEL = { running: 'Running', queued: 'Queued', done: 'Done', failed: 'Failed', cancelled: 'Stopped' };
// A search handed back while the server restarts shows as paused until the next server carries it on.
const jobLabel = (j) => (j.status === 'queued' && j.paused_reason ? 'Paused' : JOB_LABEL[j.status] || j.status);

function toggleIn(list, key) {
  return list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
}

function SearchForm({ options, onStarted }) {
  const [form, setForm] = useLocalStorage('hs.find.form', DEFAULT_FORM);
  const [advanced, setAdvanced] = useState(false);
  const [busy, run] = useAction();
  const set = (patchObj) => setForm((f) => ({ ...f, ...patchObj }));
  // Source lists picked before the business directory existed get it switched on.
  useEffect(() => {
    if ((form.sources_v || 1) < 2) {
      set({ sources_v: 2, sources: form.sources.length && !form.sources.includes('overture') ? [...form.sources, 'overture'] : form.sources });
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const sources = options.sources;
  const missingKeys = sources.filter((s) => s.needsKey && !s.available);
  const civicOnly = form.verticals.length === 1 && form.verticals[0] === 'gov_civic';

  const submit = () => run('start', async () => {
    const body = {
      ...form,
      areas: form.areas.includes('all') ? [] : form.areas,
      schedule: form.schedule || null,
    };
    const r = await post('/scrape-jobs', body);
    onStarted(r.job);
  }, { success: 'Search started. Leads appear as they’re verified.' });

  return (
    <Card
      eyebrow="New search"
      title="What are you looking for?"
      subtitle="Every result is checked on its own website: Sydney base, sector fit, quality signals and a real contact email."
      footer={(
        <>
          <Button variant="ghost" className="mr-auto" onClick={() => setForm(DEFAULT_FORM)}>Reset</Button>
          <Button variant="primary" loading={busy === 'start'} disabled={!form.verticals.length} onClick={submit}>
            <IconSearch size={15} /> Start search
          </Button>
        </>
      )}
    >
      <div className="space-y-7">
        <div>
          <div className="flabel">Sectors</div>
          <div className="opt-grid">
            {options.verticals.map((v) => {
              const on = form.verticals.includes(v.key);
              return (
                <button
                  key={v.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => set({ verticals: toggleIn(form.verticals, v.key) })}
                  className={cx('opt-key', on && 'active')}
                >
                  <span className="k-label"><span className="k-lamp" />{v.label}</span>
                  <span className="k-hint">{v.hint}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="filter-section">
          <div className="flabel">Type of lead <span className="normal-case tracking-normal text-faint">· leave empty for all</span></div>
          <div className="pill-group">
            {options.leadTypes.map((t) => (
              <Chip key={t.key} active={form.lead_types.includes(t.key)} title={t.hint} onClick={() => set({ lead_types: toggleIn(form.lead_types, t.key) })}>{t.label}</Chip>
            ))}
          </div>
        </div>

        <div className="filter-section">
          <div className="flabel">Timing</div>
          <Toggle
            checked={Boolean(form.refresh_only)}
            onChange={(v) => set({ refresh_only: v })}
            label="Only brands due for a refresh"
            hint={form.refresh_only
              ? 'On: keeps only businesses whose website shows it’s time for new branding. Searches take longer and find fewer leads.'
              : 'Off: keeps every good lead. Signs that a brand is due for a refresh are still noted on each lead.'}
          />
          <p className="fhint">Signs we look for on their own website: a holding page, a site that isn’t secure or built for phones, an old copyright line, new owners, a new name, an anniversary this year or next, or a new location opening.</p>
        </div>

        <div className="filter-section">
          <div className="flabel">Where in Sydney</div>
          <div className="pill-group">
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
          <p className="fhint">Only businesses you can meet in Sydney are kept. Brands from elsewhere with no Sydney presence are filtered out.</p>
        </div>

        <div className="filter-section grid gap-6 sm:grid-cols-2">
          <Field label={`How many leads · ${form.target_count}`} hint="Up to 500. The search stops when it reaches this many verified leads.">
            <div className="flex items-center gap-4 pt-1">
              <Range min={10} max={500} step={10} value={Math.min(500, form.target_count)} onChange={(v) => set({ target_count: v })} className="flex-1" />
              <Input type="number" min="1" max="500" value={form.target_count} onChange={(e) => set({ target_count: Math.min(500, Number(e.target.value) || 1) })} className="w-20 text-center" aria-label="Number of leads" />
            </div>
          </Field>
          <Field label="Quality bar" hint={QUALITY_HINT[form.min_score] || QUALITY_HINT[40]}>
            <Segmented block options={QUALITY} value={String(form.min_score)} onChange={(v) => set({ min_score: Number(v) })} />
          </Field>
        </div>

        <div className="filter-section grid gap-5 sm:grid-cols-2">
          <Toggle checked={form.require_email} onChange={(v) => set({ require_email: v })} label="Only leads with an email" hint="Off: also keeps brands with just a contact form." />
          <Toggle checked={form.strict_hq} onChange={(v) => set({ strict_hq: v })} label="Sydney head office only" hint="Off: brands with a Sydney flagship or studio count too." />
        </div>

        <div className="filter-section">
          <Toggle
            checked={Boolean(form.find_people)}
            onChange={(v) => set({ find_people: v })}
            label="Also find people"
            hint={form.find_people
              ? 'On: once the search is over, each new lead’s team, about, contact and press pages are read again for the people there, and Hunter is asked when it’s on (Settings → Data sources).'
              : 'Off: the people named on the pages a search reads are still saved on each lead. You can find more later from the Leads page.'}
          />
        </div>

        <div className="filter-section">
          <button type="button" onClick={() => setAdvanced(!advanced)} className="flex items-center gap-2 bg-transparent text-[12px] font-bold uppercase tracking-[.1em] text-cream-300 hover:text-cream-100" aria-expanded={advanced}>
            <IconChevron size={15} className={cx('transition-transform', advanced && 'rotate-90')} /> More options
          </button>
          {advanced && (
            <div className="mt-5 space-y-5">
              <Field label="Keywords" hint="Optional. Narrows web and map searches, e.g. “bridal”, “sustainable”, “menswear”, “skincare clinic”.">
                <Input value={form.keywords} onChange={(e) => set({ keywords: e.target.value })} placeholder="e.g. resort wear, bridal" />
              </Field>
              <Field label="Websites you already know" hint="One per line. They go through exactly the same checks.">
                <Textarea rows={3} value={form.seed_urls} onChange={(e) => set({ seed_urls: e.target.value })} placeholder={'https://example.com.au\nexamplelabel.com'} />
              </Field>
              <div>
                <div className="flabel">Sources</div>
                <div className="grid gap-4 sm:grid-cols-2">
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
                {form.sources.length > 0 && <button type="button" className="link mt-3 bg-transparent text-xs" onClick={() => set({ sources: [] })}>Reset to recommended sources</button>}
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
          <Callout tone="signal" title="Optional: add a search key for even more">
            The free sources work out of the box, led by the Sydney business directory ({options.directory?.count ? `${n(options.directory.count)} Sydney websites` : 'it downloads on the first search'}).
            Adding {missingKeys.map((s) => s.needsKey).join(' or ')} adds Google Maps and Google web search on top. See <Link to="/settings/sources" className="link">Settings → Data sources</Link>.
          </Callout>
        )}
        {civicOnly && form.require_email && (
          <p className="fhint">Tip: councils and agencies often route enquiries through forms. Turn off “Only leads with an email” to keep those too.</p>
        )}
      </div>
    </Card>
  );
}

const SOURCE_NAME = {
  overture: 'Sydney business directory', google_places: 'Google Places', serpapi: 'Google (SerpAPI)', serpapi_maps: 'Google Maps (SerpAPI)', brave: 'Brave Search',
  osm: 'OpenStreetMap', editorial: 'Sydney editorial', starter: 'Curated list', duckduckgo: 'DuckDuckGo', manual: 'Added by you',
};

const HOW = [
  ['Discover', 'The Sydney business directory (about 18,000 Sydney shops, studios, venues and institutions with a website, from Overture Maps’ open data), Google Maps and web search (with a key), OpenStreetMap, Sydney editorial like Broadsheet, and a curated list of Sydney labels. Each search starts with the places you haven’t tried yet, best first.'],
  ['Visit each website', 'Contact, about, team, press and stockist pages are read in parallel, so a site takes about two seconds. Busy sites are backed off, not hammered.'],
  ['Verify Sydney', 'Addresses, “designed in Sydney” statements, store locators and 02 numbers. Interstate and overseas brands without a Sydney base are dropped.'],
  ['Pick the best inbox', 'Named people, marketing and PR first, then hello@ and info@. No-reply, privacy and support inboxes are skipped, and so are sites that ask not to be emailed.'],
  ['Score', 'Price point, luxury signals, press and stockists, social presence and email quality.'],
  ['Note the timing', 'Signs it’s time for new branding: a holding page, a dated or insecure site, an old copyright line, new owners, a new name, an anniversary or a new location. With “Only brands due for a refresh” on, only those are kept.'],
];

function HowItWorks() {
  return (
    <Card eyebrow="How it works" title="Verified, not just scraped">
      <div className="steps -my-2">
        {HOW.map(([title, text], i) => (
          <div key={title} className="step py-3.5">
            <span className="step-num">{i + 1}</span>
            <div>
              <div className="step-title text-[13.5px]">{title}</div>
              <p className="sub">{text}</p>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

function JobDetail({ jobId, running, options }) {
  const { data, reload } = useApi(`/scrape-jobs/${jobId}`);
  usePoll(() => reload({ quiet: true }), 2500, running);
  const logScroll = useScrollRegion('Search activity');
  if (!data) return <Loading />;
  const log = [...(data.job.log || [])].reverse();
  const sourceStats = Object.entries(data.job.source_stats || {});
  const rejects = Object.entries(data.job.reject_stats || {}).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const roles = data.roles || {};
  const named = roles.personal || 0;
  const direct = (roles.marketing || 0) + (roles.sales || 0);
  const generic = (roles.general || 0) + (roles.support || 0) + (roles.other || 0) + (roles.third_party || 0);
  const secs = elapsedSeconds(data.job);
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="min-w-0 space-y-5">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <MiniStat label="Named people" value={n(named)} tone="cream" />
          <MiniStat label="Marketing / PR" value={n(direct)} tone="cream" />
          <MiniStat label="General inbox" value={n(generic)} tone="cream" />
          <MiniStat label="Time" value={secs ? fmtElapsed(secs) : '—'} tone="cream" />
        </div>
        <div>
          <div className="cap mb-2">Activity</div>
          <div className="log" {...logScroll}>
            {log.length ? log.slice(0, 250).map((l, i) => (
              <div key={i} className={l.level}>
                <span className="t">{new Date(l.t).toLocaleTimeString('en-AU', { hour12: false, timeZone: 'Australia/Sydney' })} </span>{l.msg}
              </div>
            )) : <span className="skip">Starting…</span>}
          </div>
        </div>
        {rejects.length > 0 && (
          <div>
            <div className="cap mb-2">Filtered out</div>
            <div className="flex flex-wrap gap-1.5">
              {rejects.map(([k, v]) => <span key={k} className="pill filter-pill !px-3 !py-1.5 text-[10.5px]">{options.rejectLabels[k] || k}: {v}</span>)}
            </div>
          </div>
        )}
        {sourceStats.length > 0 && (
          <div>
            <div className="cap mb-2">Sources</div>
            <div className="well">
              <table>
                <thead><tr><th>Source</th><th>Found</th><th>New</th><th>Checked</th><th>Leads</th></tr></thead>
                <tbody>
                  {sourceStats.map(([k, s]) => (
                    <tr key={k}><td>{SOURCE_NAME[k] || options.sources?.find((x) => x.key === k)?.label || k.replace(/_/g, ' ')}</td><td className="num">{n(s.found)}</td><td className="num">{n(s.new)}</td><td className="num">{s.checked == null ? '—' : n(s.checked)}</td><td className="num">{n(s.qualified)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
      <div className="min-w-0">
        <div className="cap mb-2">Leads found ({data.leads.length})</div>
        {data.leads.length ? (
          <div className="well max-h-[460px] overflow-y-auto">
            {data.leads.map((l) => (
              <div key={l.id} className="jrow !py-3" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
                <div className="j-ind min-w-0">
                  <span className="jname truncate !normal-case">{l.company}</span>
                  <span className="jloc min-w-0"><span className="truncate">{l.email || 'Contact form only'}{l.email_role ? ` · ${ROLE_LABEL[l.email_role] || l.email_role}` : ''} · {l.suburb || 'Sydney'}</span></span>
                </div>
                <span className="j-leads lit" title="Quality score">{l.quality_score}</span>
              </div>
            ))}
          </div>
        ) : <p className="sub">{running ? 'Verified leads will appear here.' : 'No leads from this search.'}</p>}
        <Link to={`/leads?job=${jobId}`} className="kbtn mt-4">Open these leads →</Link>
      </div>
    </div>
  );
}

function JobRow({ job, options, onChanged, expanded, onToggle }) {
  const [busy, run] = useAction();
  const running = job.status === 'running' || job.status === 'queued';
  const area = job.areas?.length ? job.areas.map((a) => labelFor(options, 'areas', a)).join(', ') : 'All of Greater Sydney';
  const secs = elapsedSeconds(job);
  return (
    <>
      <div className={cx('jrow fcols', expanded && 'open')}>
        <button type="button" onClick={onToggle} className="j-ind min-w-0 bg-transparent text-left" aria-expanded={expanded}>
          <span className="jname !normal-case">{job.verticals.map((v) => labelFor(options, 'verticals', v)).join(' · ')}</span>
          <span className="jloc">
            <span className="truncate">{area}{job.lead_types?.length ? ` · ${job.lead_types.map((t) => labelFor(options, 'leadTypes', t)).join(', ')}` : ''}{job.refresh_only ? ' · Due for a refresh' : ''}{job.find_people ? ' · Finding people' : ''}{job.keywords ? ` · “${job.keywords}”` : ''}</span>
          </span>
        </button>
        <div className="flex min-w-0 flex-col items-start gap-1.5">
          <Status tone={JOB_TONE[job.status] || 'idle'}>{jobLabel(job)}</Status>
          {job.schedule && <Badge tone="signal">Repeats {job.schedule}</Badge>}
          {job.parent_id && !job.schedule && <Badge>Scheduled run</Badge>}
          {job.origin === 'nightly' && <Badge title={job.deadline_at ? `Stops at ${fmtClock(job.deadline_at)}` : undefined}>Nightly</Badge>}
        </div>
        <div className="min-w-0">
          <div className="flex items-baseline gap-1.5"><span className="j-leads">{n(job.qualified)}</span><span className="j-date">{leadsAfter(job)}</span></div>
          <Progress value={jobProgress(job)} tone={job.status === 'failed' ? 'bad' : running ? undefined : 'neutral'} className="mt-2" />
        </div>
        <div className="j-date"><span className="num text-cream-100">{n(job.crawled)}</span> sites<br />{secs ? fmtElapsed(secs) : '—'}</div>
        <div className="j-date" title={fmtDate(job.created_at)}>{timeAgo(job.created_at)}</div>
        <div className="j-actions">
          {running ? (
            <Button variant="key" loading={busy === 'cancel'} onClick={() => run('cancel', async () => { await post(`/scrape-jobs/${job.id}/cancel`); await onChanged(); })} title="Stop this search">
              <IconStop size={12} /> Stop
            </Button>
          ) : (
            <>
              <Link to={`/leads?job=${job.id}`} className="kbtn" title="View these leads"><IconUsers size={13} /></Link>
              <Button variant="key" loading={busy === 'rerun'} title="Run again" onClick={() => run('rerun', async () => { await post(`/scrape-jobs/${job.id}/rerun`); await onChanged(); }, { success: 'Search started again.' })}>
                <IconRefresh size={13} />
              </Button>
            </>
          )}
          <Button variant={expanded ? 'keylit' : 'key'} onClick={onToggle} title={expanded ? 'Hide details' : 'Details & activity'}>
            <IconChevron size={13} className={cx('transition-transform', expanded && 'rotate-90')} />
          </Button>
        </div>
      </div>
      {expanded && (
        <div className="job-panel">
          {job.stage && !running && <p className="sub mb-1">{job.stage}</p>}
          {job.error && <p className="ferr mb-3">{job.error}</p>}
          <div className="mb-5 flex flex-wrap items-center gap-3">
            {!running && !job.parent_id && job.origin !== 'nightly' && (
              <label className="flex items-center gap-2 text-[12px] text-cream-500">
                <span className="flabel !mb-0">Repeat</span>
                <Select
                  className="w-36 !py-1.5"
                  value={job.schedule || ''}
                  onChange={(e) => run('schedule', async () => { await patch(`/scrape-jobs/${job.id}/schedule`, { schedule: e.target.value || null }); await onChanged(); }, { success: e.target.value ? `Repeats ${e.target.value}.` : 'Schedule removed.' })}
                >
                  <option value="">Never</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                </Select>
                {job.schedule && job.next_run_at && <span>next {fmtDate(job.next_run_at)}</span>}
              </label>
            )}
            {!running && (
              <ConfirmButton size="sm" variant="ghost" className="ml-auto" confirmText="Delete this search?" onConfirm={() => run('delete', async () => { await del(`/scrape-jobs/${job.id}`); await onChanged(); })}>
                Delete search
              </ConfirmButton>
            )}
          </div>
          <JobDetail jobId={job.id} running={running} options={options} />
        </div>
      )}
    </>
  );
}

export default function FindLeads() {
  const options = useOptions();
  const { refreshNav, scrollToId } = useOutletContext() || {};
  const { data, error, reload, setData } = useApi('/scrape-jobs');
  const [expanded, setExpanded] = useState(null);
  const [busy, run] = useAction();
  const jobs = data?.jobs || [];
  const live = jobs.filter((j) => j.status === 'running' || j.status === 'queued');
  const refresh = useCallback(async () => { await reload({ quiet: true }); refreshNav?.(); }, [reload, refreshNav]);
  usePoll(() => reload({ quiet: true }), 2500, live.length > 0);

  if (!options) return <Loading />;
  return (
    <>
      <span id="find-top" />
      <PageHeader
        trail="Sydney only"
        title="Find leads"
        count={data ? `${n(data.totals?.leads)} leads · ${n(data.totals?.ready_unassigned)} ready` : undefined}
        subtitle="High-end brands, venues and showrooms, concept stores and civic institutions you can meet in person in Sydney."
      />

      {live.map((job) => (
        <JobConsole
          key={job.id}
          job={job}
          options={options}
          actions={(
            <>
              <Button variant="key" onClick={() => { setExpanded(job.id); scrollToId?.('searches'); }}>Activity</Button>
              <Button variant="key" loading={busy === `stop${job.id}`} onClick={() => run(`stop${job.id}`, async () => { await post(`/scrape-jobs/${job.id}/cancel`); await refresh(); })}>
                <IconStop size={12} /> Stop
              </Button>
            </>
          )}
        />
      ))}

      <div className="grid gap-6 xl:grid-cols-5">
        <div className="min-w-0 xl:col-span-3">
          <SearchForm
            options={options}
            onStarted={(job) => {
              setData((d) => ({ ...(d || {}), jobs: [job, ...(d?.jobs || [])] }));
              refresh();
              scrollToId?.('find-top');
            }}
          />
        </div>
        <div className="min-w-0 space-y-6 xl:col-span-2">
          <NightlySearch
            options={options}
            onOpen={(id) => { setExpanded(id); scrollToId?.('searches'); }}
            onLive={(id) => { if (!jobs.some((j) => j.id === id)) refresh(); }}
          />
          <HowItWorks />
        </div>
      </div>

      <div id="searches" className="mt-10">
        <div className="section-head"><h2 className="!text-[22px]">Searches</h2>{jobs.length > 0 && <span className="leads-count !ml-1">{jobs.length}</span>}</div>
        <ErrorNote error={error} onRetry={reload} />
        {!data && !error && <Loading />}
        {data && !jobs.length && (
          <div className="well"><Empty icon={<IconSearch size={22} />} title="No searches yet">Start one above. You can leave this page; searches keep running in the background.</Empty></div>
        )}
        {jobs.length > 0 && (
          <div className="well mt-2">
            <div className="well-head fcols"><span>Search</span><span>Status</span><span>Leads</span><span>Checked</span><span>Started</span><span className="text-right">Actions</span></div>
            {jobs.map((j) => (
              <JobRow key={j.id} job={j} options={options} onChanged={refresh} expanded={expanded === j.id} onToggle={() => setExpanded(expanded === j.id ? null : j.id)} />
            ))}
          </div>
        )}
      </div>
    </>
  );
}
