// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdir, open } from 'node:fs/promises';
import { arch, release, type } from 'node:os';
import { dirname } from 'node:path';

import { Command, InvalidArgumentError } from 'commander';
import { errorFunction, type ProjectInfo } from '@cyberismo/data-handler';
import { parseRequestId } from '@cyberismo/model';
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
  type RecordFilter,
} from '../lib/log-records.js';
import { projectFolderOf, projectInfoOf } from '../lib/open.js';
import type { LogsCommandOptions } from '../options.js';

// Log records a report holds.
const REPORT_RECORDS = 500;

const DAY_MS = 24 * 60 * 60 * 1000;

function requestId(value: string): string {
  const id = parseRequestId(value);
  if (!id) {
    throw new InvalidArgumentError(
      'Not a request ID: 8 letters and digits, such as 7F3K-92QD.',
    );
  }
  return id;
}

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

// The records to look for: with '--request', the request's, of whichever
// project; otherwise those of `project`, or all outside a project.
function filterOf(
  options: LogsCommandOptions,
  project: ProjectInfo | undefined,
): RecordFilter | undefined {
  if (options.request) {
    return { requestId: options.request };
  }
  return project && { project: project.prefix };
}

// Whether the records of one request ID look like those of more than one
// request: of more than one project, or more than a day apart. An ID has
// only 40 bits, so two requests within the two weeks of logs may share one.
function looksLikeSeveralRequests(records: string[]): boolean {
  const projects = new Set<unknown>();
  let first = Infinity;
  let last = -Infinity;
  for (const line of records) {
    // `lastRecords` found each by parsing it.
    const { project, time } = JSON.parse(line);
    if (project !== undefined) projects.add(project);
    if (typeof time === 'number') {
      first = Math.min(first, time);
      last = Math.max(last, time);
    }
  }
  return projects.size > 1 || last - first > DAY_MS;
}

function warnIfSeveralRequests(records: string[]) {
  if (looksLikeSeveralRequests(records)) {
    console.error(
      'Warning: these records are of more than one project or more than a day apart; they may be of different requests that got the same ID',
    );
  }
}

async function writeReport(options: LogsCommandOptions, version: string) {
  const project = projectOf(options);
  const filter = filterOf(options, project);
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
  const records = lastRecords(systemLogFiles(), REPORT_RECORDS, filter);
  if (filter?.requestId) warnIfSeveralRequests(records);
  lines.push(
    '',
    filter?.requestId
      ? `Last ${records.length} log records of request ${filter.requestId}:`
      : project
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
      "Print the last log records of the project (in a project, or with '-p'); outside a project, the last records; with '--request', those of one request. Records are matched by the project's prefix, so copies of a project share them",
    )
    .option('-p, --project-path [path]', pathGuideline)
    .option('-n, --lines <count>', 'How many records to print', count, 100)
    .option('--path', "Print the path of today's log file")
    .option(
      '--request <id>',
      'Print the records of the request with this ID (e.g. 7F3K-92QD), of any project',
      requestId,
    )
    .action((options: LogsCommandOptions) => {
      if (options.path) {
        console.log(systemLogFile());
        return;
      }
      const project = options.request ? undefined : projectOf(options);
      const records = lastRecords(
        systemLogFiles(),
        options.lines ?? 100,
        filterOf(options, project),
      );
      if (options.request) warnIfSeveralRequests(records);
      for (const record of records) {
        console.log(redactRecord(record));
      }
    });
  logs
    .command('report')
    .description(
      "Write a report for support to cyberismo-report-YYYY-MM-DD.txt in the log folder and print its path: versions, the operating system, the project and its modules, and the last 500 log records of the project, or with '--request', of that request. Credentials in URLs are left out",
    )
    .action(() =>
      writeReport(logs.opts<LogsCommandOptions>(), program.version() ?? ''),
    );
  program.addCommand(logs);
}
