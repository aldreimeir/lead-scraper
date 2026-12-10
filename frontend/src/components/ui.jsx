import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { STATUS_TONE, label as statusLabel } from '../format.js';

const cx = (...a) => a.filter(Boolean).join(' ');
export { cx };

// ---------------------------------------------------------------------------
// Buttons & form controls
// ---------------------------------------------------------------------------
export function Button({ variant = 'secondary', size, loading, className, children, ...rest }) {
  return (
    <button
      type="button"
      className={cx('btn', `btn-${variant}`, size === 'sm' && 'btn-sm', className)}
      disabled={loading || rest.disabled}
      {...rest}
    >
      {loading && <Spinner className="h-3.5 w-3.5" />}
      {children}
    </button>
  );
}

export function Field({ label, hint, error, children, className, htmlFor }) {
  return (
    <div className={className}>
      {label && <label className="label" htmlFor={htmlFor}>{label}</label>}
      {children}
      {error ? <p className="mt-1 text-xs text-bad">{error}</p> : hint ? <p className="hint">{hint}</p> : null}
    </div>
  );
}

export function Input({ className, ...rest }) {
  return <input className={cx('input', className)} {...rest} />;
}

export function Textarea({ className, ...rest }) {
  return <textarea className={cx('input leading-relaxed', className)} {...rest} />;
}

export function Select({ className, children, ...rest }) {
  return (
    <select className={cx('input pr-8', className)} {...rest}>
      {children}
    </select>
  );
}

export function Toggle({ checked, onChange, label, hint, disabled, className }) {
  const id = useId();
  return (
    <div className={cx('flex items-start gap-3', className)}>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={Boolean(checked)}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          'relative mt-0.5 inline-flex h-5 w-9 shrink-0 rounded-full border transition disabled:opacity-50',
          checked ? 'border-ink bg-ink' : 'border-line-strong bg-paper-deep',
        )}
      >
        <span className={cx('absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-all', checked ? 'left-[18px]' : 'left-0.5')} />
      </button>
      {(label || hint) && (
        <label htmlFor={id} className="cursor-pointer select-none">
          {label && <span className="block text-sm font-medium text-ink">{label}</span>}
          {hint && <span className="mt-0.5 block text-xs leading-relaxed text-ink-muted">{hint}</span>}
        </label>
      )}
    </div>
  );
}

export function Chip({ active, onClick, children, title, disabled }) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        'rounded-full border px-3 py-1.5 text-[13px] transition disabled:cursor-not-allowed disabled:opacity-40',
        active ? 'border-ink bg-ink text-white' : 'border-line-strong bg-white text-ink-soft hover:border-ink-faint hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}

export function Checkbox({ checked, onChange, label, indeterminate, className }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = Boolean(indeterminate); }, [indeterminate]);
  return (
    <label className={cx('inline-flex cursor-pointer items-center gap-2', className)}>
      <input
        ref={ref}
        type="checkbox"
        checked={Boolean(checked)}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 rounded border-line-strong accent-[#151413]"
      />
      {label && <span className="text-sm">{label}</span>}
    </label>
  );
}

// ---------------------------------------------------------------------------
// Display
// ---------------------------------------------------------------------------
const TONES = {
  neutral: 'bg-paper-deep text-ink-soft border-line',
  good: 'bg-good-soft text-good border-good/20',
  warn: 'bg-warn-soft text-warn border-warn/20',
  bad: 'bg-bad-soft text-bad border-bad/20',
  info: 'bg-info-soft text-info border-info/20',
  gold: 'bg-gold-soft text-gold-dark border-gold-line',
  dark: 'bg-ink text-white border-ink',
};

export function Badge({ tone = 'neutral', children, className, title }) {
  return (
    <span title={title} className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium', TONES[tone], className)}>
      {children}
    </span>
  );
}

export function StatusBadge({ status, className }) {
  return <Badge tone={STATUS_TONE[status] || 'neutral'} className={className}>{statusLabel(status)}</Badge>;
}

export function Dot({ tone = 'neutral', pulse }) {
  const c = { neutral: 'bg-ink-faint', good: 'bg-good', warn: 'bg-warn', bad: 'bg-bad', info: 'bg-info', gold: 'bg-gold' }[tone];
  return <span className={cx('inline-block h-2 w-2 shrink-0 rounded-full', c, pulse && 'animate-soft-pulse')} />;
}

export function Spinner({ className }) {
  return (
    <svg className={cx('animate-spin', className || 'h-4 w-4')} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function Card({ title, subtitle, actions, children, className, bodyClassName, eyebrow }) {
  return (
    <section className={cx('card', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0">
            {eyebrow && <div className="eyebrow mb-1">{eyebrow}</div>}
            {title && <h2 className="text-[19px] leading-tight">{title}</h2>}
            {subtitle && <p className="mt-1 text-[13px] leading-relaxed text-ink-muted">{subtitle}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={cx('px-5 py-4', bodyClassName)}>{children}</div>
    </section>
  );
}

export function Stat({ label, value, sub, tone }) {
  return (
    <div className="card px-5 py-4">
      <div className="eyebrow">{label}</div>
      <div className={cx('mt-2 font-serif text-[30px] leading-none', tone === 'bad' ? 'text-bad' : tone === 'good' ? 'text-good' : 'text-ink')}>{value}</div>
      {sub && <div className="mt-2 text-xs text-ink-muted">{sub}</div>}
    </div>
  );
}

export function Progress({ value = 0, max = 100, tone = 'ink', className }) {
  const p = max ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const c = { ink: 'bg-ink', gold: 'bg-gold', good: 'bg-good', warn: 'bg-warn', bad: 'bg-bad' }[tone];
  return (
    <div className={cx('h-1.5 w-full overflow-hidden rounded-full bg-paper-deep', className)}>
      <div className={cx('h-full rounded-full transition-all duration-500', c)} style={{ width: `${p}%` }} />
    </div>
  );
}

export function Empty({ title, children, action, icon }) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      {icon && <div className="mb-4 text-gold">{icon}</div>}
      <h3 className="text-xl">{title}</h3>
      {children && <div className="mt-2 max-w-md text-sm leading-relaxed text-ink-muted">{children}</div>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Callout({ tone = 'info', title, children, className, action }) {
  const t = {
    info: 'border-info/25 bg-info-soft/60', warn: 'border-warn/30 bg-warn-soft/70', bad: 'border-bad/30 bg-bad-soft/70',
    good: 'border-good/25 bg-good-soft/70', gold: 'border-gold-line bg-gold-soft/70',
  }[tone];
  return (
    <div className={cx('rounded-lg border px-4 py-3 text-sm leading-relaxed', t, className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          {title && <div className="font-semibold text-ink">{title}</div>}
          {children && <div className={cx('text-ink-soft', title && 'mt-0.5')}>{children}</div>}
        </div>
        {action}
      </div>
    </div>
  );
}

export function ErrorNote({ error, onRetry }) {
  if (!error) return null;
  return (
    <Callout tone="bad" title="Couldn’t load this" action={onRetry && <Button size="sm" onClick={() => onRetry()}>Try again</Button>}>
      {error.message || String(error)}
    </Callout>
  );
}

export function Loading({ label = 'Loading…' }) {
  return (
    <div className="flex items-center gap-2 px-2 py-10 text-sm text-ink-muted">
      <Spinner /> {label}
    </div>
  );
}

export function Tabs({ tabs, value, onChange, className }) {
  return (
    <div className={cx('flex gap-1 overflow-x-auto border-b border-line scrollbar-thin', className)} role="tablist">
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={value === t.key}
          onClick={() => onChange(t.key)}
          className={cx(
            '-mb-px flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm transition',
            value === t.key ? 'border-ink font-medium text-ink' : 'border-transparent text-ink-muted hover:text-ink',
          )}
        >
          {t.label}
          {t.count != null && t.count > 0 && <span className="rounded-full bg-gold-soft px-1.5 text-[11px] font-semibold text-gold-dark">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function CopyField({ value, className }) {
  const [copied, setCopied] = useState(false);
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
    <div className={cx('flex items-stretch overflow-hidden rounded-md border border-line-strong bg-paper', className)}>
      <code className="min-w-0 flex-1 select-all overflow-x-auto whitespace-nowrap px-3 py-2 font-mono text-[12.5px] text-ink scrollbar-thin">{value}</code>
      <button type="button" onClick={copy} className="shrink-0 border-l border-line-strong bg-white px-3 text-[13px] font-medium text-ink-soft hover:bg-paper-deep">
        {copied ? 'Copied' : 'Copy'}
      </button>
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
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [open, onClose]);
}

export function Modal({ open, onClose, title, subtitle, children, footer, wide }) {
  useEscape(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-night/50 px-4 py-10 backdrop-blur-[2px]" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" className={cx('animate-in w-full rounded-xl bg-white shadow-pop', wide ? 'max-w-3xl' : 'max-w-lg')}>
        <div className="flex items-start justify-between gap-4 border-b border-line px-6 py-4">
          <div>
            <h2 className="text-xl">{title}</h2>
            {subtitle && <p className="mt-1 text-[13px] text-ink-muted">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-ink-muted hover:bg-paper-deep hover:text-ink" aria-label="Close">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>
        <div className="px-6 py-5">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-paper/50 px-6 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function Drawer({ open, onClose, title, subtitle, children, actions }) {
  useEscape(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-night/40" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="animate-slide flex h-full w-full max-w-2xl flex-col bg-paper shadow-pop">
        <div className="flex items-start justify-between gap-4 border-b border-line bg-white px-6 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-2xl">{title}</h2>
            {subtitle && <div className="mt-1 text-[13px] text-ink-muted">{subtitle}</div>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {actions}
            <button type="button" onClick={onClose} className="rounded p-1 text-ink-muted hover:bg-paper-deep hover:text-ink" aria-label="Close">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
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
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'bad' ? 7000 : 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed bottom-5 right-5 z-[60] flex w-[min(380px,calc(100vw-40px))] flex-col gap-2" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={cx('animate-in pointer-events-auto rounded-lg border bg-white px-4 py-3 text-sm shadow-pop', t.tone === 'bad' ? 'border-bad/30' : 'border-line')}>
            <div className="flex items-start gap-2.5">
              <span className="mt-1.5"><Dot tone={t.tone} /></span>
              <span className="leading-relaxed text-ink">{t.message}</span>
            </div>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

/** Runs an async action with a loading flag and a toast on error. */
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
