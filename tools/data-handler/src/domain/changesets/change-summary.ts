// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ChangedFile } from '../../infra/git/git-history.js';
import { CONFIGURATION_FILE } from '../../infra/paths/project-paths.js';
import { compareText } from '../../shared/utils/common-utils.js';
import { CARD_METADATA_FILE } from '../../state/cards/card-tree-scan.js';
import { cardFileOf, resourceFileOf } from './card-paths.js';

/** What changed in a project between two commits, as its events name it. */
export interface ChangeSummary {
  /** Keys of the project's cards that exist after and changed, sorted. */
  updated: string[];
  /** Keys of the project's cards that existed before and do not after. */
  removed: string[];
  /** Names of the resources that changed, sorted; a template's cards too. */
  resources: string[];
  /** Whether the project's settings changed. */
  settings: boolean;
}

/**
 * What the changed files of a project amount to: the cards changed and
 * removed, the resources changed, and whether the settings changed. A card
 * whose metadata file is gone and not found elsewhere was removed; a card
 * moved to another folder was updated. A change to a template's card is a
 * change of the template.
 * @param files The changed files, relative to the project.
 * @param prefix Prefix of the project, which owns the local resources.
 */
export function changeSummary(
  files: ChangedFile[],
  prefix: string,
): ChangeSummary {
  const cards = new Set<string>();
  const gone = new Set<string>();
  const present = new Set<string>();
  const resources = new Set<string>();
  let settings = false;
  const visit = (path: string, side: 'before' | 'after') => {
    if (path === CONFIGURATION_FILE) {
      settings = true;
      return;
    }
    const card = cardFileOf(path);
    if (card && card.container === 'project') {
      cards.add(card.key);
      if (!card.attachment && card.file === CARD_METADATA_FILE) {
        (side === 'before' ? gone : present).add(card.key);
      }
      return;
    }
    const resource = resourceFileOf(path, prefix);
    if (resource) {
      resources.add(resource.name);
    }
  };
  for (const file of files) {
    switch (file.status) {
      case 'A':
        visit(file.path, 'after');
        break;
      case 'D':
        visit(file.path, 'before');
        break;
      case 'R':
        visit(file.from!, 'before');
        visit(file.path, 'after');
        break;
      default:
        visit(file.path, 'before');
        visit(file.path, 'after');
    }
  }
  const removed = [...gone].filter((key) => !present.has(key));
  const removedSet = new Set(removed);
  return {
    updated: [...cards].filter((key) => !removedSet.has(key)).sort(compareText),
    removed: removed.sort(compareText),
    resources: [...resources].sort(compareText),
    settings,
  };
}
