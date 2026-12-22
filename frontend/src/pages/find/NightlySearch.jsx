import { useEffect, useState } from 'react';
import { put } from '../../api.js';
import { useApi, usePoll } from '../../hooks.js';
import { labelFor } from '../../options.js';
import { Button, Card, Field, Loading, Modal, Select, Toggle, useAction } from '../../components/ui.jsx';
import { clockText, fmtClock, fmtWhen, n, timeUntil } from '../../format.js';
import {
  AreaPicker, ContactToggles, DEFAULT_FORM, FindPeopleToggle, KeywordsField, LeadTypePicker, MoreOptions, QualityField, RefreshToggle,
  SectorPicker, SourcesField,
} from './SearchFields.jsx';

// Every half hour, plus a saved time that isn't on the half hour.
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
const timeOptions = (current) => (TIMES.includes(current) ? TIMES : [...TIMES, current].sort());
const QUALITY_NAME = { 0: 'any quality', 40: 'Good +', 60: 'Strong', 75: 'Best' };
const LAST_LABEL = { done: 'Done', failed: 'Failed', cancelled: 'Stopped' };

const live = (job) => job && (job.status === 'running' || job.status === 'queued');
// "Sydney business directory", without the "(Overture Maps, free)" after it.
const sourceName = (options, key) => labelFor(options, 'sources', key).replace(/\s*\(.*\)$/, '');

/** What a nightly search looks for: its sectors, then the rest in a line. */
function LooksFor({ search, options }) {
  const details = [
    search.areas?.length ? search.areas.map((a) => labelFor(options, 'areas', a)).join(', ') : 'All of Greater Sydney',
    QUALITY_NAME[search.min_score] || `score ${search.min_score} +`,
    search.lead_types?.length ? search.lead_types.map((t) => labelFor(options, 'leadTypes', t)).join(', ') : null,
    search.refresh_only ? 'only brands due for a refresh' : null,
    search.find_people ? 'also finds people' : null,
    search.require_email ? null : 'contact forms too',
    search.strict_hq ? 'Sydney head office only' : null,
    search.keywords ? `“${search.keywords}”` : null,
    search.sources?.length ? `from ${search.sources.map((s) => sourceName(options, s)).join(', ')}` : null,
  ].filter(Boolean);
  return (
    <>
      <div className="text-[13.5px] font-semibold text-cream-100">{search.verticals.map((v) => labelFor(options, 'verticals', v)).join(' · ')}</div>
      <p className="sub mt-0.5">{details.join(' · ')}</p>
    </>
  );
}

// A nightly search's settings as the form holds them ("all of Greater Sydney" is the 'all' chip), and back.
function toForm(search) {
  const s = search || DEFAULT_FORM;
  return {
    verticals: [...(s.verticals || [])],
    lead_types: [...(s.lead_types || [])],
    areas: s.areas?.length ? [...s.areas] : ['all'],
    keywords: s.keywords || '',
    sources: (s.sources || []).filter((k) => k !== 'manual'),
    min_score: s.min_score ?? 40,
    require_email: s.require_email !== false,
    strict_hq: Boolean(s.strict_hq),
    refresh_only: Boolean(s.refresh_only),
    find_people: Boolean(s.find_people),
  };
}
const fromForm = (form) => ({ ...form, areas: form.areas.includes('all') ? [] : form.areas, keywords: form.keywords.trim() });

/**
 * Choosing what the nightly search looks for: the new search's choices, less the number of leads (it keeps
 * going until the end time), websites added by hand (a one-off list) and the repeat. It starts from the
 * nightly search's own settings, or from the search it repeats.
 */
function NightlyEditor({ night, options, running, onClose, onSaved }) {
  const [form, setForm] = useState(() => toForm(night.search || night.latest));
  const [advanced, setAdvanced] = useState(() => Boolean(form.keywords || form.sources.length));
  const [busy, run] = useAction();
  const set = (patchObj) => setForm((f) => ({ ...f, ...patchObj }));
  const save = (key, search, success) => run(key, async () => {
    onSaved(await put('/scrape/nightly', { search }));
    onClose();
  }, { success });
  const from = running ? 'Tonight’s search carries on as it started. The next one' : 'The next nightly search';

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title="What the nightly search looks for"
      subtitle="Every nightly search keeps to these choices until you change them. Searches you start yourself don’t change them."
      footer={(
        <>
          {night.search && night.latest && (
            <Button variant="ghost" className="mr-auto" loading={busy === 'latest'} disabled={Boolean(busy)} onClick={() => save('latest', null, `${from} repeats your latest search.`)}>
              Repeat my latest search instead
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy === 'own'} disabled={!form.verticals.length || Boolean(busy)} onClick={() => save('own', fromForm(form), `Saved. ${from} looks for this.`)}>
            Save
          </Button>
        </>
      )}
    >
      <div className="space-y-7">
        <SectorPicker options={options} form={form} set={set} />
        <LeadTypePicker options={options} form={form} set={set} />
        <RefreshToggle form={form} set={set} />
        <AreaPicker options={options} form={form} set={set} />
        <div className="filter-section grid gap-6 sm:grid-cols-2">
          <div>
            <div className="flabel">How many leads</div>
            <div className="pt-1 text-[13.5px] font-semibold text-cream-100">No limit</div>
            <p className="fhint">It keeps finding leads until {clockText(night.end)}, or until every place it can reach has been checked.</p>
          </div>
          <QualityField form={form} set={set} />
        </div>
        <ContactToggles form={form} set={set} />
        <FindPeopleToggle form={form} set={set} />
        <MoreOptions open={advanced} onToggle={() => setAdvanced(!advanced)}>
          <KeywordsField form={form} set={set} />
          <SourcesField options={options} form={form} set={set} />
        </MoreOptions>
        {!form.verticals.length && <p className="ferr">Choose at least one sector.</p>}
      </div>
    </Modal>
  );
}

/** The Find page's nightly search: on or off, its times, what it looks for, and how it's going. */
export default function NightlySearch({ options, onOpen, onLive, latestId }) {
  const { data, error, reload, setData } = useApi('/scrape/nightly');
  const [busy, run] = useAction();
  const [editing, setEditing] = useState(false);
  const night = data?.nightly;
  const running = live(night?.last) && night?.last?.deadline_at && new Date(night.last.deadline_at) > new Date();
  // Faster while tonight's search is going, so its count keeps up; otherwise just keep "next" current.
  usePoll(() => reload({ quiet: true }), running ? 5000 : 60000, Boolean(night));
  // A nightly search that started while the page was open: show it in the list and the console too.
  const liveId = running ? night.last.id : null;
  useEffect(() => { if (liveId) onLive?.(liveId); }, [liveId]); // eslint-disable-line react-hooks/exhaustive-deps
  // A search you've just started is the one it repeats, while it has no settings of its own.
  const stale = Boolean(latestId && night && !night.search && night.latest?.id !== latestId);
  useEffect(() => { if (stale) reload({ quiet: true }); }, [stale, latestId]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = (patchObj, success) => run('save', async () => {
    const r = await put('/scrape/nightly', patchObj);
    setData(r);
  }, { success });

  const looksFor = night?.search || night?.latest;
  let status = null;
  if (night) {
    if (!night.enabled) {
      status = running
        ? `Off from the next night. Tonight’s search keeps going until ${fmtClock(night.last.deadline_at)} unless you stop it.`
        : 'Off. Searches only run when you start them.';
    }
    else if (!looksFor) status = 'Choose what it looks for first.';
    else if (running) status = `Searching now, until ${fmtClock(night.last.deadline_at)}: ${n(night.last.qualified)} new lead${night.last.qualified === 1 ? '' : 's'} so far.`;
    else if (night.next.open) status = 'Starting in a moment.';
    else status = `Next: ${fmtWhen(night.next.start_at)} (${timeUntil(night.next.start_at)}).`;
  }
  let note = null;
  if (night?.search) note = 'Its own settings: searches you start yourself don’t change them.';
  else if (night?.latest) {
    note = `From your search of ${fmtWhen(night.latest.created_at)}, but with no limit on the number of leads. Each new search you start changes it, until you give it settings of its own.`;
    if (night.latest.seed_count > 0) note += ' Websites you added by hand aren’t checked again.';
  } else if (night) note = 'Choose the sectors, areas and quality bar it looks for, or start a search and it repeats that one.';
  const last = night?.last && !live(night.last) ? night.last : null;

  return (
    <>
      <Card eyebrow="Every night" title="Nightly search" subtitle="Finds leads on the server while you sleep, so your computer can be off.">
        {!data && !error && <Loading />}
        {error && <p className="ferr">{error.message}</p>}
        {night && (
          <div className="space-y-5">
            <Toggle
              checked={night.enabled}
              disabled={busy === 'save'}
              onChange={(v) => save({ enabled: v }, v ? 'Nightly search on.' : 'Nightly search off.')}
              label="Search every night"
              hint={status}
            />
            <div className="grid grid-cols-2 gap-4">
              <Field label="From" hint="Sydney time">
                <Select value={night.start} onChange={(e) => save({ start: e.target.value }, `Starts at ${clockText(e.target.value)}.`)} aria-label="Nightly search starts at">
                  {timeOptions(night.start).map((t) => <option key={t} value={t}>{clockText(t)}</option>)}
                </Select>
              </Field>
              <Field label="Until" hint="It stops at this time">
                <Select value={night.end} onChange={(e) => save({ end: e.target.value }, `Stops at ${clockText(e.target.value)}.`)} aria-label="Nightly search stops at">
                  {timeOptions(night.end).map((t) => <option key={t} value={t}>{clockText(t)}</option>)}
                </Select>
              </Field>
            </div>
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <div className="cap">{night.search || !night.latest ? 'Looks for' : 'Repeats your latest search'}</div>
                <Button variant="key" onClick={() => setEditing(true)} aria-label={`${looksFor ? 'Change' : 'Choose'} what the nightly search looks for`}>
                  {looksFor ? 'Change' : 'Choose'}
                </Button>
              </div>
              {looksFor && <LooksFor search={looksFor} options={options} />}
              <p className="fhint">{note}</p>
            </div>
            {last && (
              <div>
                <div className="cap mb-1.5">Last nightly search</div>
                <button type="button" className="link bg-transparent p-0 text-left text-[13px]" onClick={() => onOpen?.(last.id)}>
                  {fmtWhen(last.created_at)}: {n(last.qualified)} new lead{last.qualified === 1 ? '' : 's'}
                </button>
                <p className="sub mt-0.5">{last.stage || LAST_LABEL[last.status] || last.status}</p>
              </div>
            )}
            <p className="fhint">It keeps finding leads until the end time, or until every place it can reach has been checked. Changing the times or what it looks for doesn’t change a search that’s already running.</p>
          </div>
        )}
      </Card>
      {/* Beside the card, not in it: the card's body sits in a layer of its own that later cards would cover. */}
      {editing && night && (
        <NightlyEditor night={night} options={options} running={running} onClose={() => setEditing(false)} onSaved={setData} />
      )}
    </>
  );
}
