// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import pino from 'pino';

import { contextMixin } from './context.js';
import type { DestinationStream, Level as LogLevel, Logger } from 'pino';

export type { Logger, LogLevel };

// A record, so that the compiler asks for a level pino adds.
const levels: Record<LogLevel, true> = {
  trace: true,
  debug: true,
  info: true,
  warn: true,
  error: true,
  fatal: true,
};

/** The levels a destination can log at, lowest first. */
export const LOG_LEVELS = Object.keys(levels) as readonly LogLevel[];

/** Whether `value` names a level, exactly as LOG_LEVELS spells it. */
export function isLogLevel(value: string): value is LogLevel {
  return Object.hasOwn(levels, value);
}

export type LogDestination =
  /** `file` names the file per record; a new name opens it. */
  | { file: () => string; level?: LogLevel }
  | { stream: 'stdout' | 'stderr' | DestinationStream; level?: LogLevel };

interface Failable {
  failed(): boolean;
}

interface Closable {
  end(): void;
}

let state: { root: Logger; generation: number } = {
  root: pino({ level: 'silent' }),
  generation: 0,
};
let openFiles: Closable[] = [];

function openOne(file: string): DestinationStream & Closable & Failable {
  mkdirSync(dirname(file), { recursive: true });
  const destination = pino.destination({
    dest: file,
    sync: true,
    append: true,
  });
  // Logging must never take the process down. A failed write marks the
  // file failed, so that `openFile` closes it and tries again later.
  let failed = false;
  destination.on('error', () => {
    failed = true;
  });
  return {
    write: (chunk) => {
      if (failed) return;
      try {
        destination.write(chunk);
      } catch {
        failed = true;
      }
    },
    end: () => destination.end(),
    failed: () => failed,
  };
}

const closed: DestinationStream & Closable & Failable = {
  write: () => {},
  end: () => {},
  failed: () => false,
};

// How long a file that failed stays closed before a write retries it. A file
// fails when it cannot be opened or, where the open succeeds (Windows opens a
// folder), when a write to it fails.
const REOPEN_DELAY_MS = 60_000;

function openFile(file: () => string): DestinationStream & Closable {
  let name = file();
  let current = closed;
  let reopenAt = 0;
  const open = () => {
    try {
      current = openOne(name);
    } catch {
      current = closed;
      reopenAt = Date.now() + REOPEN_DELAY_MS;
    }
  };
  open();
  return {
    write: (chunk) => {
      const next = file();
      if (next !== name || (current === closed && Date.now() >= reopenAt)) {
        current.end();
        name = next;
        open();
      }
      current.write(chunk);
      if (current.failed()) {
        current.end();
        current = closed;
        reopenAt = Date.now() + REOPEN_DELAY_MS;
      }
    },
    end: () => current.end(),
  };
}

/**
 * Replaces the process's log destinations. `level` defaults to 'trace'.
 * Every record carries `base`, alongside pino's `pid` and `hostname`.
 */
export function configureLogging(
  destinations: LogDestination[],
  base?: Record<string, unknown>,
): void {
  for (const file of openFiles) file.end();
  openFiles = [];

  const streams: { level: LogLevel; stream: DestinationStream }[] = [];
  for (const destination of destinations) {
    const level = destination.level ?? 'trace';
    try {
      if ('file' in destination) {
        const stream = openFile(destination.file);
        openFiles.push(stream);
        streams.push({ level, stream });
      } else if (destination.stream === 'stdout') {
        streams.push({
          level,
          stream: pino.destination({ fd: 1, sync: true }),
        });
      } else if (destination.stream === 'stderr') {
        streams.push({
          level,
          stream: pino.destination({ fd: 2, sync: true }),
        });
      } else {
        streams.push({ level, stream: destination.stream });
      }
    } catch {
      // An unusable destination is dropped; the others still log.
    }
  }

  const root =
    streams.length === 0
      ? pino({ level: 'silent' })
      : pino(
          {
            // data-handler logs errors under `error` as well as pino's `err`;
            // without a serializer an Error there is written as `{}`.
            mixin: contextMixin,
            serializers: {
              err: pino.stdSerializers.err,
              error: pino.stdSerializers.err,
            },
            level: streams.reduce(
              (lowest, s) =>
                pino.levels.values[s.level] < pino.levels.values[lowest]
                  ? s.level
                  : lowest,
              streams[0].level,
            ),
          },
          pino.multistream(streams),
        );
  state = {
    root: base ? root.child(base) : root,
    generation: state.generation + 1,
  };
}

/** A handle that resolves the current destinations each time it logs. */
export function getLogger(bindings?: Record<string, unknown>): Logger {
  let cached: { generation: number; logger: Logger } | undefined;
  const resolve = (): Logger => {
    if (!bindings) return state.root;
    if (cached?.generation !== state.generation) {
      cached = {
        generation: state.generation,
        logger: state.root.child(bindings),
      };
    }
    return cached.logger;
  };
  return new Proxy({} as Logger, {
    get(_, property) {
      const logger = resolve();
      const value = Reflect.get(logger, property, logger);
      return typeof value === 'function' ? value.bind(logger) : value;
    },
  });
}
