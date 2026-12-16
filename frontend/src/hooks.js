import { useCallback, useEffect, useRef, useState } from 'react';
import { get } from './api.js';

export const APP_TITLE = 'Human Studios Outreach';

/** The browser tab's title for this page ("Leads · Human Studios Outreach"): tabs, history and screen readers say where you are. */
export function usePageTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} · ${APP_TITLE}` : APP_TITLE;
  }, [title]);
}

/** Loads `path` (re-loads when it changes). Returns { data, error, loading, reload, setData }. */
export function useApi(path, { enabled = true, timeout } = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: Boolean(path && enabled) });
  const seq = useRef(0);
  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!path || !enabled) return null;
    const id = ++seq.current;
    if (!quiet) setState((s) => ({ ...s, loading: true }));
    try {
      const data = await get(path, timeout ? { timeout } : undefined);
      if (id === seq.current) setState({ data, error: null, loading: false });
      return data;
    } catch (error) {
      if (id === seq.current) setState((s) => ({ ...s, error, loading: false }));
      return null;
    }
  }, [path, enabled, timeout]);
  useEffect(() => { load(); }, [load]);
  const setData = useCallback((fn) => setState((s) => ({ ...s, data: typeof fn === 'function' ? fn(s.data) : fn })), []);
  return { ...state, reload: load, setData };
}

/** Calls fn every `ms` while `active`, and once immediately when it becomes active. */
export function usePoll(fn, ms, active = true) {
  const saved = useRef(fn);
  useEffect(() => { saved.current = fn; }, [fn]);
  useEffect(() => {
    if (!active) return undefined;
    let stopped = false;
    let timer;
    const run = async () => {
      if (stopped) return;
      if (document.visibilityState === 'visible') {
        try { await saved.current(); } catch { /* keep polling */ }
      }
      if (!stopped) timer = setTimeout(run, ms);
    };
    timer = setTimeout(run, ms);
    return () => { stopped = true; clearTimeout(timer); };
  }, [ms, active]);
}

export function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Persists a piece of UI state (e.g. filters) in localStorage. */
export function useLocalStorage(key, initial) {
  const [v, setV] = useState(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : initial;
    } catch { return initial; }
  });
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ }
  }, [key, v]);
  return [v, setV];
}
