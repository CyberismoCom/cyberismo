// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { StoredModuleSetting } from '@cyberismo/model';

import { readCardsConfigSync } from '../../infra/paths/cards-config.js';
import { ProjectPaths } from '../../infra/paths/project-paths.js';

/** What a project's configuration says of it. */
export interface ProjectInfo {
  prefix: string;
  name: string;
  schemaVersion?: number;
  /** The installed modules as configured; a location may hold credentials. */
  modules: Pick<StoredModuleSetting, 'name' | 'version' | 'location'>[];
}

/**
 * What the configuration of the project at `path` says of it, read without
 * opening the project, so also of a project that does not open: for a host
 * that labels its logs with the project or reports on it.
 * @throws if the configuration is missing or invalid.
 */
export function projectInfoAt(path: string): ProjectInfo {
  const config = readCardsConfigSync(new ProjectPaths(path).configurationFile);
  return {
    prefix: config.cardKeyPrefix,
    name: config.name,
    schemaVersion: config.schemaVersion,
    modules: config.modules.map(({ name, version, location }) => ({
      name,
      version,
      location,
    })),
  };
}
