// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { format } from 'node:util';
import type { Logger } from '@cyberismo/node-common/log';
import { logger as createLogger, Warn, type LoggerInterface } from 'vega-util';

/**
 * A Vega and Vega-Lite logger that writes to `logger` instead of the console.
 * It passes on errors and warnings unless its level is changed: the level of
 * Vega-Lite's default logger. A Vega View's default level is errors only, but
 * its warnings go to the log, not the console, so they are kept.
 */
export function vegaLogger(logger: Logger): LoggerInterface {
  return createLogger(Warn, undefined, (_method, level, args) => {
    const message = format(...args);
    switch (level) {
      case 'ERROR':
        return logger.error(message);
      case 'WARN':
        return logger.warn(message);
      case 'INFO':
        return logger.info(message);
      default:
        return logger.debug(message);
    }
  });
}
