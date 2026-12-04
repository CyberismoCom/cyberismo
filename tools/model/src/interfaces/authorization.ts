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
 *   card created from it, so any write to one needs configuration.write on
 *   'templates' instead of cards.write
 * - projects.create: create or clone a project; acts on a directory of
 *   projects, not on a project
 *
 * Names are dotted paths, and an action covers the actions under it: a
 * finer 'cards.write.transition' added later is taken by whoever may take
 * 'cards.write'.
 */
export type Action =
  'project.read' | 'cards.write' | 'configuration.write' | 'projects.create';

/** An action, with what it acts on when a policy may care. */
export interface ActionRequest {
  action: Action;
  /**
   * For 'configuration.write': the plural type of the resource changed (e.g.
   * 'calculations'). Unset when the change is not to one type of resource.
   */
  resourceType?: string;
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
