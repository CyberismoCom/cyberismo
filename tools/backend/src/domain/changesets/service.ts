// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  ChangeSetsUnavailableError,
  type ChangeSets,
  type ProjectDirectory,
} from '@cyberismo/data-handler';
import { actorOf, identityOf } from '../../middleware/commandManager.js';
import type { UserInfo } from '../../types.js';

/**
 * The user's handle over the changesets of the project with `prefix`.
 * @throws ProjectNotFoundError if the directory has no such project.
 * @throws ChangeSetsUnavailableError if the project cannot have changesets.
 */
export async function changeSetsOf(
  directory: ProjectDirectory,
  prefix: string,
  user: UserInfo,
): Promise<ChangeSets> {
  const changeSets = await directory.changeSets?.(
    prefix,
    actorOf(user),
    identityOf(user),
  );
  if (!changeSets) {
    throw new ChangeSetsUnavailableError(prefix);
  }
  return changeSets;
}
