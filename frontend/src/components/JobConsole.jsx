import { useEffect, useState } from 'react';
import { labelFor } from '../options.js';
import { fmtClock, n } from '../format.js';

export function elapsedSeconds(job, now = Date.now()) {
  const start = job.started_at ? new Date(job.started_at).getTime() : null;
  if (!start) return 0;
  const end = job.finished_at ? new Date(job.finished_at).getTime() : now;
  return Math.max(0, Math.round((end - start) / 1000));
}

/**
 * How far a search has got, out of 100. Most searches stop at a number of leads. One with an end time
 * (the nightly search) has no number of leads to reach, so its bar shows how much of its night it has used.
 */
export function jobProgress(job, now = Date.now()) {
  if (!job.deadline_at) return job.target_count ? Math.min(100, (job.qualified / job.target_count) * 100) : 0;
  const start = job.started_at ? new Date(job.started_at).getTime() : null;
  const end = new Date(job.deadline_at).getTime();
  if (!start || !(end > start)) return 0;
  const at = job.finished_at ? new Date(job.finished_at).getTime() : now;
  return Math.min(100, Math.max(0, ((at - start) / (end - start)) * 100));
}

/** The words after a search's lead count: "/ 50 leads", or only "leads" for a search with no number to reach. */
export function leadsAfter(job) {
  if (job.deadline_at) return Number(job.qualified) === 1 ? 'lead' : 'leads';
  return `/ ${n(job.target_count)} leads`;
}

export function fmtElapsed(s) {
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** The CRT readout for a search that is running (or queued). */
export default function JobConsole({ job, options, actions }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  // Handed back by a server that was restarting: the next one carries it on in a moment.
  const paused = job.status === 'queued' && Boolean(job.paused_reason);
  const queued = job.status === 'queued' && !paused;
  const secs = elapsedSeconds(job, now);
  const pct = jobProgress(job, now);
  const perMin = secs > 20 ? Math.round((job.crawled / secs) * 60) : null;
  const sectors = (job.verticals || []).map((v) => labelFor(options, 'verticals', v)).join(' · ');
  const area = job.areas?.length ? job.areas.map((a) => labelFor(options, 'areas', a)).join(', ') : 'Greater Sydney';
  // The nightly search has no number of leads to reach: it keeps going until the end of the night.
  const nightly = job.origin === 'nightly';
  const until = job.deadline_at ? `until ${fmtClock(job.deadline_at)} · ` : '';
  return (
    <div className="console" role="status" aria-live="polite">
      <div className="con-glow" />
      <div className="con-scan" />
      <div className="con-in">
        <div className="con-top">
          <span className="con-tag"><i />{paused ? 'Paused' : queued ? 'Queued' : nightly ? 'Nightly search' : 'Searching'} · {area}</span>
          <span className="con-meta">{paused ? 'Carries on by itself in a moment' : queued ? 'Starts when the current search ends' : `${until}${fmtElapsed(secs)}${perMin ? ` · ${perMin} sites/min` : ''}`}</span>
        </div>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="con-title min-w-0">{sectors || 'Lead search'}</div>
          {actions && <div className="mb-3 flex gap-2">{actions}</div>}
        </div>
        <div className="meter">
          <div className="meter-fill live" style={{ width: `${Math.max(pct, queued ? 0 : 1.5)}%` }} />
          <div className="meter-segs" />
        </div>
        <div className="con-bot">
          <span className="con-rot min-w-0 truncate">{job.stage || (queued ? 'Waiting' : 'Starting…')}</span>
          <span className="shrink-0"><b>{n(job.qualified)}</b> {leadsAfter(job)}{job.deadline_at ? ' so far' : ''}</span>
        </div>
        <div className="con-stats">
          <span><b>{n(job.discovered)}</b>found</span>
          <span><b>{n(job.crawled)}</b>sites checked</span>
          <span><b>{n(job.emails_found)}</b>with email</span>
          <span><b>{n(job.duplicates)}</b>already known</span>
        </div>
      </div>
    </div>
  );
}
