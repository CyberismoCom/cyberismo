// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The project the CLI binds to the records of each command it runs.

import { afterEach, expect, it, vi } from 'vitest';

import program from '../src/index.js';

const setLogContext = vi.hoisted(() => vi.fn());
vi.mock('@cyberismo/node-common/log', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  setLogContext,
}));
vi.mock('../src/lib/open.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  projectPrefixOf: () => 'alpha',
  openWorkspace: async () => ({
    clean: {
      run: async () => ({ findings: [], skippedCards: [], failedCards: [] }),
    },
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

it("clears an earlier command's project for a command run without one", async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  program.exitOverride();
  await program.parseAsync(['clean'], { from: 'user' });
  expect(setLogContext).toHaveBeenLastCalledWith({ project: 'alpha' });
  await program.parseAsync(['logs', '--path'], { from: 'user' });
  expect(setLogContext).toHaveBeenLastCalledWith({});
});
