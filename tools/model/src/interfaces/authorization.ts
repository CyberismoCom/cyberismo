// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The actions operations need. data-handler declares the action each of its
// operations needs and checks it; hosts decide who may take which action.

/**
 * An action an operation needs.
 * - project.read: read the project: cards, resources, queries, reports,
 *   graphs, logic programs, exports and the installed modules
 * - cards.write: change the project's cards: create them from templates,
 *   edit, transition, move, link, label, attach, remove and import them
 * - configuration.write: change the project's definition (resources,
 *   template cards, modules, hubs, settings, versions, clean), and the
 *   lookups made to prepare such a change. A template's cards define every
 *   card created from it, so any write to one needs configuration.write
 *   instead of cards.write
 * - projects.create: create or clone a project; acts on a directory of
 *   projects, not on a project
 * - settings.write: read and change the instance settings, which can make
 *   projects read-only; acts on the whole instance, not on a project, and
 *   configuration.write does not cover it
 *
 * Names are dotted paths, and an action covers the actions under it: a
 * finer 'cards.write.transition' added later is taken by whoever may take
 * 'cards.write'.
 */
export type Action = ProjectAction | DirectoryAction;

/** The actions taken in one project. */
export const PROJECT_ACTIONS = [
  'project.read',
  'cards.write',
  'configuration.write',
] as const;

/** The actions taken on a directory of projects, outside any one project. */
export const DIRECTORY_ACTIONS = ['projects.create', 'settings.write'] as const;

/** An action taken in one project. */
export type ProjectAction = (typeof PROJECT_ACTIONS)[number];

/** An action taken on a directory of projects. */
export type DirectoryAction = (typeof DIRECTORY_ACTIONS)[number];

/** What one call of an operation asks the host's policy to allow. */
export interface ActionRequest {
  action: Action;
}

/**
 * True when whoever may take `granted` may take `requested`: it is the same
 * action, or one under it. '*' grants every action.
 */
export function actionCovers(granted: string, requested: string): boolean {
  return (
    granted === '*' ||
    granted === requested ||
    requested.startsWith(`${granted}.`)
  );
}
