// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { preprocessMermaidBlocksForPdf } from '../../../src/shared/utils/mermaid-renderer.js';

const diagram = '[mermaid]\n----\ngraph TD\nA-->B\n----';
const listing = '[source,mermaid]\n----\ngraph TD\nA-->B\n----';

// A folder that is the whole PATH, so that only an mmdc put there is found.
let bin: string;

beforeEach(async () => {
  bin = await mkdtemp(join(tmpdir(), 'cyberismo-mmdc-'));
  vi.stubEnv('PATH', bin);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(bin, { recursive: true, force: true });
});

describe('preprocessMermaidBlocksForPdf', () => {
  // On Windows mmdc runs through the shell, which reports a missing command
  // as a failed run, not as ENOENT; each block then warns on its own.
  it.skipIf(process.platform === 'win32')(
    'returns one warning when mmdc is missing, and writes nothing to stderr',
    async () => {
      const warn = vi.fn();
      const stderr = vi.spyOn(process.stderr, 'write');

      const out = await preprocessMermaidBlocksForPdf(
        `${diagram}\n\n${diagram}`,
        warn,
      );

      expect(out).toBe(`${listing}\n\n${listing}`);
      expect(warn.mock.calls).toEqual([
        [expect.objectContaining({ code: 'mermaid-cli-missing' })],
      ]);
      expect(stderr).not.toHaveBeenCalled();
      stderr.mockRestore();
    },
  );

  it.skipIf(process.platform === 'win32')(
    'returns a warning for each diagram mmdc fails to draw',
    async () => {
      const mmdc = join(bin, 'mmdc');
      await writeFile(mmdc, '#!/bin/sh\necho "Parse error" >&2\nexit 1\n');
      await chmod(mmdc, 0o755);
      const warn = vi.fn();

      const out = await preprocessMermaidBlocksForPdf(
        `${diagram}\n\n${diagram}`,
        warn,
      );

      expect(out).toBe(`${listing}\n\n${listing}`);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls[0][0]).toMatchObject({
        code: 'mermaid-not-rendered',
        message: expect.stringContaining('Parse error'),
      });
    },
  );
});
