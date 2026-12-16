// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';

import {
  getLogger,
  logToSystemFolder,
  systemLogFile,
  systemLogFiles,
  systemReportFile,
} from '../../src/log/index.js';
import { configureLogging } from '../../src/log/logging.js';

const dirs: string[] = [];

afterEach(() => {
  configureLogging([]);
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'log-'));
  dirs.push(dir);
  return join(dir, 'logs');
};

test("logs at debug to the day's file, creating the folder", () => {
  const dir = folder();
  logToSystemFolder({
    folder: dir,
    now: () => new Date(2026, 0, 5, 23, 59),
  });
  getLogger().debug('kept');
  getLogger().trace('dropped');
  const text = readFileSync(join(dir, 'cyberismo-2026-01-05.log'), 'utf8');
  expect(text).toContain('"msg":"kept"');
  expect(text).not.toContain('dropped');
});

test('deletes daily files older than two weeks and nothing else', () => {
  const dir = folder();
  logToSystemFolder({ folder: dir, now: () => new Date(2026, 0, 1) });
  for (const name of [
    'cyberismo-2025-12-18.log', // 14 days before: deleted
    'cyberismo-2025-12-19.log', // 13 days before: kept
    'cyberismo-2025-01-01.txt',
    'other-2020-01-01.log',
  ]) {
    writeFileSync(join(dir, name), '');
  }
  logToSystemFolder({ folder: dir, now: () => new Date(2026, 0, 1) });
  expect(readdirSync(dir).sort()).toEqual([
    'cyberismo-2025-01-01.txt',
    'cyberismo-2025-12-19.log',
    'cyberismo-2026-01-01.log',
    'other-2020-01-01.log',
  ]);
});

test("moves to the next day's file at midnight and deletes the expired one", () => {
  const dir = folder();
  let now = new Date(2026, 0, 14, 23, 59);
  logToSystemFolder({ folder: dir, now: () => now });
  writeFileSync(join(dir, 'cyberismo-2026-01-01.log'), ''); // expires on the 15th
  getLogger().info('before');
  now = new Date(2026, 0, 15, 0, 1);
  getLogger().info('after');
  expect(readdirSync(dir).sort()).toEqual([
    'cyberismo-2026-01-14.log',
    'cyberismo-2026-01-15.log',
  ]);
  const read = (d: string) =>
    readFileSync(join(dir, `cyberismo-${d}.log`), 'utf8');
  expect(read('2026-01-14')).toContain('"msg":"before"');
  expect(read('2026-01-14')).not.toContain('after');
  expect(read('2026-01-15')).toContain('"msg":"after"');
});

test('lists the daily files newest first, and none for a missing folder', () => {
  const dir = folder();
  logToSystemFolder({ folder: dir, now: () => new Date(2026, 0, 2) });
  for (const name of [
    'cyberismo-2025-12-31.log',
    'cyberismo-2026-01-01.log',
    'other.log',
  ]) {
    writeFileSync(join(dir, name), '');
  }
  expect(systemLogFiles(dir)).toEqual([
    systemLogFile(new Date(2026, 0, 2), dir),
    join(dir, 'cyberismo-2026-01-01.log'),
    join(dir, 'cyberismo-2025-12-31.log'),
  ]);
  expect(systemLogFiles(join(dir, 'missing'))).toEqual([]);
});

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'throws when the folder cannot be read',
  () => {
    const dir = folder();
    mkdirSync(dir);
    chmodSync(dir, 0);
    try {
      expect(() => systemLogFiles(dir)).toThrow(/EACCES/);
    } finally {
      chmodSync(dir, 0o700);
    }
  },
);

test("names the day's report beside the daily files", () => {
  expect(systemReportFile(new Date(2026, 0, 2), '/logs')).toBe(
    join('/logs', 'cyberismo-report-2026-01-02.txt'),
  );
});
