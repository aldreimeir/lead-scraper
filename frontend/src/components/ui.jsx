import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { STATUS_TONE, label as statusLabel } from '../format.js';

// Building blocks in the flat humanstudios.co style (classes live in instrument.css and studio.css).
const cx = (...a) => a.filter(Boolean).join(' ');
export { cx };

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------
function readPref(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writePref(key, value) {
  try { localStorage.setItem(key, value); } catch { /* private mode */ }
}

/** DARK / LITE theme, saved in this browser. */
function useThemePref() {
  const [theme, setTheme] = useState(() => (readPref('hs-theme') === 'light' ? 'light' : 'dark'));
  useEffect(() => {
    if (theme === 'light') document.documentElement.setAttribute('data-theme', 'light');
    else document.documentElement.removeAttribute('data-theme');
    writePref('hs-theme', theme);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#ffffff' : '#000000');
  }, [theme]);
  return [theme, setTheme];
}

/** Turns the panel's fades and slides off, saved in this browser. */
export function useReducedMotion() {
  const [reduce, setReduce] = useState(() => readPref('hs-reduce-motion') === '1');
  useEffect(() => {
    if (reduce) document.documentElement.setAttribute('data-reduce-motion', '1');
    else document.documentElement.removeAttribute('data-reduce-motion');
    writePref('hs-reduce-motion', reduce ? '1' : '0');
  }, [reduce]);
  return [reduce, setReduce];
}

const ThemeCtx = createContext(null);
export function ThemeProvider({ children }) {
  const value = useThemePref();
  return <ThemeCtx.Provider value={value}>{children}</ThemeCtx.Provider>;
}
export const useTheme = () => useContext(ThemeCtx) || ['dark', () => {}];

export function ThemeSwitch() {
  const [theme, setTheme] = useTheme();
  const dark = theme !== 'light';
  return (
    <div className="theme-toggle-wrap">
      <span className="tmode">{dark ? 'Dark' : 'Lite'}</span>
      <button
        type="button"
        role="switch"
        aria-checked={dark}
        aria-label="Dark theme"
        className={cx('switch', dark && 'on')}
        onClick={() => setTheme(dark ? 'light' : 'dark')}
      >
        <span className="knob" />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Buttons & form controls
// ---------------------------------------------------------------------------
const VARIANT = {
  primary: 'btn-teal', gold: 'btn-teal', secondary: 'btn', ghost: 'btn-ghost', danger: 'btn-danger', warn: 'btn-warn',
  key: 'kbtn', keylit: 'kbtn lit-key',
};

/** primary = black square (white on DARK); secondary = outlined; key / keylit = small row buttons, outlined / filled. */
export function Button({ variant = 'secondary', size, loading, className, children, ...rest }) {
  const isKey = variant === 'key' || variant === 'keylit';
  return (
    <button
      type="button"
      className={cx(VARIANT[variant] || 'btn', !isKey && size === 'sm' && 'btn-sm', variant === 'danger' && size !== 'sm' && 'btn-lg', className)}
      disabled={loading || rest.disabled}
      {...rest}
    >
      {loading && <Spinner />}
      {children}
    </button>
  );
}

// A Field's label names the controls inside it (aria-labelledby) and its hint or error describes them, so a screen
// reader reads "Daily limit, 40, The most emails in a day…" instead of an unnamed box. A control that has a name of
// its own (aria-label, aria-labelledby) keeps it.
const FieldCtx = createContext(null);

/** Props that tie a control to the Field around it; spread them before the control's own props. */
export function useFieldControl(props = {}) {
  const field = useContext(FieldCtx);
  if (!field) return {};
  const tie = {};
  if (field.labelId && !props['aria-label'] && !props['aria-labelledby']) tie['aria-labelledby'] = field.labelId;
  if (field.noteId && !props['aria-describedby']) tie['aria-describedby'] = field.noteId;
  if (field.invalid && props['aria-invalid'] === undefined) tie['aria-invalid'] = true;
  return tie;
}

export function Field({ label, hint, error, children, className, htmlFor }) {
  const uid = useId();
  const labelId = label ? `${uid}label` : undefined;
  const noteId = error || hint ? `${uid}note` : undefined;
  const ctx = useMemo(() => ({ labelId, noteId, invalid: Boolean(error) }), [labelId, noteId, error]);
  // Without htmlFor, clicking the label puts the cursor in the first control, as a linked label would.
  const focusFirst = htmlFor ? undefined : (e) => e.currentTarget.parentElement?.querySelector('input:not([type=hidden]), select, textarea')?.focus();
  return (
    <FieldCtx.Provider value={ctx}>
      <div className={className}>
        {label && <label id={labelId} className="flabel" htmlFor={htmlFor} onClick={focusFirst}>{label}</label>}
        {children}
        {error ? <p id={noteId} className="ferr">{error}</p> : hint ? <p id={noteId} className="fhint">{hint}</p> : null}
      </div>
    </FieldCtx.Provider>
  );
}

const sized = (className) => (/(^|\s)(w-|max-w-|flex-1|min-w-)/.test(className || '') ? className : cx('w-full', className));

export function Input({ className, ...rest }) {
  return <input className={sized(className)} {...useFieldControl(rest)} {...rest} />;
}

export function Textarea({ className, ...rest }) {
  return <textarea className={sized(className)} {...useFieldControl(rest)} {...rest} />;
}

export function Select({ className, children, ...rest }) {
  return <select className={sized(className)} {...useFieldControl(rest)} {...rest}>{children}</select>;
}

/** Hardware fader. */
export function Range({ value, min = 0, max = 100, step = 1, onChange, className, ...rest }) {
  const fill = max > min ? ((Number(value) - min) / (max - min)) * 100 : 0;
  const tie = useFieldControl(rest);
  return (
    <input
      {...tie}
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className={className}
      style={{ '--fill': `${Math.max(2, Math.min(100, fill))}%` }}
      {...rest}
    />
  );
}

/** Panel-mounted switch with a label, for settings rows. */
export function Toggle({ checked, onChange, label, hint, disabled, className }) {
  const id = useId();
  return (
    <div className={cx('switch-row', disabled && 'disabled', className)}>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={Boolean(checked)}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx('switch', checked && 'on')}
      >
        <span className="knob" />
      </button>
      {(label || hint) && (
        <label htmlFor={id} className="min-w-0 cursor-[inherit] select-none">
          {label && <span className="block text-[13.5px] font-semibold text-cream-100">{label}</span>}
          {hint && <span className="sub mt-0.5 block">{hint}</span>}
        </label>
      )}
    </div>
  );
}

/** On/off pill with a small dot, for picking sectors, areas and sources. */
export function Chip({ active, onClick, children, title, disabled, className }) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      aria-pressed={Boolean(active)}
      onClick={onClick}
      className={cx('pill', active && 'active', className)}
    >
      <span className="pill-led" />
      {children}
    </button>
  );
}

/** Recessed segmented selector (Desktop / Mobile, Plain / Designed, Email 1 / Follow-up 1 …). */
export function Segmented({ options, value, onChange, className, block }) {
  return (
    <div className={cx('src-tray', block && 'block', className)} role="tablist">
      {options.map(([key, text, icon]) => (
        <button
          key={key}
          type="button"
          role="tab"
          aria-selected={value === key}
          onClick={() => onChange(key)}
          className={cx('src-btn', value === key && 'active')}
        >
          {icon}{text}
        </button>
      ))}
    </div>
  );
}

/** A tick box; with no visible label, give it a name for screen readers with aria-label (e.g. "Select Aesop"). */
export function Checkbox({ checked, onChange, label, indeterminate, className, title, 'aria-label': ariaLabel }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = Boolean(indeterminate); }, [indeterminate]);
  return (
    <label className={cx('inline-flex cursor-pointer items-center gap-2', className)} title={title}>
      <input ref={ref} type="checkbox" checked={Boolean(checked)} onChange={(e) => onChange(e.target.checked)} aria-label={label ? undefined : ariaLabel || title} />
      {label && <span className="text-[13px] text-cream-300">{label}</span>}
    </label>
  );
}

// ---------------------------------------------------------------------------
// Display
// ---------------------------------------------------------------------------
const TAG = {
  neutral: 'tag-gray', good: 'tag-green', warn: 'tag-yellow', bad: 'tag-red', info: 'tag-blue', gold: 'tag-teal', brand: 'tag-teal', signal: 'tag-teal',
};

export function Badge({ tone = 'neutral', children, className, title }) {
  return <span title={title} className={cx('tag', TAG[tone] || TAG.neutral, className)}>{children}</span>;
}

export function StatusBadge({ status, className }) {
  return <Badge tone={STATUS_TONE[status] || 'neutral'} className={className}>{statusLabel(status)}</Badge>;
}

const LED = { done: 'done', good: 'done', run: 'run', brand: 'run', gold: 'run', queue: 'queue', info: 'queue', err: 'err', bad: 'err', warn: 'warn' };

/** Status dot: done (sage), run (ink), queue (grey), warn, err, idle (empty). */
export function Led({ tone = 'idle', small, className, title }) {
  return <span title={title} className={cx('led', LED[tone], small && 'sm', className)} />;
}

/** Kept for older call sites: a small status dot. */
export function Dot({ tone = 'neutral', className }) {
  return <Led tone={tone} small className={className} />;
}

/** Lamp with an uppercase label (job and campaign states). */
export function Status({ tone = 'idle', children, className }) {
  const cls = { done: 'done', good: 'done', run: 'run', queue: 'queue', err: 'err', bad: 'err', warn: 'warn' }[tone] || 'idle';
  return (
    <span className={cx('status', cls, className)}>
      <Led tone={tone} />
      <span className="label">{children}</span>
    </span>
  );
}

export function Spinner({ className }) {
  return <span className={cx('spin', className)} aria-hidden="true" />;
}

/** Brushed-metal panel with an optional header and footer. */
export function Card({ title, subtitle, actions, children, className, bodyClassName, eyebrow, icon, footer, id }) {
  return (
    <section id={id} className={cx('glass', className)}>
      {(title || actions || eyebrow) && (
        <header className="panel-head">
          <div className="flex min-w-0 items-start gap-3">
            {icon && <div className="panel-icon">{icon}</div>}
            <div className="min-w-0">
              {eyebrow && <div className="cap mb-1">{eyebrow}</div>}
              {title && <h3 className="panel-title">{title}</h3>}
              {subtitle && <p className="panel-sub">{subtitle}</p>}
            </div>
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={cx('panel-body', bodyClassName)}>{children}</div>
      {footer && <div className="panel-foot">{footer}</div>}
    </section>
  );
}

/** Sparkline of daily values: real data only, a flat line when there's nothing yet. */
export function Sparkline({ data = [], height = 34, className }) {
  const width = 200;
  if (!data.length || data.every((v) => !v)) {
    return (
      <svg className={cx('spark', className)} height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
        <line className="flat" x1="0" x2={width} y1={height - 2} y2={height - 2} strokeWidth="1" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
      </svg>
    );
  }
  const max = Math.max(...data, 1);
  const step = width / Math.max(data.length - 1, 1);
  const pts = data.map((v, i) => [i * step, height - (v / max) * (height - 6) - 3]);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  return (
    <svg className={cx('spark', className)} height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <path className="area" d={`${d} L${width},${height} L0,${height} Z`} />
      <path className="line" d={d} fill="none" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Stat tile: small label, big number, optional note and sparkline. */
export function Stat({ label, value, sub, tone, series, chip, className }) {
  return (
    <div className={cx('stat-card', className)}>
      <div className="flex items-start justify-between gap-2">
        <div className="stat-l truncate">{label}</div>
        {chip}
      </div>
      <div className={cx('stat-n num', tone)}>{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
      {series && <Sparkline data={series} />}
    </div>
  );
}

/** Recessed readout (smaller than Stat). */
export function MiniStat({ label, value, sub, tone }) {
  return (
    <div className="readout min-w-0">
      <div className="stat-l mb-2 mt-0 truncate">{label}</div>
      <div className={cx('stat-n num truncate', tone)}>{value}</div>
      {sub && <div className="mt-1 truncate text-[11px] text-cream-500">{sub}</div>}
    </div>
  );
}

/** Flat progress bar: ink fill on a grey track. */
export function Progress({ value = 0, max = 100, tone, className, size = 'sm' }) {
  const p = max ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const fill = tone === 'bad' ? { background: 'var(--red)' }
    : tone === 'neutral' || tone === 'ink' ? { background: 'var(--cream-500)' } : undefined;
  return (
    <div className={cx('usage-bar', size === 'lg' && 'lg', className)}>
      <div className="usage-fill" style={{ width: `${p}%`, ...fill }} />
    </div>
  );
}

export function Empty({ title, children, action, icon }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon">{icon}</div>}
      <h3>{title}</h3>
      {children && <div className="sub">{children}</div>}
      {action && <div className="mt-5 flex justify-center">{action}</div>}
    </div>
  );
}

export function Callout({ tone = 'info', title, children, className, action }) {
  const cls = { info: 'note-info', warn: 'note-warn', bad: 'note-bad', good: 'note-good', gold: 'note-signal', brand: 'note-signal', signal: 'note-signal' }[tone] || 'note-info';
  return (
    <div className={cx('note', cls, className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          {title && <div className="note-title">{title}</div>}
          {children && <div>{children}</div>}
        </div>
        {action}
      </div>
    </div>
  );
}

export function ErrorNote({ error, onRetry }) {
  if (!error) return null;
  return (
    <Callout tone="bad" className="mb-4" title="Couldn’t load this" action={onRetry && <Button size="sm" onClick={() => onRetry()}>Try again</Button>}>
      {error.message || String(error)}
    </Callout>
  );
}

export function Loading({ label = 'Loading…' }) {
  return (
    <div className="flex items-center gap-3 px-1 py-10 text-[13px] text-cream-500">
      <Spinner /> {label}
    </div>
  );
}

/** Tab row; the open tab is filled. */
export function Tabs({ tabs, value, onChange, className }) {
  return (
    <div className={cx('src-tabs', className)} role="tablist">
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={value === t.key}
          onClick={() => onChange(t.key)}
          className={cx('src-tab', value === t.key && 'active')}
        >
          {t.icon}
          {t.label}
          {t.count != null && t.count > 0 && <span className="count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

/**
 * Props for a box that scrolls by itself (a long snippet, an email preview, a log): while its content doesn't fit,
 * it's a Tab stop the arrow keys scroll, named for screen readers. Spread onto the scrolling element.
 */
export function useScrollRegion(label) {
  const [el, setEl] = useState(null); // a callback ref: the box may appear after a loading state
  const [scrolls, setScrolls] = useState(false);
  const check = useCallback(() => {
    if (el) setScrolls(el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
  }, [el]);
  useEffect(check); // content changes (a new log line) come with a render
  useEffect(() => {
    if (!el || typeof ResizeObserver !== 'function') return undefined;
    const ro = new ResizeObserver(check); // and so do changes of screen size
    ro.observe(el);
    return () => ro.disconnect();
  }, [el, check]);
  return scrolls ? { ref: setEl, tabIndex: 0, role: 'region', 'aria-label': label, 'data-scroll-region': '' } : { ref: setEl };
}

export function CopyField({ value, className, multiline }) {
  const [copied, setCopied] = useState(false);
  const scroll = useScrollRegion('Text to copy');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = value;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  return (
    <div className={cx('copy-field', multiline && 'multiline', className)}>
      <code {...scroll}>{value}</code>
      <button type="button" onClick={copy} className={cx('kbtn', copied && 'lit-key')}>{copied ? 'Copied' : 'Copy'}</button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Overlays
// ---------------------------------------------------------------------------
function useEscape(open, onClose) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
}

const CloseIcon = ({ size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
);

export function Modal({ open, onClose, title, subtitle, children, footer, wide }) {
  useEscape(open, onClose);
  if (!open) return null;
  return (
    <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} className={cx('modal tab-view', wide && 'wide')}>
        <div className="modal-head">
          <div className="min-w-0">
            <h3>{title}</h3>
            {subtitle && <p className="sub mt-1">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} className="icon-btn -mr-2 -mt-1 shrink-0" aria-label="Close"><CloseIcon /></button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Drawer({ open, onClose, title, subtitle, children, actions }) {
  useEscape(open, onClose);
  if (!open) return null;
  return (
    <div className="drawer-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}>
        <div className="drawer-head">
          <div className="min-w-0">
            <h2 className="truncate">{title}</h2>
            {subtitle && <div className="mt-1 text-[13px] text-cream-500">{subtitle}</div>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {actions}
            <button type="button" onClick={onClose} className="icon-btn" aria-label="Close"><CloseIcon size={20} /></button>
          </div>
        </div>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------
const ToastCtx = createContext(() => {});

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const push = useCallback((message, tone = 'good') => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t, { id, message, tone }]);
    // Long enough to read: a longer message stays up longer (up to 12 seconds).
    const ms = Math.min(12000, Math.max(tone === 'bad' ? 7000 : 4000, String(message).length * 60));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ms);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            <Led tone={t.tone === 'bad' ? 'err' : t.tone === 'warn' ? 'warn' : 'done'} small />
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

/** Runs an async action with a busy flag and a toast on error. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const run = useCallback(async (key, fn, { success } = {}) => {
    setBusy(key);
    try {
      const out = await fn();
      if (success) toast(typeof success === 'function' ? success(out) : success);
      return out;
    } catch (err) {
      toast(err.message || 'Something went wrong.', 'bad');
      return undefined;
    } finally {
      setBusy(null);
    }
  }, [toast]);
  return [busy, run];
}

export function ConfirmButton({ onConfirm, children, confirmText = 'Are you sure?', variant = 'danger', ...rest }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return undefined;
    const t = setTimeout(() => setAsking(false), 4000);
    return () => clearTimeout(t);
  }, [asking]);
  return (
    <Button variant={asking ? 'danger' : variant === 'danger' ? 'secondary' : variant} {...rest} onClick={() => (asking ? (setAsking(false), onConfirm()) : setAsking(true))}>
      {asking ? confirmText : children}
    </Button>
  );
}
