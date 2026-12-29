// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { type Command, Option } from 'commander';

import { migrateProject, errorFunction } from '@cyberismo/data-handler';

import { pathGuideline, useWorkspacePath } from '../lib/args.js';
import { fail } from '../lib/errors.js';
import { projectPathOf } from '../lib/open.js';
import { printResult } from '../lib/output.js';
import type { MigrateCommandOptions } from '../options.js';

export function registerMigrate(program: Command) {
  // Migrate command
  program
    .command('migrate')
    .description('Migrate workspace schema to the latest version.')
    .option('-p, --workspace-path [path]', `${pathGuideline}`)
    .addOption(
      new Option('--project-path [path]', `${pathGuideline}`).hideHelp(),
    )
    .hook('preAction', (thisCommand) => useWorkspacePath(thisCommand))
    .action(async (options: MigrateCommandOptions) => {
      // The project is not opened: its schema may be one opening refuses.
      try {
        printResult(
          await migrateProject(
            projectPathOf(Object.assign({}, options, program.opts())),
          ),
        );
      } catch (error) {
        fail(errorFunction(error));
      }
    });
}
