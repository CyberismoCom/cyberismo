// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { DirectoryAction, ProjectAction } from './authorization.js';

/** A project of a directory, as its list gives it. */
export interface ProjectSummary {
  prefix: string;
  name: string;
  category?: string;
  description?: string;
}

/**
 * That a project, or the whole instance, is read-only, and who made it so:
 * the host that runs the instance, or the instance's administrators.
 */
export interface ReadOnly {
  by: 'host' | 'admin';
}

/**
 * A project of a directory as the project list gives it to a user, with
 * the actions the user may take in it.
 */
export interface ProjectListing extends ProjectSummary {
  actions: ProjectAction[];
  /**
   * Set when the project is read-only, by itself or with the instance: what
   * the host supplied, for showing it. `actions` says what the user may do.
   */
  readOnly?: ReadOnly;
}

/**
 * The projects a user may read, and the actions the user may take outside
 * any one project.
 */
export interface ProjectList {
  projects: ProjectListing[];
  actions: DirectoryAction[];
  /**
   * Set when the whole instance is read-only, for showing it; only to a user
   * who may read a project or take an action outside one.
   */
  readOnly?: ReadOnly;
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
  warnings: string[];
}

/** The projects a clone added, and the prefixes it skipped as present. */
export interface CloneProjectResult {
  projects: { prefix: string; name: string }[];
  skippedDuplicates?: string[];
}
