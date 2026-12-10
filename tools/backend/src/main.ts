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
import {
  getLogger,
  isLogLevel,
  LOG_LEVELS,
  logToStream,
} from '@cyberismo/node-common/log';
import { parseArgs } from 'node:util';
import dotenv from 'dotenv';

// Load environment variables from .env file
dotenv.config({ quiet: true });

const logLevelSetting = process.env.LOG_LEVEL || 'info';
// In any case; 'silent' turns logging off.
const logLevel = logLevelSetting.toLowerCase();
if (logLevel !== 'silent' && !isLogLevel(logLevel)) {
  console.error(
    `Fatal: Unknown LOG_LEVEL "${logLevelSetting}". It must be one of: ${[...LOG_LEVELS, 'silent'].join(', ')}.`,
  );
  process.exit(1);
}
const logger = getLogger({ module: 'server' });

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
  // An export's stdout is left to the caller; its logs and messages go to stderr.
  if (isLogLevel(logLevel)) {
    logToStream({ stream: process.stderr, level: logLevel });
  }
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
  // stdout carries only the JSON log lines; messages for people go to stderr.
  if (isLogLevel(logLevel)) logToStream({ level: logLevel });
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
  let server;
  try {
    server = await createServer(
      { projectPath, multiProject: true, ...gitOptionsFromEnv() },
      // The mock users' roles, so that the app can be tried as each.
      { auth, policy: mockRolePolicy },
    );
  } catch (error) {
    failToStart(error);
  }
  // Logged, not printed: a host collects both streams, and a person running
  // the server sees stdout too.
  for (const { code, message, details } of server.warnings) {
    logger.warn({ code, details }, message);
  }
  for (const { prefix, errors } of server.failed) {
    logger.error({ project: prefix, errors }, 'Failed to load the project');
  }
  console.error(`Running Cyberismo app on http://localhost:${server.port}`);
}
