// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { defineConfig } from 'vitest/config';

// Against a globally installed CLI the workspace packages may be unbuilt, so
// only the binary smoke test can run.
const binaryTests = ['test/cli.test.ts'];

export default defineConfig({
  test: {
    // Keep test runs out of the user's log folder (Linux and Windows; on
    // macOS it follows the home folder).
    env: {
      XDG_STATE_HOME: join(tmpdir(), 'cyberismo-cli-test-state'),
      LOCALAPPDATA: join(tmpdir(), 'cyberismo-cli-test-state'),
    },
    ...(process.env.CYBERISMO_GLOBAL_CLI ? { include: binaryTests } : {}),
  },
});
