// The Reputation page's chart: Google's daily spam rate for the domain (a 2px line in the panel's ink,
// broken where Google has no number), dashed reference lines where careful mode starts, where sending
// pauses and at Google's limit, and the emails sent each day in a strip underneath on its own scale
// (never a second axis on the same plot). A crosshair and tooltip follow the pointer or the arrow
// keys; the table view holds the same numbers. Colours are the panel's own (see .viz in studio.css).
import { useEffect, useMemo, useRef, useState } from 'react';

/** 0.0008 → "0.08%". */
export function fmtRate(rate) {
  if (rate == null || !Number.isFinite(rate)) return '–';
  const p = rate * 100;
  let s = p >= 1 ? p.toFixed(1) : p.toFixed(2);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return `${s}%`;
}

/** "2026-12-10" → "Thu 10 Dec" (Google's dates are calendar days, not moments). */
export function dayLabel(date, { weekday = true } = {}) {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return String(date || '');
  return d.toLocaleDateString('en-AU', { ...(weekday ? { weekday: 'short' } : {}), day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** Where a spam rate sits against the brakes: ok | watch | near | over | critical. */
export function rateLevel(rate, t) {
  if (rate == null || !Number.isFinite(rate)) return 'none';
  if (rate >= t.never) return 'critical';
  if (rate >= t.limit) return 'over';
  if (rate >= t.pause) return 'near';
  if (rate >= t.careful) return 'watch';
  return 'ok';
}

export const LEVEL_LABEL = {
  ok: 'Healthy',
  watch: 'Careful-mode level',
  near: 'Pause level, close to 0.1%',
  over: 'Over Google’s 0.1% limit',
  critical: 'Over 0.3%',
  none: 'No number from Google',
};

const pctOf = (v) => (v == null ? null : `${Math.round(v * 1000) / 10}%`);

const PLOT_H = 196; // the spam-rate plot
const GAP = 30; // between the plot and the strip (holds the strip's title)
const STRIP_H = 44; // emails sent
const AXIS_H = 24; // date labels
const M = { top: 16, right: 14, left: 50 };

export function niceStep(max, target = 3) {
  const raw = max / target;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const f = raw / pow;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * pow;
}

/** A column with a rounded top (4px, less on thin columns), square at the baseline. */
export function column(x, w, top, base) {
  const r = Math.max(0, Math.min(4, w / 2, base - top));
  return `M${x},${base}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${base}Z`;
}

export default function SpamRateChart({ series, thresholds, view = 'chart' }) {
  const wrap = useRef(null);
  const [width, setWidth] = useState(720);
  const [active, setActive] = useState(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(300, Math.round(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [view]);

  const geo = useMemo(() => {
    const N = series.length;
    const left = M.left;
    const right = width - M.right;
    const band = (right - left) / Math.max(1, N);
    const x = (i) => left + band * (i + 0.5);
    const maxSpam = Math.max(0, ...series.map((d) => d.spam ?? 0));
    let yMax = Math.max(thresholds.limit * 1.25, maxSpam * 1.15);
    if (maxSpam >= thresholds.never * 0.8) yMax = Math.max(yMax, thresholds.never * 1.12);
    const step = niceStep(yMax);
    yMax = Math.ceil(yMax / step - 1e-9) * step;
    const ticks = [];
    for (let v = 0; v <= yMax + step / 1e6; v += step) ticks.push(Math.round(v / step) * step);
    const y = (v) => M.top + PLOT_H - (v / yMax) * PLOT_H;
    const stripTop = M.top + PLOT_H + GAP;
    const base = stripTop + STRIP_H;
    const maxSent = Math.max(0, ...series.map((d) => d.sent || 0));
    const barW = Math.max(1, Math.min(24, band - 2)); // a 2px gap between neighbouring columns
    // The line: one path, broken wherever Google has no number for a day.
    let d = '';
    const lone = [];
    series.forEach((p, i) => {
      if (p.spam == null) return;
      const prev = series[i - 1]?.spam != null;
      const next = series[i + 1]?.spam != null;
      d += `${prev ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.spam).toFixed(1)}`;
      if (!prev && !next) lone.push(i);
    });
    let last = -1;
    series.forEach((p, i) => { if (p.spam != null) last = i; });
    // Month starts along the bottom, clear of the first and last dates (which are always shown).
    const months = series.map((p, i) => ({ i, p })).filter(({ p, i }) => p.date.endsWith('-01') && x(i) > x(0) + 76 && x(i) < x(N - 1) - 72);
    const refs = [
      { v: thresholds.careful, label: 'Careful mode' },
      { v: thresholds.pause, label: 'Sending pauses' },
      { v: thresholds.limit, label: 'Google’s limit' },
      { v: thresholds.never, label: 'Never reach' },
    ].filter((r) => r.v <= yMax);
    // Each reference line is named just above it, at whichever end of the chart keeps the name off the data
    // (the left, older end first). Names on the same end are kept at least 12px apart.
    const pts = [];
    series.forEach((p, i) => {
      if (p.spam == null) return;
      const px = x(i);
      const py = y(p.spam);
      pts.push([px, py]);
      const q = series[i + 1];
      if (q?.spam == null) return;
      const qx = x(i + 1);
      const qy = y(q.spam);
      const n = Math.ceil(Math.hypot(qx - px, qy - py) / 3);
      for (let k = 1; k < n; k += 1) pts.push([px + ((qx - px) * k) / n, py + ((qy - py) * k) / n]);
    });
    const clear = (x0, x1, y0, y1) => !pts.some(([px, py]) => px >= x0 - 6 && px <= x1 + 6 && py >= y0 - 6 && py <= y1 + 6);
    const labels = refs.map((r) => {
      const text = `${r.label} ${fmtRate(r.v)}`;
      const w = text.length * 6.2;
      const at = y(r.v) - 5;
      const side = clear(left + 6, left + 6 + w, at - 10, at + 2) || !clear(right - 6 - w, right - 6, at - 10, at + 2) ? 'left' : 'right';
      return { ...r, text, side, at };
    });
    for (const side of ['left', 'right']) {
      let prev = -Infinity;
      labels.filter((l) => l.side === side).sort((a, b) => a.at - b.at).forEach((l) => {
        l.at = Math.max(l.at, prev + 12);
        prev = l.at;
      });
    }
    return { N, left, right, band, x, y, yMax, ticks, stripTop, base, maxSent, barW, d, lone, last, months, refs, labels, height: base + AXIS_H };
  }, [series, thresholds, width]);

  const rows = useMemo(() => series.filter((p) => p.spam != null || p.sent > 0).slice().reverse(), [series]);
  const hasData = geo.last >= 0;

  if (view === 'table') {
    return (
      <div className="well table-scroll viz-table">
        <table>
          <caption className="sr-only">Google’s daily spam rate and the emails sent each day</caption>
          <thead>
            <tr><th>Day</th><th className="!text-right">Spam rate</th><th>Against the brakes</th><th className="!text-right">SPF</th><th className="!text-right">DKIM</th><th className="!text-right">DMARC</th><th className="!text-right">Emails sent</th></tr>
          </thead>
          <tbody>
            {rows.length ? rows.map((p) => {
              const level = rateLevel(p.spam, thresholds);
              return (
                <tr key={p.date}>
                  <td className="whitespace-nowrap">{dayLabel(p.date)}</td>
                  <td className="num !text-right text-cream-100">{fmtRate(p.spam)}</td>
                  <td className="whitespace-nowrap text-cream-300">{p.spam == null ? 'No number from Google' : LEVEL_LABEL[level]}</td>
                  <td className="num !text-right">{pctOf(p.spf) || '–'}</td>
                  <td className="num !text-right">{pctOf(p.dkim) || '–'}</td>
                  <td className="num !text-right">{pctOf(p.dmarc) || '–'}</td>
                  <td className="num !text-right">{p.sent}</td>
                </tr>
              );
            }) : (
              <tr><td colSpan={7} className="text-cream-500">Nothing yet: no numbers from Google and no emails sent in the last {series.length} days.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    );
  }

  const { x, y } = geo;
  const at = active != null ? series[active] : null;
  const pick = (clientX) => {
    const box = wrap.current?.getBoundingClientRect();
    if (!box) return;
    const i = Math.floor((clientX - box.left - geo.left) / geo.band);
    setActive(Math.max(0, Math.min(geo.N - 1, i)));
  };
  const onKey = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    setActive((cur) => {
      const start = cur ?? (geo.last >= 0 ? geo.last : geo.N - 1);
      if (e.key === 'Home') return 0;
      if (e.key === 'End') return geo.N - 1;
      return Math.max(0, Math.min(geo.N - 1, start + (e.key === 'ArrowLeft' ? -1 : 1)));
    });
  };
  const tipLeft = at ? (x(active) > geo.right - 210 ? x(active) - 14 - 196 : x(active) + 14) : 0;
  const level = at ? rateLevel(at.spam, thresholds) : 'none';

  return (
    <div
      ref={wrap}
      className="viz well relative outline-none"
      tabIndex={0}
      role="group"
      aria-label={`Spam rate for the last ${series.length} days. Use the left and right arrow keys to read each day, or switch to the table.`}
      onPointerMove={(e) => pick(e.clientX)}
      onPointerDown={(e) => pick(e.clientX)}
      onPointerLeave={() => setActive(null)}
      onFocus={() => setActive((cur) => cur ?? (geo.last >= 0 ? geo.last : geo.N - 1))}
      onBlur={() => setActive(null)}
      onKeyDown={onKey}
    >
      <svg width={width} height={geo.height} viewBox={`0 0 ${width} ${geo.height}`} className="block" aria-hidden="true">
        {/* Gridlines (hairline, solid) and the y-axis numbers; not where a reference line already sits. */}
        {geo.ticks.map((t) => (
          <g key={t}>
            {t > 0 && !geo.refs.some((r) => Math.abs(r.v - t) < 1e-9) && (
              <line className="viz-grid" x1={geo.left} x2={geo.right} y1={y(t)} y2={y(t)} />
            )}
            <text className="viz-tick" x={geo.left - 8} y={y(t)} dy="0.32em" textAnchor="end">{fmtRate(t)}</text>
          </g>
        ))}
        <line className="viz-axis" x1={geo.left} x2={geo.right} y1={y(0)} y2={y(0)} />

        {/* Reference lines: dashed, secondary ink; their names are drawn after the data, below. */}
        {geo.refs.map((r) => (
          <line key={r.label} className="viz-ref" x1={geo.left} x2={geo.right} y1={y(r.v)} y2={y(r.v)} />
        ))}

        {!hasData && (
          <text className="viz-empty" x={(geo.left + geo.right) / 2} y={(y(0) + y(thresholds.careful)) / 2} dy="0.32em" textAnchor="middle">No numbers from Google yet</text>
        )}

        {/* The spam rate. */}
        {geo.d && <path className="viz-line" d={geo.d} />}
        {geo.lone.filter((i) => i !== geo.last).map((i) => (
          <circle key={i} className="viz-dot" cx={x(i)} cy={y(series[i].spam)} r={4} />
        ))}
        {/* Days at or over the careful level get a status marker (the tooltip and table say which level). */}
        {series.map((p, i) => {
          const lv = rateLevel(p.spam, thresholds);
          if (lv === 'none' || lv === 'ok') return null;
          return <circle key={`s${p.date}`} className={lv === 'watch' ? 'viz-dot warn' : 'viz-dot bad'} cx={x(i)} cy={y(p.spam)} r={4.5} />;
        })}
        {geo.last >= 0 && rateLevel(series[geo.last].spam, thresholds) === 'ok' && (
          <circle className="viz-dot" cx={x(geo.last)} cy={y(series[geo.last].spam)} r={4.5} />
        )}

        {/* The reference lines' names, over the data (with a halo) only if neither end of the chart is clear. */}
        {geo.labels.map((l) => (
          <text key={l.label} className="viz-ref-label" x={l.side === 'left' ? geo.left + 6 : geo.right - 6} y={l.at} textAnchor={l.side === 'left' ? 'start' : 'end'}>{l.text}</text>
        ))}

        {/* Emails sent each day: its own small chart on its own scale. */}
        <text className="viz-strip-title" x={geo.left} y={geo.stripTop - 10}>Emails sent each day</text>
        {geo.maxSent > 0 && <text className="viz-tick" x={geo.left - 8} y={geo.stripTop} dy="0.32em" textAnchor="end">{geo.maxSent}</text>}
        <text className="viz-tick" x={geo.left - 8} y={geo.base} dy="0.32em" textAnchor="end">0</text>
        {series.map((p, i) => (p.sent > 0 ? (
          <path
            key={`b${p.date}`}
            className={i === active ? 'viz-bar on' : 'viz-bar'}
            d={column(x(i) - geo.barW / 2, geo.barW, geo.base - Math.max(2, (p.sent / geo.maxSent) * STRIP_H), geo.base)}
          />
        ) : null))}
        <line className="viz-axis" x1={geo.left} x2={geo.right} y1={geo.base} y2={geo.base} />

        {/* Dates. */}
        {geo.months.map(({ i, p }) => (
          <text key={p.date} className="viz-tick" x={x(i)} y={geo.base + 16} textAnchor="middle">{dayLabel(p.date, { weekday: false })}</text>
        ))}
        <text className="viz-tick" x={x(0)} y={geo.base + 16} textAnchor="start">{dayLabel(series[0]?.date, { weekday: false })}</text>
        <text className="viz-tick" x={x(geo.N - 1)} y={geo.base + 16} textAnchor="end">{dayLabel(series[geo.N - 1]?.date, { weekday: false })}</text>

        {/* Crosshair: snaps to the day under the pointer. */}
        {at && (
          <g>
            <line className="viz-cross" x1={x(active)} x2={x(active)} y1={M.top} y2={geo.base} />
            {at.spam != null && <circle className="viz-dot hover" cx={x(active)} cy={y(at.spam)} r={5} />}
          </g>
        )}
      </svg>

      <div className={at ? 'viz-tip' : 'viz-tip hidden'} style={{ left: tipLeft, top: M.top + 4 }} role="status" aria-live="polite">
        {at && (
          <>
            <div className="viz-tip-date">{dayLabel(at.date)}</div>
            <div className="viz-tip-row">
              <span className="key line" />
              {at.spam != null ? <><b>{fmtRate(at.spam)}</b><span>spam rate</span></> : <span>No number from Google</span>}
            </div>
            {at.spam != null && level !== 'ok' && <div className="viz-tip-note">{LEVEL_LABEL[level]}</div>}
            {(at.spf != null || at.dkim != null || at.dmarc != null) && (
              <div className="viz-tip-note">SPF {pctOf(at.spf) || '–'} · DKIM {pctOf(at.dkim) || '–'} · DMARC {pctOf(at.dmarc) || '–'} passed</div>
            )}
            <div className="viz-tip-row">
              <span className="key bar" />
              <b>{at.sent}</b><span>{at.sent === 1 ? 'email sent' : 'emails sent'}</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
