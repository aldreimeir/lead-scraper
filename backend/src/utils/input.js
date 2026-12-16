// Numbers and ids read from a request. Every id here is a Postgres INTEGER, which stops at 2,147,483,647, and a
// query given something that isn't a whole number in range (NaN, Infinity, 1e+21, 12.5) fails, so these turn bad
// input into "not found", a clear 400 or a sensible default instead of a server error.

export const MAX_ID = 2147483647;

export const httpError = (status, message) => Object.assign(new Error(message), { status });

// A row id: a whole number from 1 to MAX_ID (digits in a string, or a number), else null.
export function toId(value) {
  if (typeof value === 'number') return Number.isInteger(value) && value > 0 && value <= MAX_ID ? value : null;
  const s = String(value ?? '').trim();
  if (!/^\d{1,10}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 && n <= MAX_ID ? n : null;
}

// For router.param: an id no row can have is simply not found.
export const idParam = (_req, res, next, value) => (toId(value) ? next() : res.status(404).json({ message: 'Not found' }));

// A whole number kept within min..max (so 1e400 is max); `fallback` when the value isn't a number at all.
export function intInRange(value, { min, max, fallback }) {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim() || Number.NaN);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

// A page of a list: 1 to 100,000 (beyond that there's nothing to show anyway).
export const pageNumber = (value) => intInRange(value, { min: 1, max: 100000, fallback: 1 });

// Postgres's "data exception" errors (class 22: text that isn't a number, a date or a yes/no; a number out of
// range; a value too long) come from what a request sent, so the error handler answers them with a 400.
export const isBadValueError = (err) => typeof err?.code === 'string' && /^22[0-9A-Z]{3}$/.test(err.code);
