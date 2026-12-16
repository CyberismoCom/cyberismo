// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, expect, test, vi } from 'vitest';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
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

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'log-'));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  configureLogging([]);
  vi.useRealTimers();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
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
  const dir = tempDir();
  const file = join(dir, 'state', 'cyberismo', 'logs', 'x.log');
  configureLogging([{ file: () => file }]);
  getLogger().info('on disk');
  expect(readFileSync(file, 'utf8')).toContain('"msg":"on disk"');
});

test('a file destination that cannot be opened stays quiet and the others still log', () => {
  const dir = tempDir();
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

test('an error is written without the userinfo of the URLs it holds, and is left as it was', () => {
  const { lines, stream } = sink();
  configureLogging([{ stream }]);
  const url = 'https://user:token@hub.test/list.json';
  const error = Object.assign(
    new TypeError(`cannot fetch ${url}`, {
      cause: new Error(`getaddrinfo ENOTFOUND ${url}`),
    }),
    {
      code: 'ERR_INVALID_URL',
      request: { urls: [url] },
      inner: new AggregateError([new Error(url)], 'all failed'),
    },
  );
  Object.assign(error, { self: error });
  getLogger().error({ err: error }, 'a');
  getLogger().error({ error }, 'b');

  expect(JSON.stringify(lines)).not.toContain('token');
  for (const logged of [lines[0].err, lines[1].error]) {
    expect(logged).toMatchObject({
      type: 'TypeError',
      message: expect.stringContaining('ENOTFOUND https://hub.test/list.json'),
      code: 'ERR_INVALID_URL',
      request: { urls: ['https://hub.test/list.json'] },
      inner: {
        aggregateErrors: [{ message: 'https://hub.test/list.json' }],
      },
    });
  }
  expect(error.message).toContain(url);
  expect(error.request.urls).toEqual([url]);
});

test('a DOMException, such as a fetch that timed out, is written', () => {
  const { lines, stream } = sink();
  configureLogging([{ stream }]);
  const error = new DOMException(
    'https://user:token@hub.test/',
    'TimeoutError',
  );
  getLogger().error(error, 'timed out');
  expect(lines[0].err).toMatchObject({
    type: 'DOMException',
    name: 'TimeoutError',
    message: 'https://hub.test/',
  });
});

test('a file that fails to open on a new name is retried after a minute', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const dir = tempDir();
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
  const dir = tempDir();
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
    const dir = tempDir();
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

const openFdsOn = (target: string) =>
  readdirSync('/proc/self/fd').filter((fd) => {
    try {
      return readlinkSync(join('/proc/self/fd', fd)) === target;
    } catch {
      return false;
    }
  }).length;

test.runIf(process.platform === 'linux')(
  'a file whose write fails is closed',
  async () => {
    const dir = tempDir();
    const name = join(dir, 'day.log');
    symlinkSync('/dev/full', name);
    configureLogging([{ file: () => name }]);
    expect(openFdsOn('/dev/full')).toBeGreaterThan(0);
    getLogger().info('lost');
    // Includes the file of the test above, which is closed the same way.
    await vi.waitFor(() => expect(openFdsOn('/dev/full')).toBe(0));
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
