// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readJsonFile, readJsonFileSync } from '../../shared/utils/json.js';
import { ProjectPaths } from './project-paths.js';

import type { ProjectSettings } from '@cyberismo/model';

/**
 * Filesystem-safe component: alphanumerics, underscore and hyphen, starting
 * with an alphanumeric. Rejects path separators, `.`, `..`, null bytes, and
 * anything else that could escape a join() when the value is used as a
 * path fragment (a `cardKeyPrefix` for a project, or a child module name).
 */
const SAFE_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

function assertSafeName(name: unknown, origin: string): void {
  if (typeof name !== 'string' || !SAFE_NAME_PATTERN.test(name)) {
    throw new Error(
      `Invalid name ${JSON.stringify(name)} in '${origin}': must match ${SAFE_NAME_PATTERN.source}`,
    );
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Shared reader for any `cardsConfig.json` — the project's own, an installed
 * module's, or a freshly fetched module's. The on-disk shape is identical
 * across all three; only the write semantics differ (only the project's
 * own config is mutable, via `ProjectConfiguration`).
 *
 * Enforces the contract of {@link parseCardsConfig}.
 *
 * Callers pass the explicit path to `cardsConfig.json` because the file's
 * location relative to a project root differs by context: the project's
 * own and fetched-module copies live under `.cards/local/`, while
 * installed modules have it directly under `.cards/modules/<name>/`.
 *
 * @throws if the file is missing, empty, or not valid JSON, or if
 *         {@link parseCardsConfig} refuses its content.
 */
export async function readCardsConfig(
  configPath: string,
): Promise<ProjectSettings> {
  return parseCardsConfig(await readJsonFile(configPath), configPath);
}

/**
 * Read a fetched or installed module's `cardsConfig.json` from its base
 * directory, resolving the path that {@link readCardsConfig} expects.
 *
 * @throws if the file does not exist or is empty, or if any name fails
 *         filesystem-safety validation.
 */
export async function readModuleConfig(
  basePath: string,
): Promise<ProjectSettings> {
  return readCardsConfig(new ProjectPaths(basePath).configurationFile);
}

/** Synchronous variant of {@link readCardsConfig}. */
export function readCardsConfigSync(configPath: string): ProjectSettings {
  return parseCardsConfig(readJsonFileSync(configPath), configPath);
}

/**
 * Checks parsed `cardsConfig.json` content, for a caller that read it some
 * other way than from a file (e.g. from git).
 *
 * Enforces the universal contract: the content is an object, `cardKeyPrefix`
 * and `name` are present, and every name (including child module names) is
 * a filesystem-safe component so the value can be trusted as a path
 * fragment.
 *
 * @param content parsed JSON content
 * @param origin where the content came from, for error messages
 * @throws if the content breaks the contract
 */
export function parseCardsConfig(
  content: unknown,
  origin: string,
): ProjectSettings {
  if (!isObject(content)) {
    throw new Error(`Configuration '${origin}' is not a JSON object`);
  }
  if (
    typeof content.cardKeyPrefix !== 'string' ||
    !content.cardKeyPrefix ||
    typeof content.name !== 'string' ||
    !content.name
  ) {
    throw new Error(
      `Configuration file '${origin}' is missing required 'cardKeyPrefix' or 'name'`,
    );
  }
  assertSafeName(content.cardKeyPrefix, origin);
  const modules = content.modules ?? [];
  if (!Array.isArray(modules)) {
    throw new Error(
      `Configuration '${origin}' has a 'modules' that is not a list`,
    );
  }
  for (const child of modules) {
    if (!isObject(child)) {
      throw new Error(
        `Configuration '${origin}' has a module entry that is not an object`,
      );
    }
    // An entry without a name declares no module and is skipped by readers.
    if (child.name) {
      assertSafeName(child.name, origin);
    }
  }
  return content as unknown as ProjectSettings;
}
