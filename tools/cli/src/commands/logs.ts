// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdir, open } from 'node:fs/promises';
import { arch, release, type } from 'node:os';
import { dirname } from 'node:path';

import { Command, InvalidArgumentError } from 'commander';
import { errorFunction, type ProjectInfo } from '@cyberismo/data-handler';
import {
  systemLogFile,
  systemLogFiles,
  systemReportFile,
} from '@cyberismo/node-common/log';

import { pathGuideline } from '../lib/args.js';
import { fail } from '../lib/errors.js';
import {
  lastRecords,
  redactCredentials,
  redactRecord,
} from '../lib/log-records.js';
import { projectFolderOf, projectInfoOf } from '../lib/open.js';
import type { LogsCommandOptions } from '../options.js';

// Log records a report holds.
const REPORT_RECORDS = 500;

function count(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new InvalidArgumentError('Not a positive whole number.');
  }
  return parsed;
}

// The project of '-p', or the one the current folder is in; undefined
// outside a project. Fails when the project's configuration cannot be read,
// rather than show records of other projects.
function projectOf(options: LogsCommandOptions): ProjectInfo | undefined {
  try {
    return projectInfoOf(options);
  } catch (error) {
    fail(
      `Cannot read the configuration of the project at '${projectFolderOf(options)}': ${errorFunction(error)}`,
    );
  }
}

async function writeReport(options: LogsCommandOptions, version: string) {
  const project = projectOf(options);
  const lines = [
    `Cyberismo report, ${new Date().toISOString()}`,
    '',
    version,
    `OS: ${type()} ${release()} (${arch()})`,
    `Node: ${process.version}`,
    '',
  ];
  if (project) {
    lines.push(
      `Project: ${project.prefix}`,
      `Project schema version: ${project.schemaVersion ?? 'not set'}`,
      `Modules:${project.modules.length === 0 ? ' none' : ''}`,
      ...project.modules.map(
        (module) =>
          `  ${module.name} ${module.version ?? '(no version)'} ${module.location}`,
      ),
    );
  } else {
    lines.push('Project: none');
  }
  const records = lastRecords(
    systemLogFiles(),
    REPORT_RECORDS,
    project?.prefix,
  );
  lines.push(
    '',
    project
      ? `Last ${records.length} log records of project '${project.prefix}':`
      : `Last ${records.length} log records:`,
  );
  const file = systemReportFile();
  await mkdir(dirname(file), { recursive: true });
  // The mode of 'open' applies only to a new file; a report of the same day
  // may be there already.
  const handle = await open(file, 'w', 0o600);
  try {
    await handle.chmod(0o600);
    await handle.writeFile(
      [...lines.map(redactCredentials), ...records.map(redactRecord)].join(
        '\n',
      ) + '\n',
      'utf8',
    );
  } finally {
    await handle.close();
  }
  console.log(file);
}

export function registerLogs(program: Command) {
  // The subcommand takes the project from these options too: Commander
  // gives a parent's options to the parent wherever they are.
  const logs = new Command('logs')
    .description(
      "Print the last log records of the project (in a project, or with '-p'); outside a project, the last records. Records are matched by the project's prefix, so copies of a project share them",
    )
    .option('-p, --project-path [path]', pathGuideline)
    .option('-n, --lines <count>', 'How many records to print', count, 100)
    .option('--path', "Print the path of today's log file")
    .action((options: LogsCommandOptions) => {
      if (options.path) {
        console.log(systemLogFile());
        return;
      }
      const project = projectOf(options);
      const records = lastRecords(
        systemLogFiles(),
        options.lines,
        project?.prefix,
      );
      for (const record of records) {
        console.log(redactRecord(record));
      }
    });
  logs
    .command('report')
    .description(
      "Write a report for support to cyberismo-report-YYYY-MM-DD.txt in the log folder and print its path: versions, the operating system, the project and its modules, and the last 500 log records of the project (in a project, or with '-p'), or of any project outside one. Credentials in URLs are left out",
    )
    .action(() =>
      writeReport(logs.opts<LogsCommandOptions>(), program.version() ?? ''),
    );
  program.addCommand(logs);
}
