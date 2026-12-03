// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { configureLogging, type LogLevel } from './logging.js';

/**
 * Logs records at `level` and above as JSON lines, one per `write`, to
 * `stream`, by default stdout. Never writes files. For hosts that collect
 * output themselves: a server in a container, or a program that embeds the
 * backend and passes its own stream.
 */
export function logToStream(
  options: { stream?: { write(line: string): void }; level?: LogLevel } = {},
): void {
  configureLogging([
    { stream: options.stream ?? 'stdout', level: options.level ?? 'info' },
  ]);
}
