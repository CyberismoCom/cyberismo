// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, expect, test, vi } from 'vitest';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  configureLogging,
  getLogger,
  isLogLevel,
  LOG_LEVELS,
} from '../../src/log/logging.js';

const sink = () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lines: any[] = [];
  return { lines, stream: { write: (s: string) => lines.push(JSON.parse(s)) } };
};

afterEach(() => {
  configureLogging([]);
  vi.useRealTimers();
});

test('a logger obtained before configuration logs after it', () => {
  const logger = getLogger({ module: 'early' });
  logger.info('dropped');
  const { lines, stream } = sink();
  configureLogging([{ stream }]);
  logger.info('kept');
  expect(lines).toMatchObject([{ module: 'early', msg: 'kept', level: 30 }]);
});

test('a file destination creates its folders and is readable right after the call', () => {
  const dir = mkdtempSync(join(tmpdir(), 'log-'));
  const file = join(dir, 'state', 'cyberismo', 'logs', 'x.log');
  configureLogging([{ file: () => file }]);
  getLogger().info('on disk');
  expect(readFileSync(file, 'utf8')).toContain('"msg":"on disk"');
});

test('a file destination that cannot be opened stays quiet and the others still log', () => {
  const dir = mkdtempSync(join(tmpdir(), 'log-'));
  const blocker = join(dir, 'not-a-folder');
  writeFileSync(blocker, '');
  const { lines, stream } = sink();
  configureLogging([{ file: () => join(blocker, 'x.log') }, { stream }]);
  getLogger().info('still');
  expect(lines).toHaveLength(1);
});

test('an Error under err or error is written with its message and stack', () => {
  const { lines, stream } = sink();
  configureLogging([{ stream }]);
  getLogger().error({ err: new Error('first') }, 'a');
  getLogger().error({ error: new Error('second') }, 'b');
  expect(lines[0].err).toMatchObject({ message: 'first', type: 'Error' });
  expect(lines[1].error).toMatchObject({ message: 'second', type: 'Error' });
  expect(lines[1].error.stack).toContain('second');
});

test('a file that fails to open on a new name is retried after a minute', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const dir = mkdtempSync(join(tmpdir(), 'log-'));
  let name = join(dir, 'day1.log');
  configureLogging([{ file: () => name }]);
  name = join(dir, 'day2.log');
  // A folder in the way makes the open fail, or on Windows the first write.
  mkdirSync(name);
  getLogger().info('lost');
  rmdirSync(name);
  getLogger().info('too soon');
  vi.advanceTimersByTime(60_000);
  getLogger().info('recovered');
  const text = readFileSync(name, 'utf8');
  expect(text).toContain('"msg":"recovered"');
  expect(text).not.toContain('too soon');
});

test('a file that fails to open at the start is retried after a minute', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const dir = mkdtempSync(join(tmpdir(), 'log-'));
  const name = join(dir, 'day.log');
  mkdirSync(name);
  configureLogging([{ file: () => name }]);
  getLogger().info('lost');
  rmdirSync(name);
  getLogger().info('too soon');
  vi.advanceTimersByTime(60_000);
  getLogger().info('recovered');
  const text = readFileSync(name, 'utf8');
  expect(text).toContain('"msg":"recovered"');
  expect(text).not.toContain('too soon');
});

// /dev/full opens but fails every write, as a folder does on Windows.
test.runIf(process.platform === 'linux')(
  'a file whose write fails is retried after a minute',
  () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const dir = mkdtempSync(join(tmpdir(), 'log-'));
    const name = join(dir, 'day.log');
    symlinkSync('/dev/full', name);
    configureLogging([{ file: () => name }]);
    getLogger().info('lost');
    unlinkSync(name);
    getLogger().info('too soon');
    vi.advanceTimersByTime(60_000);
    getLogger().info('recovered');
    const text = readFileSync(name, 'utf8');
    expect(text).toContain('"msg":"recovered"');
    expect(text).not.toContain('too soon');
  },
);

test('LOG_LEVELS lists the levels lowest first, and isLogLevel takes only those', () => {
  expect(LOG_LEVELS).toEqual([
    'trace',
    'debug',
    'info',
    'warn',
    'error',
    'fatal',
  ]);
  for (const level of LOG_LEVELS) expect(isLogLevel(level)).toBe(true);
  for (const value of ['', 'INFO', 'silent', 'loud', 'toString']) {
    expect(isLogLevel(value)).toBe(false);
  }
});
