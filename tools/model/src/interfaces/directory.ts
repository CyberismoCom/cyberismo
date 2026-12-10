// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { DirectoryAction, ProjectAction } from './authorization.js';
import type { Warning } from './warnings.js';

/** A project of a directory, as its list gives it. */
export interface ProjectSummary {
  prefix: string;
  name: string;
  category?: string;
  description?: string;
}

/**
 * A project of a directory as the project list gives it to a user, with
 * the actions the user may take in it.
 */
export interface ProjectListing extends ProjectSummary {
  actions: ProjectAction[];
}

/**
 * The projects a user may read, and the actions the user may take outside
 * any one project.
 */
export interface ProjectList {
  projects: ProjectListing[];
  actions: DirectoryAction[];
  /** Whether the server serves a folder of projects, whoever the user is. */
  multiProject: boolean;
}

/** What a new project is created with. */
export interface CreateProjectParams {
  name: string;
  prefix: string;
  category?: string;
  description?: string;
  skipDefaultHub?: boolean;
}

/**
 * A created project. `failures` are steps after its files were written that
 * did not happen (the default hub not added); `warnings` did not stop
 * anything (a hub not fetched).
 */
export interface CreateProjectResult {
  path: string;
  prefix: string;
  failures: string[];
  warnings: Warning[];
}

/**
 * The projects a clone added, the prefixes it skipped as present, and the
 * cloned folders it skipped otherwise.
 */
export interface CloneProjectResult {
  projects: { prefix: string; name: string }[];
  skippedDuplicates?: string[];
  warnings: Warning[];
}
