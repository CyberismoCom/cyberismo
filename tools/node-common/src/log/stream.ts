// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { configureLogging, type LogLevel } from './logging.js';

/**
 * Logs records at `level` and above as JSON lines, one per `write`, to
 * `stream`, by default stdout. Never writes files. For hosts that collect
 * output themselves: a server in a container, or a program that embeds the
 * backend and passes its own stream. Every record carries `base`, such as
 * `{ service: 'app' }` to tell this process's records from another's.
 */
export function logToStream(
  options: {
    stream?: { write(line: string): void };
    level?: LogLevel;
    base?: Record<string, unknown>;
  } = {},
): void {
  configureLogging(
    [{ stream: options.stream ?? 'stdout', level: options.level ?? 'info' }],
    options.base,
  );
}
