// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createHandlebars } from '../../../src/shared/utils/handlebars.js';

describe('createHandlebars', () => {
  it("writes a template's {{log}} to stderr, not stdout or the console", () => {
    const stderr = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    const stdout = vi.spyOn(process.stdout, 'write');
    const consoleLog = vi.spyOn(console, 'log');
    const consoleInfo = vi.spyOn(console, 'info');
    onTestFinished(() => vi.restoreAllMocks());

    const output = createHandlebars().compile(
      '{{log "results:" results}}{{log "quiet" level="debug"}}done',
    )({ results: [{ key: 'a' }] });

    expect(output).toBe('done');
    expect(stderr.mock.calls).toEqual([
      ["results: [ { key: 'a' } ]\n"],
      ['quiet\n'],
    ]);
    expect(stdout).not.toHaveBeenCalled();
    expect(consoleLog).not.toHaveBeenCalled();
    expect(consoleInfo).not.toHaveBeenCalled();
  });
});
