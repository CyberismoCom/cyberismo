// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { checkoutOf } from '../../state/checkout/internal.js';
import { renameProjectPrefix } from '../../domain/project/index.js';
import type { Workspace } from '../workspace.js';
import { demandOf } from '../authorization.js';

/**
 * Changes the project's card-key prefix and every reference to it, as the
 * handle's actor: an authoring helper (see renameProjectPrefix).
 *
 * The prefix is a published module's identity, so this is not a change
 * consumers can migrate: it is refused once the project has a version,
 * unless forced. A forced rename makes the next published version a new
 * module, and consumers cannot update to it from the old one.
 * Needs 'configuration.write' of the handle's permits.
 * @param options.force Rename even though a version has been published.
 * @throws ActionDeniedError if the handle's permits do not allow it.
 * @throws if `newPrefix` is empty, is the current prefix or is not a valid
 *   prefix, or if the project has published a version and `force` is not
 *   set.
 */
export async function renameProject(
  ws: Workspace,
  newPrefix: string,
  { force = false }: { force?: boolean } = {},
): Promise<void> {
  demandOf(ws, { action: 'configuration.write' });
  await ws.atomic(
    () => renameProjectPrefix(checkoutOf(ws), newPrefix, { force }),
    `Rename project prefix to ${newPrefix}`,
  );
}
