// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureLogging, getLogger } from '../../src/log/logging.js';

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

test('a file destination creates its folders and is readable right after the call', () => {
  const dir = mkdtempSync(join(tmpdir(), 'log-'));
  const file = join(dir, 'state', 'cyberismo', 'logs', 'x.log');
  configureLogging([{ file }]);
  getLogger().info('on disk');
  expect(readFileSync(file, 'utf8')).toContain('"msg":"on disk"');
});

test('a file destination that cannot be opened is dropped and the others still log', () => {
  const dir = mkdtempSync(join(tmpdir(), 'log-'));
  const blocker = join(dir, 'not-a-folder');
  writeFileSync(blocker, '');
  const { lines, stream } = sink();
  configureLogging([{ file: join(blocker, 'x.log') }, { stream }]);
  getLogger().info('still');
  expect(lines).toHaveLength(1);
});
