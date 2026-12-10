import { createContext, useContext } from 'react';

// Scrape options (sector, lead type and area labels) are needed on several pages: loaded once in App.
export const OptionsCtx = createContext(null);
export const useOptions = () => useContext(OptionsCtx);

export function labelFor(options, kind, key) {
  return options?.[kind]?.find((x) => x.key === key)?.label || key || '—';
}
