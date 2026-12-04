// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/**
 * Writes `value` as JSON to `path` so that a reader sees the old file or
 * the new one, never a part: the JSON goes to a file beside it, which then
 * replaces it. The folder is created if it is missing. Values are written
 * as they are; strings are not trimmed.
 * @param path File to write.
 * @param value What to write.
 */
export async function writeJsonAtomic(
  path: string,
  value: unknown,
): Promise<void> {
  const folder = dirname(path);
  await mkdir(folder, { recursive: true });
  const temporary = join(folder, `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * Reads a JSON file.
 * @param path File to read.
 * @returns what the file holds; undefined when there is no file.
 * @throws if the file cannot be read or is not JSON.
 */
export async function readJson<T>(path: string): Promise<T | undefined> {
  let text: string;
  try {
    text = await readFile(path, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
  return JSON.parse(text) as T;
}

/**
 * Deletes a file; nothing happens when there is none.
 * @param path File to delete.
 */
export async function removeFile(path: string): Promise<void> {
  await rm(path, { force: true });
}
