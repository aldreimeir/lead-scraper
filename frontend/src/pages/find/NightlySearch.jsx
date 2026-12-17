import { useEffect } from 'react';
import { put } from '../../api.js';
import { useApi, usePoll } from '../../hooks.js';
import { labelFor } from '../../options.js';
import { Card, Field, Loading, Select, Toggle, useAction } from '../../components/ui.jsx';
import { clockText, fmtClock, fmtWhen, n, timeUntil } from '../../format.js';

// Every half hour, plus a saved time that isn't on the half hour.
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
const timeOptions = (current) => (TIMES.includes(current) ? TIMES : [...TIMES, current].sort());
const QUALITY_NAME = { 0: 'any quality', 40: 'Good +', 60: 'Strong', 75: 'Best' };
const LAST_LABEL = { done: 'Done', failed: 'Failed', cancelled: 'Stopped' };

const live = (job) => job && (job.status === 'running' || job.status === 'queued');

function Copied({ copies, options }) {
  const details = [
    copies.areas?.length ? copies.areas.map((a) => labelFor(options, 'areas', a)).join(', ') : 'All of Greater Sydney',
    QUALITY_NAME[copies.min_score] || `score ${copies.min_score} +`,
    copies.lead_types?.length ? copies.lead_types.map((t) => labelFor(options, 'leadTypes', t)).join(', ') : null,
    copies.refresh_only ? 'only brands due for a refresh' : null,
    copies.find_people ? 'also finds people' : null,
    copies.require_email ? null : 'contact forms too',
    copies.strict_hq ? 'Sydney head office only' : null,
    copies.keywords ? `“${copies.keywords}”` : null,
  ].filter(Boolean);
  return (
    <>
      <div className="text-[13.5px] font-semibold text-cream-100">{copies.verticals.map((v) => labelFor(options, 'verticals', v)).join(' · ')}</div>
      <p className="sub mt-0.5">{details.join(' · ')}</p>
      <p className="fhint">
        From your search of {fmtWhen(copies.created_at)}, but with no limit on the number of leads. Start a new search to change what it looks for.
        {copies.seed_count > 0 ? ' Websites you added by hand aren’t checked again.' : ''}
      </p>
    </>
  );
}

/** The Find page's nightly search: on or off, its times, what it copies, and how it's going. */
export default function NightlySearch({ options, onOpen, onLive }) {
  const { data, error, reload, setData } = useApi('/scrape/nightly');
  const [busy, run] = useAction();
  const night = data?.nightly;
  const running = live(night?.last) && night?.last?.deadline_at && new Date(night.last.deadline_at) > new Date();
  // Faster while tonight's search is going, so its count keeps up; otherwise just keep "next" current.
  usePoll(() => reload({ quiet: true }), running ? 5000 : 60000, Boolean(night));
  // A nightly search that started while the page was open: show it in the list and the console too.
  const liveId = running ? night.last.id : null;
  useEffect(() => { if (liveId) onLive?.(liveId); }, [liveId]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = (patchObj, success) => run('save', async () => {
    const r = await put('/scrape/nightly', patchObj);
    setData(r);
  }, { success });

  let status = null;
  if (night) {
    if (!night.enabled) {
      status = running
        ? `Off from the next night. Tonight’s search keeps going until ${fmtClock(night.last.deadline_at)} unless you stop it.`
        : 'Off. Searches only run when you start them.';
    }
    else if (!night.copies) status = 'Start a search first: the nightly search repeats your most recent one.';
    else if (running) status = `Searching now, until ${fmtClock(night.last.deadline_at)}: ${n(night.last.qualified)} new lead${night.last.qualified === 1 ? '' : 's'} so far.`;
    else if (night.next.open) status = 'Starting in a moment.';
    else status = `Next: ${fmtWhen(night.next.start_at)} (${timeUntil(night.next.start_at)}).`;
  }
  const last = night?.last && !live(night.last) ? night.last : null;

  return (
    <Card eyebrow="Every night" title="Nightly search" subtitle="Repeats your most recent search on the server while you sleep, so your computer can be off.">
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
          {night.copies && (
            <div>
              <div className="cap mb-1.5">Repeats</div>
              <Copied copies={night.copies} options={options} />
            </div>
          )}
          {last && (
            <div>
              <div className="cap mb-1.5">Last nightly search</div>
              <button type="button" className="link bg-transparent p-0 text-left text-[13px]" onClick={() => onOpen?.(last.id)}>
                {fmtWhen(last.created_at)}: {n(last.qualified)} new lead{last.qualified === 1 ? '' : 's'}
              </button>
              <p className="sub mt-0.5">{last.stage || LAST_LABEL[last.status] || last.status}</p>
            </div>
          )}
          <p className="fhint">It keeps finding leads until the end time, or until every place it can reach has been checked. Changing the times doesn’t move a search that’s already running.</p>
        </div>
      )}
    </Card>
  );
}
