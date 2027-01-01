// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

const CHUNK = 64 * 1024;
const NEWLINE = 0x0a;

// The non-empty lines of `file`, last first, read from the end in chunks;
// none when it is missing, as the cleanup of old files may delete it after
// it was listed. Any other failure to open it is thrown.
function* linesBackwards(file: string): Generator<string> {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  try {
    const chunk = Buffer.alloc(CHUNK);
    let position = fstatSync(fd).size;
    let rest = Buffer.alloc(0);
    while (position > 0) {
      const size = Math.min(CHUNK, position);
      position -= size;
      readSync(fd, chunk, 0, size, position);
      const buffer = Buffer.concat([chunk.subarray(0, size), rest]);
      let end = buffer.length;
      for (let i = buffer.length - 1; i >= 0; i--) {
        if (buffer[i] === NEWLINE) {
          if (end > i + 1) yield buffer.toString('utf8', i + 1, end);
          end = i;
        }
      }
      rest = buffer.subarray(0, end);
    }
    if (rest.length > 0) yield rest.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

type LogRecord = Record<string, unknown>;

// `line` as a record: a JSON object; undefined when it is not one.
function recordOf(line: string): LogRecord | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as LogRecord)
      : undefined;
  } catch {
    return undefined;
  }
}

// `line` as a record of the project `prefix` when given; undefined when it
// is not one. Lines of other projects are skipped without parsing them.
function recordIn(line: string, prefix?: string): LogRecord | undefined {
  if (prefix === undefined) return recordOf(line);
  if (!line.includes(`"project":${JSON.stringify(prefix)}`)) return undefined;
  const record = recordOf(line);
  return record?.project === prefix ? record : undefined;
}

/**
 * The last `count` log records of `files` (newest first), oldest first;
 * only those of the project `prefix` when given. Lines that are not JSON
 * objects are skipped. Reads each file from its end and stops once it has
 * enough.
 */
export function lastRecords(
  files: string[],
  count: number,
  prefix?: string,
): LogRecord[] {
  const found: LogRecord[] = [];
  for (const file of files) {
    for (const line of linesBackwards(file)) {
      if (found.length >= count) break;
      const record = recordIn(line, prefix);
      if (record) found.push(record);
    }
    if (found.length >= count) break;
  }
  return found.reverse();
}

// The user information of a URL (`scheme://user:secret@`): everything up to
// the last '@' before the path, as a password may hold any character but '/'.
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/]*@/gi;

/** `text` with the credentials of the URLs in it replaced by `***`. */
export function redactCredentials(text: string): string {
  return text.replace(URL_CREDENTIALS, '$1***@');
}

function redactValue(value: unknown): unknown {
  if (typeof value === 'string') return redactCredentials(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactValue(item)]),
    );
  }
  return value;
}

/**
 * `record` as a line, with the credentials in its string values replaced by
 * `***`. Redacting each value keeps a password with a '"' from reaching into
 * the next field of the record.
 */
export function redactRecord(record: LogRecord): string {
  return JSON.stringify(redactValue(record));
}
