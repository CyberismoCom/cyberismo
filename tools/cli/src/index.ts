#!/usr/bin/env node
// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Option } from 'commander';

import { SCHEMA_VERSION } from '@cyberismo/data-handler';
import {
  getLogger,
  logToSystemFolder,
  setLogContext,
} from '@cyberismo/node-common/log';

import { registerAdd } from './commands/add.js';
import { registerApp } from './commands/app.js';
import { registerCalc } from './commands/calc.js';
import { registerClean } from './commands/clean.js';
import { registerCreate } from './commands/create.js';
import { registerEdit } from './commands/edit.js';
import { registerExport } from './commands/export.js';
import { registerFetch } from './commands/fetch.js';
import { registerImport } from './commands/import.js';
import { registerInstallSkills } from './commands/install-skills.js';
import { registerLogs } from './commands/logs.js';
import { registerMcp } from './commands/mcp.js';
import { registerMigrate } from './commands/migrate.js';
import {
  registerCheckUpdates,
  registerModule,
  registerUpdateModules,
} from './commands/module.js';
import { registerMove } from './commands/move.js';
import { registerPreview } from './commands/preview.js';
import { registerPublish } from './commands/publish.js';
import { registerRank } from './commands/rank.js';
import { registerRemove } from './commands/remove.js';
import { registerRename } from './commands/rename.js';
import { registerReport } from './commands/report.js';
import { registerShow } from './commands/show.js';
import { registerTransition } from './commands/transition.js';
import { registerUpdate } from './commands/update.js';
import { registerValidate } from './commands/validate.js';
import { failWith } from './lib/errors.js';
import { projectPrefixOf } from './lib/open.js';
import { program } from './lib/program.js';

// To avoid duplication, fetch description and version from package.json file.
// Importing dynamically allows filtering of warnings in cli/bin/run.
const packageDef = (await import('../package.json', { with: { type: 'json' } }))
  .default;

// Commands not bound to the project of the current folder. The app and the
// MCP server serve a folder that need not be that project, and log each
// project they open with its own prefix. 'create project' makes another
// project. Reading the logs is not work on the project.
const UNBOUND_COMMANDS = new Set(['app', 'mcp', 'logs', 'create project']);

// Main CLI program.
program
  .name('cyberismo')
  .description(packageDef.description)
  .version(
    `cyberismo version: ${packageDef.version}\nSchema version: ${SCHEMA_VERSION}`,
    '-v, --version',
    'Output the version information',
  )
  .helpOption('-h, --help', 'Display help for command')
  .addOption(
    new Option(
      '-L, --log-level <level>',
      'Also print log records at this level and above on stderr',
    ).choices(['trace', 'debug', 'info', 'warn', 'error', 'fatal']),
  )
  .option('--autocommit', 'Enable git-backed transactional writes')
  .option('--autopush', 'Push autocommitted changes to the remote')
  // Logging is set up once, before any command opens a project.
  .hook('preAction', (_, actionCommand) => {
    logToSystemFolder({ stderrLevel: program.opts().logLevel });
    const names: string[] = [];
    for (let c = actionCommand; c.parent; c = c.parent) {
      names.unshift(c.name());
    }
    // A command works on one project, so every record it logs carries the
    // project's prefix. Set on every command, as a process may run several.
    const command = names.join(' ');
    const prefix =
      UNBOUND_COMMANDS.has(names[0]) || UNBOUND_COMMANDS.has(command)
        ? undefined
        : projectPrefixOf(actionCommand.optsWithGlobals());
    setLogContext(prefix ? { project: prefix } : {});
    // The logs commands read today's file after this point, so a start
    // record would be the newest record they list.
    if (names[0] !== 'logs') {
      getLogger({ module: 'cli' }).info(
        { version: packageDef.version, command },
        'Command started',
      );
    }
  });

registerAdd(program);
registerCalc(program);
registerCreate(program);
registerEdit(program);
registerExport(program);
registerFetch(program);
registerImport(program);
registerMigrate(program);
registerModule(program);
registerMove(program);
registerPreview(program);
registerRank(program);
registerRemove(program);
registerRename(program);
registerReport(program);
registerShow(program);
registerTransition(program);
registerUpdate(program);
registerUpdateModules(program);
registerCheckUpdates(program);
registerValidate(program);
registerInstallSkills(program);
registerApp(program);
registerMcp(program);
registerPublish(program);
registerClean(program);
registerLogs(program);

/** Runs the CLI; a command that throws is logged and exits with its code. */
export async function run(argv: string[]): Promise<void> {
  try {
    await program.parseAsync(argv);
  } catch (error) {
    failWith(error);
  }
}

export default program;
