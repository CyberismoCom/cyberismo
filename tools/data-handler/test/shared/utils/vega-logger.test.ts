// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, onTestFinished } from 'vitest';
import { parse, View } from 'vega';
import { getLogger, logToStream } from '@cyberismo/node-common/log';

import { vegaLogger } from '../../../src/shared/utils/vega-logger.js';

// The records logged while `run` runs, parsed.
function logged(run: () => void) {
  const lines: string[] = [];
  logToStream({
    stream: { write: (line) => lines.push(line) },
    level: 'debug',
  });
  onTestFinished(() => logToStream({ stream: { write: () => {} } }));
  run();
  return lines.map((line) => JSON.parse(line));
}

describe('vegaLogger', () => {
  it("receives a vega view's warnings and logs them at warn", () => {
    const records = logged(() => {
      const view = new View(parse({}), {
        renderer: 'none',
        logger: vegaLogger(getLogger({ module: 'vegaTest' })),
      });
      view.warn('Infinite extent for field', 'a');
      view.finalize();
    });

    expect(records).toEqual([
      expect.objectContaining({
        level: 40,
        module: 'vegaTest',
        msg: 'Infinite extent for field a',
      }),
    ]);
  });

  it('passes on errors and warnings only, until its level is raised', () => {
    const logger = vegaLogger(getLogger({ module: 'vegaTest' }));
    const records = logged(() => {
      logger.error('e').warn('w').info('i').debug('d');
      logger.level(4);
      logger.debug('d2');
    });

    expect(records.map(({ level, msg }) => [level, msg])).toEqual([
      [50, 'e'],
      [40, 'w'],
      [20, 'd2'],
    ]);
  });
});
