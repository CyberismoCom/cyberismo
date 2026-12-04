// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import mime from 'mime-types';
import {
  ChangeSetsUnavailableError,
  type ChangeSets,
  type ProjectDirectory,
} from '@cyberismo/data-handler';
import { actorOf } from '../../middleware/commandManager.js';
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
  const changeSets = await directory.changeSets?.(prefix, actorOf(user), {
    name: user.name,
    email: user.email,
  });
  if (!changeSets) {
    throw new ChangeSetsUnavailableError(prefix);
  }
  return changeSets;
}

/** An attachment of a card diff: its bytes, file name and media type. */
export interface AttachmentBlob {
  bytes: Buffer;
  name: string;
  mimeType: string;
}

/**
 * The attachment of a changed card with object id `oid`, as its card diff
 * names it.
 * @throws ChangeSetNotFoundError, CardUnchangedError
 * @throws AttachmentNotFoundError if the card diff has no attachment with
 *   that object id.
 */
export async function attachmentOf(
  changeSets: ChangeSets,
  id: string,
  cardKey: string,
  oid: string,
): Promise<AttachmentBlob> {
  const bytes = await changeSets.attachment(id, cardKey, oid);
  const { attachments } = await changeSets.cardDiff(id, cardKey);
  const name =
    attachments.find(({ before, after }) => before === oid || after === oid)
      ?.name ?? oid;
  return {
    bytes,
    name,
    mimeType: mime.lookup(name) || 'application/octet-stream',
  };
}
