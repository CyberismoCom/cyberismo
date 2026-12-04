// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { type FileHandle, readFile, writeFile } from 'node:fs/promises';

/**
 * Escapes a string for use as a JSON string value.
 * Escapes double quotes, backslashes, and control characters.
 * @param content The string to escape
 * @returns The escaped string suitable for use in JSON
 */
export function escapeJsonString(content: string): string {
  return JSON.stringify(content).slice(1, -1);
}

/**
 * Format an object with JSON.stringify
 *
 * The purpose of this function is to format the JSON output in a centralised function
 * so that the format can be controlled in a single location.
 *
 * @param json JSON object to format.
 * @returns Formatted JSON string
 */
export function formatJson(json: object) {
  return JSON.stringify(json, trimReplacer, 4);
}

/**
 * Handles reading of a JSON file.
 * @param file file name (and path) to read.
 * @returns Parsed JSON content.
 * @throws if file is not found, or file is not a JSON file.
 */
export function readJsonFileSync(file: string) {
  try {
    const raw = readFileSync(file, { flag: 'rs', encoding: 'utf-8' });
    const returnValue = JSON.parse(raw);
    return returnValue;
  } catch (error) {
    if (error instanceof Error) {
      throw new Error(`Invalid JSON in file '${file}': ${error.message}`, {
        cause: error,
      });
    }
  }
}

/**
 * Handles reading of a JSON file.
 * @param file file name (and path) to read.
 * @returns Parsed JSON content.
 * @throws if file is not found, or file is not a JSON file.
 */
export async function readJsonFile(file: string) {
  try {
    const raw = await readFile(file, { encoding: 'utf-8' });
    return JSON.parse(raw);
  } catch (error) {
    if (error instanceof Error) {
      throw new Error(`Invalid JSON in file '${file}': ${error.message}`, {
        cause: error,
      });
    }
  }
}

/**
 * Reads a JSON file that may be missing.
 * @param file file name (and path) to read.
 * @returns Parsed JSON content; undefined when there is no file.
 * @throws if the file cannot be read, or is not a JSON file.
 */
export async function readJsonFileIfExists<T>(
  file: string,
): Promise<T | undefined> {
  let raw: string;
  try {
    raw = await readFile(file, { encoding: 'utf-8' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
  return JSON.parse(raw) as T;
}

/**
 * Reads ADOC file.
 * @param file file name (and path) to read.
 * @returns ADOC file content.
 * @throws if file is not found.
 */
export function readADocFileSync(file: string) {
  try {
    const raw = readFileSync(file, { encoding: 'utf-8' });
    return raw;
  } catch {
    throw new Error(`Adoc file '${file}' not found`);
  }
}

/**
 * Removes leading or trailing whitespace
 * Can be passed to JSON.stringify method
 * @param _ First parameter is key of object, but it is not used
 * @param value Value of the json object
 * @returns JSON object with values trimmed for leading or trailing white space.
 */
export function trimReplacer(_: string, value: unknown) {
  if (typeof value === 'string') {
    return value.trim();
  }
  return value;
}

/**
 * Writes and formats a JSON file.
 * @param filename file name (and path) to write.
 * @param json JSON object to format.
 * @throws if the file cannot be written.
 */
export async function writeJsonFile(
  filename: string | FileHandle,
  json: object,
): Promise<void> {
  await writeFile(filename, formatJson(json));
}

/**
 * Writes and formats a JSON file, unless it already exists.
 * @param filename file name (and path) to write.
 * @param json JSON object to format.
 * @returns true if the file was written; false if it already existed.
 * @throws if the file cannot be written for any other reason.
 */
export async function writeJsonFileIfAbsent(
  filename: string,
  json: object,
): Promise<boolean> {
  try {
    await writeFile(filename, formatJson(json), { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
      return false;
    }
    throw error;
  }
}
