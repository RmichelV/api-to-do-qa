// CSV for Excel (PLAN F7): RFC 4180 quoting plus two Excel details.
//  - A UTF-8 BOM first, so Excel reads accents correctly.
//  - Formula injection: a cell that starts with =, +, -, @, tab or CR would
//    run as a formula in Excel, so it is prefixed with a single quote and
//    shown as plain text.
const FORMULA_START = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]/;

export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  if (NEEDS_QUOTES.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function toCsv(header, rows) {
  const lines = [header, ...rows].map((row) => row.map(csvCell).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}
