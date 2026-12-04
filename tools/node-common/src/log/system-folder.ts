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
 * Deletes files older than two weeks. For local hosts: the CLI and what it
 * starts (app, MCP).
 * @param options.folder and options.now override the folder and date, for
 * tests.
 * @returns the day's file.
 */
export function logToSystemFolder(
  options: { stderrLevel?: LogLevel; folder?: string; now?: Date } = {},
): string {
  const folder = options.folder ?? envPaths('cyberismo', { suffix: '' }).log;
  const now = options.now ?? new Date();
  const file = join(folder, `cyberismo-${day(now)}.log`);
  const destinations: LogDestination[] = [{ file, level: 'debug' }];
  if (options.stderrLevel) {
    destinations.push({ stream: 'stderr', level: options.stderrLevel });
  }
  configureLogging(destinations);
  deleteOldFiles(folder, now);
  return file;
}
