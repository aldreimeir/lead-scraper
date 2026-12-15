// The Admin page's weekly charts: one small column chart per measure (leads found, emails sent, replies,
// calls booked), each on its own scale, since a few calls would vanish next to hundreds of leads on one
// axis. Twelve weeks, Monday to Sunday in Sydney: this week in the panel's ink, earlier weeks in grey.
// Each chart answers the pointer and the arrow keys with the week's number; the table view holds them all.
import { useEffect, useMemo, useRef, useState } from 'react';
import { column, niceStep } from './SpamRateChart.jsx';
import { n } from '../format.js';

export const WEEKLY_MEASURES = [
  { key: 'found', label: 'Leads found', one: 'lead found', many: 'leads found' },
  { key: 'sent', label: 'Emails sent', one: 'email sent', many: 'emails sent' },
  { key: 'replies', label: 'Replies', one: 'reply', many: 'replies' },
  { key: 'booked', label: 'Calls booked', one: 'call booked', many: 'calls booked' },
];

/** "2026-12-07" (a Monday) → "7 Dec". */
export function weekLabel(week) {
  const d = new Date(`${week}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return String(week || '');
  return d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

const PLOT_H = 92;
const M = { top: 10, right: 6, left: 30, bottom: 22 };

function MiniColumns({ measure, weeks }) {
  const wrap = useRef(null);
  const [width, setWidth] = useState(280);
  const [active, setActive] = useState(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(200, Math.round(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const geo = useMemo(() => {
    const N = weeks.length;
    const left = M.left;
    const right = width - M.right;
    const band = (right - left) / Math.max(1, N);
    const values = weeks.map((w) => Number(w[measure.key]) || 0);
    const max = Math.max(0, ...values);
    const step = max > 0 ? Math.max(1, niceStep(max, 3)) : 1;
    const yMax = max > 0 ? Math.ceil(max / step) * step : 1;
    const ticks = [];
    for (let v = step; v <= yMax; v += step) ticks.push(v);
    const base = M.top + PLOT_H;
    const y = (v) => base - (v / yMax) * PLOT_H;
    // Thin columns that leave air in each week's slot (at most 24px), rounded at the top only.
    const barW = Math.max(2, Math.min(24, band * 0.6));
    return { N, left, right, band, values, max, ticks, base, y, barW, height: base + M.bottom };
  }, [weeks, width, measure.key]);

  const x = (i) => geo.left + geo.band * (i + 0.5);
  const last = geo.N - 1;
  const at = active != null ? weeks[active] : null;
  const pick = (clientX) => {
    const box = wrap.current?.getBoundingClientRect();
    if (!box) return;
    const i = Math.floor((clientX - box.left - geo.left) / geo.band);
    setActive(i >= 0 && i < geo.N ? i : null);
  };
  const onKey = (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    setActive((cur) => {
      if (e.key === 'Home') return 0;
      if (e.key === 'End') return last;
      return Math.max(0, Math.min(last, (cur ?? last) + (e.key === 'ArrowLeft' ? -1 : 1)));
    });
  };
  const thisWeek = geo.values[last] || 0;
  const tipW = 168;
  const tipLeft = active != null ? Math.max(0, Math.min(width - tipW, x(active) - tipW / 2)) : 0;
  const value = at ? Number(at[measure.key]) || 0 : 0;

  return (
    <div className="min-w-0">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <span className="cap">{measure.label}</span>
        <span className="text-[12px] text-cream-500"><span className="num text-cream-100">{n(thisWeek)}</span> this week</span>
      </div>
      <div
        ref={wrap}
        className="viz relative outline-none"
        tabIndex={0}
        role="group"
        aria-label={`${measure.label} each week for the last ${geo.N} weeks: ${n(thisWeek)} this week. Use the left and right arrow keys to read each week, or switch to the table.`}
        onPointerMove={(e) => pick(e.clientX)}
        onPointerDown={(e) => pick(e.clientX)}
        onPointerLeave={() => setActive(null)}
        onFocus={() => setActive((cur) => cur ?? last)}
        onBlur={() => setActive(null)}
        onKeyDown={onKey}
      >
        <svg width={width} height={geo.height} viewBox={`0 0 ${width} ${geo.height}`} className="block" aria-hidden="true">
          {geo.ticks.map((t) => (
            <g key={t}>
              <line className="viz-grid" x1={geo.left} x2={geo.right} y1={geo.y(t)} y2={geo.y(t)} />
              <text className="viz-tick" x={geo.left - 6} y={geo.y(t)} dy="0.32em" textAnchor="end">{n(t)}</text>
            </g>
          ))}
          <text className="viz-tick" x={geo.left - 6} y={geo.base} dy="0.32em" textAnchor="end">0</text>
          {geo.values.map((v, i) => (v > 0 ? (
            <path
              key={weeks[i].week}
              className={`viz-bar${i === last ? ' on' : ''}${i === active ? ' lift' : ''}`}
              d={column(x(i) - geo.barW / 2, geo.barW, Math.min(geo.base - 2, geo.y(v)), geo.base)}
            />
          ) : null))}
          {active != null && geo.values[active] === 0 && (
            <line className="viz-cross" x1={x(active)} x2={x(active)} y1={M.top} y2={geo.base} />
          )}
          <line className="viz-axis" x1={geo.left} x2={geo.right} y1={geo.base} y2={geo.base} />
          <text className="viz-tick" x={x(0) - geo.barW / 2} y={geo.base + 15} textAnchor="start">{weekLabel(weeks[0]?.week)}</text>
          <text className="viz-tick" x={x(last) + geo.barW / 2} y={geo.base + 15} textAnchor="end">This week</text>
        </svg>
        <div className={at ? 'viz-tip' : 'viz-tip hidden'} style={{ left: tipLeft, top: -6, width: tipW, transform: 'translateY(-100%)' }} role="status" aria-live="polite">
          {at && (
            <>
              <div className="viz-tip-date">{active === last ? 'This week so far' : `Week of ${weekLabel(at.week)}`}</div>
              <div className="viz-tip-row"><span className="key bar" /><b>{n(value)}</b><span>{value === 1 ? measure.one : measure.many}</span></div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** The four small charts side by side, or the same numbers as a table. */
export default function WeeklyCharts({ weeks, view = 'chart' }) {
  if (view === 'table') {
    return (
      <div className="well overflow-x-auto">
        <table className="viz-table w-full">
          <caption className="sr-only">Leads found, emails sent, replies and calls booked each week</caption>
          <thead>
            <tr>
              <th scope="col" className="text-left">Week of</th>
              {WEEKLY_MEASURES.map((m) => <th key={m.key} scope="col" className="text-right">{m.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {[...weeks].reverse().map((w, i) => (
              <tr key={w.week}>
                <td>{weekLabel(w.week)}{i === 0 ? ' (this week)' : ''}</td>
                {WEEKLY_MEASURES.map((m) => <td key={m.key} className="num text-right">{n(w[m.key])}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <div className="grid gap-x-8 gap-y-7 sm:grid-cols-2">
      {WEEKLY_MEASURES.map((m) => <MiniColumns key={m.key} measure={m} weeks={weeks} />)}
    </div>
  );
}
