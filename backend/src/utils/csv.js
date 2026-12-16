import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';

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

export function stringifyCsv(rows, columns, { header = true } = {}) {
  return stringify(rows, { header, columns, cast: { string: safeCell } });
}
