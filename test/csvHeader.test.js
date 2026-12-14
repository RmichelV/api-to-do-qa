import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeCsvBytes, missingRequiredHeaders, parseCsvHeader } from '../public/csv-header.js';

test('decodes UTF-8 CSV bytes and preserves an en dash', () => {
  const input = new TextEncoder().encode('Platinum – Luxury features');

  assert.equal(decodeCsvBytes(input), 'Platinum – Luxury features');
});

test('decodes Windows-1252 CSV bytes and preserves an en dash', () => {
  const input = Uint8Array.from([
    0x50, 0x6c, 0x61, 0x74, 0x69, 0x6e, 0x75, 0x6d, 0x20,
    0x96,
    0x20, 0x4c, 0x75, 0x78, 0x75, 0x72, 0x79,
  ]);

  assert.equal(decodeCsvBytes(input), 'Platinum – Luxury');
});

test('accepts required CSV headers in any order and allows additional columns', () => {
  const headers = parseCsvHeader(
    '\uFEFFWebsite,"Notes, internal",Completed Copy,URL,Links,Deliverable Id,Calls to Action,Completed Page URL\r\n'
  );

  assert.deepEqual(missingRequiredHeaders(headers), []);
});

test('accepts semicolon-delimited CSV headers', () => {
  const headers = parseCsvHeader(
    'Deliverable Id;Website;Links;Calls to Action;Completed Copy;Completed Page URL\r\n'
  );

  assert.deepEqual(missingRequiredHeaders(headers), []);
});

test('reports required CSV headers that are missing', () => {
  const headers = parseCsvHeader('Deliverable Id,Website,URL\n');

  assert.deepEqual(missingRequiredHeaders(headers), [
    'Links',
    'Calls to Action',
    'Completed Copy',
    'Completed Page URL',
  ]);
});

test('rejects an unclosed quoted header', () => {
  assert.throws(() => parseCsvHeader('Deliverable Id,"Website,URL'), /Unclosed quote/);
});