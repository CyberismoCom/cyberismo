// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { pathForScope } from './api/changesets';
import { scopeBasePath } from './changesetScope';

/**
 * Goes back to the project from a changeset that was merged or discarded:
 * to the card that the page showed, if the project has it, else to the
 * project's cards.
 */
export async function leaveChangeSet(
  navigate: (path: string) => unknown,
  projectPrefix: string,
  cardKey?: string,
) {
  const project = { projectPrefix };
  const page = cardKey ? `/cards/${encodeURIComponent(cardKey)}` : '/cards';
  navigate(await pathForScope(`${scopeBasePath(project)}${page}`, project));
}
