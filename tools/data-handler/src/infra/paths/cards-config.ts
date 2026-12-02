// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readJsonFile, readJsonFileSync } from '../../shared/utils/json.js';
import { ProjectPaths } from './project-paths.js';

import { projectSettingsSchema, type ProjectSettings } from '@cyberismo/model';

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
 * @throws if the file does not exist or is empty, or if
 *         {@link parseCardsConfig} refuses its content.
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
 * Checks parsed `cardsConfig.json` content against `projectSettingsSchema`,
 * for every reader of the file and for a caller that read it some other way
 * (e.g. from git).
 *
 * The prefix and every module name must be valid project prefixes, so they
 * can be trusted as path segments. Fields older configs lack get their
 * defaults, and unknown fields are kept.
 *
 * @param content parsed JSON content
 * @param origin where the content came from, for error messages
 * @returns the settings, with defaults filled in
 * @throws if the content does not match the schema
 */
export function parseCardsConfig(
  content: unknown,
  origin: string,
): ProjectSettings {
  const result = projectSettingsSchema.safeParse(content);
  if (!result.success) {
    const issues = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    throw new Error(`Invalid configuration '${origin}': ${issues.join('; ')}`);
  }
  return result.data;
}
