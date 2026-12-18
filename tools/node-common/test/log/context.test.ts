// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, expect, test } from 'vitest';
import {
  addLogBindings,
  setLogContext,
  withLogContext,
} from '../../src/log/context.js';
import { configureLogging, getLogger } from '../../src/log/logging.js';

// Created at import, as library modules create theirs.
const logger = getLogger({ module: 'early' });

const sink = () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lines: any[] = [];
  configureLogging([
    { stream: { write: (s: string) => lines.push(JSON.parse(s)) } },
  ]);
  return lines;
};

afterEach(() => {
  configureLogging([]);
  setLogContext({});
});

test('records logged in a context carry its bindings, also after an await', async () => {
  const lines = sink();
  await withLogContext({ project: 'decision' }, async () => {
    logger.info('before');
    await new Promise((resolve) => setTimeout(resolve, 1));
    logger.info('after');
  });
  expect(lines).toMatchObject([
    { module: 'early', project: 'decision', msg: 'before' },
    { module: 'early', project: 'decision', msg: 'after' },
  ]);
});

test('records outside a context carry none of its bindings', async () => {
  const lines = sink();
  logger.info('before');
  withLogContext({ project: 'decision' }, () => {});
  logger.info('after');
  expect(lines).toHaveLength(2);
  for (const line of lines) expect(line).not.toHaveProperty('project');
});

test('nested contexts merge, the inner value winning', () => {
  const lines = sink();
  withLogContext({ project: 'outer', requestId: 'r1' }, () => {
    withLogContext({ project: 'inner' }, () => logger.info('inner'));
    logger.info('outer');
  });
  expect(lines).toMatchObject([
    { project: 'inner', requestId: 'r1', msg: 'inner' },
    { project: 'outer', requestId: 'r1', msg: 'outer' },
  ]);
});

test("a key the logger or the call sets is written once, with the logger's or call's value", () => {
  const raw: string[] = [];
  configureLogging([{ stream: { write: (s: string) => raw.push(s) } }]);
  withLogContext({ module: 'context', project: 'context' }, () => {
    logger.info('bound');
    getLogger().info({ project: 'call' }, 'call');
  });
  expect(raw[0].match(/"module"/g)).toHaveLength(1);
  expect(JSON.parse(raw[0])).toMatchObject({
    module: 'early',
    project: 'context',
  });
  expect(raw[1].match(/"project"/g)).toHaveLength(1);
  expect(JSON.parse(raw[1])).toMatchObject({
    module: 'context',
    project: 'call',
  });
});

test('the process bindings are on every record, and a context wins over them', async () => {
  const lines = sink();
  setLogContext({ project: 'decision' });
  logger.info('outside');
  await withLogContext({ project: 'other', requestId: 'R1' }, async () => {
    logger.info('inside');
  });
  setLogContext({});
  logger.info('cleared');
  expect(lines).toMatchObject([
    { project: 'decision', msg: 'outside' },
    { project: 'other', requestId: 'R1', msg: 'inside' },
    { msg: 'cleared' },
  ]);
  expect(lines[2]).not.toHaveProperty('project');
});

test('bindings added to a context are on what is logged in it afterwards, not before or outside', async () => {
  const lines = sink();
  const given = {};
  await withLogContext(given, async () => {
    logger.info('before');
    await new Promise((resolve) => setTimeout(resolve, 1));
    addLogBindings({ project: 'decision' });
    logger.info('after');
  });
  addLogBindings({ project: 'outside' });
  logger.info('outside');
  expect(lines).toMatchObject([
    { msg: 'before' },
    { project: 'decision', msg: 'after' },
    { msg: 'outside' },
  ]);
  expect(lines[0]).not.toHaveProperty('project');
  expect(lines[2]).not.toHaveProperty('project');
  // The caller's object is copied, not changed.
  expect(given).toEqual({});
});
