// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, expect, test } from 'vitest';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureLogging, getLogger } from '../../src/log/index.js';

const sink = () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lines: any[] = [];
  return { lines, stream: { write: (s: string) => lines.push(JSON.parse(s)) } };
};

afterEach(() => configureLogging([]));

test('a logger obtained before configuration logs after it', () => {
  const logger = getLogger({ module: 'early' });
  logger.info('dropped');
  const { lines, stream } = sink();
  configureLogging([{ stream }]);
  logger.info('kept');
  expect(lines).toMatchObject([{ module: 'early', msg: 'kept', level: 30 }]);
});

test('a file destination creates its own folder and is readable right after the call', () => {
  const dir = mkdtempSync(join(tmpdir(), 'log-'));
  const file = join(dir, '.logs', 'x.log');
  configureLogging([{ file }]);
  getLogger().info('on disk');
  expect(readFileSync(file, 'utf8')).toContain('"msg":"on disk"');
});

test('a file destination whose parent folder is missing is dropped and nothing is created', () => {
  const dir = mkdtempSync(join(tmpdir(), 'log-'));
  const missing = join(dir, 'typo');
  const { lines, stream } = sink();
  configureLogging([{ file: join(missing, '.logs', 'x.log') }, { stream }]);
  getLogger().info('still');
  expect(existsSync(missing)).toBe(false);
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
