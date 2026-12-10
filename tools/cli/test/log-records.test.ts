// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';

import {
  lastRecords,
  redactCredentials,
  redactRecord,
} from '../src/lib/log-records.js';

const dir = mkdtempSync(join(tmpdir(), 'log-records-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('reads whole lines across the chunks a file is read in', () => {
  // Lines of multibyte text, longer in all than one chunk of 64 KiB.
  const lines = Array.from({ length: 3000 }, (_, i) =>
    JSON.stringify({ project: i % 2 ? 'odd' : 'even', msg: `${i} äöå€` }),
  );
  const file = join(dir, 'big.log');
  writeFileSync(file, lines.join('\n') + '\n');
  expect(lastRecords([file], 3000)).toEqual(lines);
  expect(lastRecords([file], 2, { project: 'odd' })).toEqual([
    lines[2997],
    lines[2999],
  ]);
  expect(lastRecords([join(dir, 'missing.log')], 5)).toEqual([]);
});

it("redacts a password that holds '@', quotes or %-escapes", () => {
  expect(
    redactCredentials(
      `https://user:p@ss@example.org/r https://user:pa'ss@example.org/r https://u:p"w@h/r https://u:p%40s%2F@h/r`,
    ),
  ).toBe(
    'https://***@example.org/r https://***@example.org/r https://***@h/r https://***@h/r',
  );
});

it('finds the records with every field of the filter', () => {
  const lines = [
    { project: 'a', requestId: 'AAAA-AAAA', msg: 'one' },
    { requestId: 'AAAA-AAAA', msg: 'two' },
    { project: 'a', requestId: 'BBBB-BBBB', msg: 'three' },
    { project: 'a', msg: 'mentions "requestId":"AAAA-AAAA"' },
  ].map((record) => JSON.stringify(record));
  const file = join(dir, 'requests.log');
  writeFileSync(file, lines.join('\n') + '\n');
  expect(lastRecords([file], 10, { requestId: 'AAAA-AAAA' })).toEqual([
    lines[0],
    lines[1],
  ]);
  expect(
    lastRecords([file], 10, { project: 'a', requestId: 'AAAA-AAAA' }),
  ).toEqual([lines[0]]);
});

it('redacts the user information of URLs only', () => {
  expect(
    redactCredentials(
      'https://user:pw@example.com/a ssh://git@host/r "http://t0k@x.org" git@github.com:o/r https://example.com/@me',
    ),
  ).toBe(
    'https://***@example.com/a ssh://***@host/r "http://***@x.org" git@github.com:o/r https://example.com/@me',
  );
});

it('does not cross the strings of a JSON record', () => {
  const line = JSON.stringify({
    url: 'https://example.com',
    details: { email: 'a@example.org', path: 'C:\\x' },
    remote: 'https://u:p"w@example.com/r',
  });
  expect(JSON.parse(redactRecord(line))).toEqual({
    url: 'https://example.com',
    details: { email: 'a@example.org', path: 'C:\\x' },
    remote: 'https://***@example.com/r',
  });
  expect(redactRecord('not json https://u:p@h/r')).toBe(
    'not json https://***@h/r',
  );
});

it('skips lines that are not JSON objects', () => {
  const lines = ['{"msg":"a"}', '{"msg":"b"}'];
  const file = join(dir, 'broken.log');
  writeFileSync(
    file,
    [lines[0], 'not json', lines[1], '[1]', 'null', '{"msg":"cut'].join('\n'),
  );
  expect(lastRecords([file], 2)).toEqual(lines);
});
