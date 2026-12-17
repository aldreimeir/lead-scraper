import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import { zonedParts } from '../email/policy.js';

export function parseCsv(buffer) {
  return parse(buffer, {
    columns: (header) => header.map((h) => String(h).trim().toLowerCase().replace(/\s+/g, '_')),
    skip_empty_lines: true,
    trim: true,
    bom: true,
    relax_column_count: true,
  });
}

// A cell a spreadsheet would read as a formula (one starting with =, +, -, @, a tab or a line break)
// gets an apostrophe in front, so text taken from a website can't run as a formula in Excel or Sheets.
// Plain numbers and phone numbers (+61 2 9000 0000) stay as they are: with no letters they can't call
// anything.
const FORMULA_START = /^(?:[=+\-@\t\r\n]|\s+[=+\-@])/;
const PLAIN_NUMBER = /^\s*[+-]?[\d\s().-]+$/;

export function safeCell(value) {
  if (typeof value !== 'string') return value;
  return FORMULA_START.test(value) && !PLAIN_NUMBER.test(value) ? `'${value}` : value;
}

// A date is written as the time in the studio's time zone, like 2026-12-17 07:30, which spreadsheets
// read as a date. Left to itself, the CSV writer puts milliseconds since 1970 (1797453000000).
export function dateCell(date, timeZone = 'Australia/Sydney') {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  const t = zonedParts(date, timeZone);
  return `${t.dateKey} ${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`;
}

export function stringifyCsv(rows, columns, { header = true, timeZone = 'Australia/Sydney' } = {}) {
  return stringify(rows, { header, columns, cast: { string: safeCell, date: (d) => dateCell(d, timeZone) } });
}
