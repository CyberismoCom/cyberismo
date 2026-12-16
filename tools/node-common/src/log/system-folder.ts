// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import envPaths from 'env-paths';

import {
  configureLogging,
  type LogDestination,
  type LogLevel,
} from './logging.js';

// Days of log files kept, today's included.
const KEEP_DAYS = 14;

const DAILY_FILE = /^cyberismo-(\d{4}-\d{2}-\d{2})\.log$/;

// YYYY-MM-DD in local time.
function day(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

// The operating system's log folder, where `logToSystemFolder` logs.
function systemLogFolder(): string {
  return envPaths('cyberismo', { suffix: '' }).log;
}

/** The file `logToSystemFolder` logs to on `date`'s day, by default today. */
export function systemLogFile(
  date: Date = new Date(),
  folder: string = systemLogFolder(),
): string {
  return join(folder, `cyberismo-${day(date)}.log`);
}

/**
 * The support report for `date`'s day, by default today, beside the daily
 * log files: `cyberismo-report-YYYY-MM-DD.txt`.
 */
export function systemReportFile(
  date: Date = new Date(),
  folder: string = systemLogFolder(),
): string {
  return join(folder, `cyberismo-report-${day(date)}.txt`);
}

/**
 * The daily log files in the folder, newest first; none when the folder is
 * missing. Any other failure to read it is thrown.
 */
export function systemLogFiles(folder: string = systemLogFolder()): string[] {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return names
    .filter((name) => DAILY_FILE.test(name))
    .sort()
    .reverse()
    .map((name) => join(folder, name));
}

// Deletes the daily files older than KEEP_DAYS; never fails.
function deleteOldFiles(folder: string, today: Date) {
  const oldest = day(
    new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - KEEP_DAYS + 1,
    ),
  );
  try {
    for (const name of readdirSync(folder)) {
      const match = DAILY_FILE.exec(name);
      if (match && match[1] < oldest) {
        rmSync(join(folder, name), { force: true });
      }
    }
  } catch {
    // Old files are only clutter; logging goes on without the cleanup.
  }
}

/**
 * Logs at debug to the day's file, `cyberismo-YYYY-MM-DD.log`, in the
 * operating system's log folder, and to stderr at `stderrLevel` when given.
 * A process running past midnight moves to the new day's file. Deletes files
 * older than two weeks at start and at each new day. For local hosts: the CLI
 * and what it starts (app, MCP).
 * @param options.folder and options.now override the folder and clock, for
 * tests.
 */
export function logToSystemFolder(
  options: { stderrLevel?: LogLevel; folder?: string; now?: () => Date } = {},
): void {
  const folder = options.folder ?? systemLogFolder();
  const now = options.now ?? (() => new Date());
  let today = '';
  const file = () => {
    const date = now();
    if (day(date) !== today) {
      today = day(date);
      deleteOldFiles(folder, date);
    }
    return systemLogFile(date, folder);
  };
  const destinations: LogDestination[] = [{ file, level: 'debug' }];
  if (options.stderrLevel) {
    destinations.push({ stream: 'stderr', level: options.stderrLevel });
  }
  configureLogging(destinations);
}
