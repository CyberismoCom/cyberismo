// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, expect, test } from 'vitest';

import { getLogger, logToStream } from '../../src/log/index.js';
import { configureLogging } from '../../src/log/logging.js';

afterEach(() => configureLogging([]));

test('writes one JSON line per record at the level and above', () => {
  const lines: string[] = [];
  logToStream({ stream: { write: (line) => lines.push(line) }, level: 'warn' });
  getLogger({ module: 'host' }).info('dropped');
  getLogger({ module: 'host' }).warn('kept');
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0])).toMatchObject({
    module: 'host',
    msg: 'kept',
    level: 40,
  });
});

test('adds base to every record, with and without bindings', () => {
  const lines: string[] = [];
  logToStream({
    stream: { write: (line) => lines.push(line) },
    base: { service: 'app' },
  });
  getLogger().info('plain');
  getLogger({ module: 'host' }).info('bound');
  expect(lines.map((line) => JSON.parse(line))).toMatchObject([
    { service: 'app', msg: 'plain' },
    { service: 'app', module: 'host', msg: 'bound' },
  ]);
});
