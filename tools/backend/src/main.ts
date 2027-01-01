// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { localFolder, PERMIT_READ } from '@cyberismo/data-handler';
import { createServer } from './index.js';
import { exportSite, formatExportWarnings } from './export.js';
import { MockAuthProvider, mockRolePolicy } from './auth/mock.js';
import type { AuthProvider } from './auth/types.js';
import {
  formatProjectErrors,
  formatWarning,
  type Warning,
} from '@cyberismo/model';
import { gitOptionsFromEnv } from './utils.js';
import { parseArgs } from 'node:util';
import dotenv from 'dotenv';

// Load environment variables from .env file
dotenv.config({ quiet: true });

function createAuthProvider(): AuthProvider {
  const authMode = process.env.AUTH_MODE;

  if (!authMode) {
    console.error(
      'Fatal: AUTH_MODE environment variable is required. Set it to "mock".',
    );
    process.exit(1);
  }

  if (authMode === 'mock') {
    return new MockAuthProvider({ roster: true });
  }

  if (authMode === 'idp') {
    // Signed-in users need an auth provider and a policy that says what
    // each may do, and the open-source server has neither: a multi-user host
    // composes the server with its own (createServer's `auth` and `policy`).
    console.error(
      'Fatal: AUTH_MODE=idp is no longer served: the open-source server has no policy for identity-provider users. Host it with your own policy through createServer.',
    );
    process.exit(1);
  }

  console.error(
    `Fatal: Unrecognized AUTH_MODE "${authMode}". It must be "mock".`,
  );
  process.exit(1);
}

const projectPath = process.env.npm_config_project_path || process.cwd();

const { values: args } = parseArgs({
  options: {
    export: { type: 'boolean', default: false },
    'default-project': { type: 'string' },
  },
  strict: false,
});

function printWarnings(warnings: Warning[]) {
  for (const warning of warnings) {
    console.error(formatWarning(warning));
  }
}

function failToStart(error: unknown): never {
  console.error(
    error instanceof Error
      ? error.message
      : `Failed to scan for projects in '${projectPath}'`,
  );
  process.exit(1);
}

if (args.export) {
  let opened;
  try {
    opened = await localFolder(projectPath);
  } catch (error) {
    failToStart(error);
  }
  const { directory, failed, warnings: skipped } = opened;
  printWarnings(skipped);
  const projects = await directory.list(() => PERMIT_READ);
  if (projects.length === 0 && failed.length === 0) {
    console.error('No projects found to export.');
    process.exit(1);
  }
  const defaultProject =
    typeof args['default-project'] === 'string'
      ? args['default-project']
      : undefined;
  if (
    projects.length === 0 ||
    failed.some((f) => f.prefix === defaultProject)
  ) {
    console.error(formatProjectErrors(failed));
    process.exit(1);
  }
  const { errors: exportErrors, warnings } = await exportSite(
    directory,
    undefined,
    { defaultProject },
  );
  // Warnings are reported, but do not fail the export.
  const warningText = formatExportWarnings(warnings);
  if (warningText) {
    console.warn(warningText);
  }
  const errors = [...failed, ...exportErrors];
  if (errors.length > 0) {
    console.error(formatProjectErrors(errors));
    process.exit(1);
  }
} else {
  // Settings the server once read; now nothing reads them.
  for (const name of [
    'APP_EXTENSION_URL',
    'CYBERISMO_OVERLAY_URL',
    'CYBERISMO_OVERLAY_TOKEN',
  ]) {
    if (process.env[name]) {
      console.warn(`${name} is no longer read, and does nothing`);
    }
  }
  const auth = createAuthProvider();
  let failed;
  let skipped;
  try {
    ({ failed, warnings: skipped } = await createServer(
      { projectPath, multiProject: true, ...gitOptionsFromEnv() },
      // The mock users' roles, so that the app can be tried as each.
      { auth, policy: mockRolePolicy },
    ));
  } catch (error) {
    failToStart(error);
  }
  printWarnings(skipped);
  if (failed.length > 0) {
    console.error(formatProjectErrors(failed));
  }
}
