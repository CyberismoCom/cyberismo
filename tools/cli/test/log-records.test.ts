// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  const records = lines.map((line) => JSON.parse(line));
  expect(lastRecords([file], 3000)).toEqual(records);
  expect(lastRecords([file], 2, 'odd')).toEqual([records[2997], records[2999]]);
  expect(lastRecords([join(dir, 'missing.log')], 5)).toEqual([]);
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  "throws when a file can't be read, rather than showing no records",
  () => {
    const file = join(dir, 'locked.log');
    writeFileSync(file, JSON.stringify({ msg: 'hidden' }) + '\n');
    chmodSync(file, 0);
    expect(() => lastRecords([file], 5)).toThrow(/EACCES/);
  },
);

it("redacts a password that holds '@', quotes or %-escapes", () => {
  expect(
    redactCredentials(
      `https://user:p@ss@example.org/r https://user:pa'ss@example.org/r https://u:p"w@h/r https://u:p%40s%2F@h/r`,
    ),
  ).toBe(
    'https://***@example.org/r https://***@example.org/r https://***@h/r https://***@h/r',
  );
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
  const record = {
    url: 'https://example.com',
    details: { email: 'a@example.org', path: 'C:\\x' },
    remote: 'https://u:p"w@example.com/r',
  };
  expect(JSON.parse(redactRecord(record))).toEqual({
    url: 'https://example.com',
    details: { email: 'a@example.org', path: 'C:\\x' },
    remote: 'https://***@example.com/r',
  });
});

it('skips lines that are not JSON objects', () => {
  const lines = ['{"msg":"a"}', '{"msg":"b"}'];
  const file = join(dir, 'broken.log');
  writeFileSync(
    file,
    [lines[0], 'not json', lines[1], '[1]', 'null', '{"msg":"cut'].join('\n'),
  );
  expect(lastRecords([file], 2)).toEqual([{ msg: 'a' }, { msg: 'b' }]);
});
