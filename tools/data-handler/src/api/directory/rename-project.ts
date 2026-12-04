// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { type Checkout } from '../../state/checkout/checkout.js';
import { checkoutOf } from '../../state/checkout/internal.js';
import type { Workspace } from '../workspace.js';
import { renameProjectPrefix } from './prefix-rename.js';
import { write } from '../../infra/tx/rw-lock.js';
import { notInChangeSet } from '../../infra/changesets/blocked.js';
import { ChangeSetStore } from '../../infra/changesets/store.js';
import { ChangeSetsOpenError } from '../../shared/exceptions/index.js';
import { tagMethod } from '../../shared/utils/method-tags.js';
import type { ActorRef, CommitIdentity } from '@cyberismo/model';

/** Tag of a method that is refused while changesets are open. */
const NOT_WITH_OPEN_CHANGESETS = Symbol('notWithOpenChangeSets');

/**
 * Refuses the method while the project has open changesets, which were
 * started from the project under its current prefix. Put it both above and
 * below `@write`. Above, it refuses before the write's record, as a refusal
 * must: the rollback of a failed write would erase the project's changes
 * that are not committed. Below, the check runs holding the project's write
 * lock, which a start also holds while it saves its record, so that no
 * changeset starts between the check and the method. It reads the records
 * without taking a turn with the project's changeset management: a start
 * takes that turn before the write lock, and a rename inside a write would
 * wait for it the other way round.
 */
function notWithOpenChangeSets<Args extends unknown[], Return>(
  target: (this: PrefixRename, ...args: Args) => Promise<Return>,
): (this: PrefixRename, ...args: Args) => Promise<Return> {
  const wrapper = async function (this: PrefixRename, ...args: Args) {
    const store = await ChangeSetStore.forProject(this.path);
    const open = (await store?.openIds()) ?? [];
    if (open.length > 0) {
      throw new ChangeSetsOpenError(open);
    }
    return target.call(this, ...args);
  };
  tagMethod(wrapper, target, NOT_WITH_OPEN_CHANGESETS);
  return wrapper;
}

/**
 * Handles the 'rename' command: an authoring helper that changes a project's
 * card-key prefix and every reference to it.
 *
 * The prefix is a published module's identity, so this is not a change
 * consumers can migrate: it is refused once the project has a version,
 * unless forced. A forced rename makes the next published version a new
 * module, and consumers cannot update to it from the old one.
 */
export class PrefixRename {
  private readonly checkout: Checkout;
  public readonly actor: ActorRef;
  public readonly identity?: CommitIdentity;

  /** Acts on the handle's project as its actor. */
  constructor(ws: Workspace) {
    this.checkout = checkoutOf(ws);
    this.actor = ws.actor;
    this.identity = ws.identity;
  }

  /** Folder of the project. */
  public get path(): string {
    return this.checkout.basePath;
  }

  /**
   * Renames project prefix.
   * @throws if trying to use empty 'to'
   * @throws if trying to rename with the current name
   * @throws if the new prefix is not a valid prefix
   * @throws if the project has published a version and `force` is not set
   * @throws ChangeSetsOpenError if the project has open changesets
   * @param to New project prefix
   * @param force Rename even though a version has been published
   */
  @notInChangeSet('Rename project prefix')
  @notWithOpenChangeSets
  @write((to) => `Rename project prefix to ${to}`)
  @notWithOpenChangeSets
  public async rename(to: string, force = false) {
    if (!to) {
      throw new Error(`Input validation error: empty 'to' is not allowed`);
    }
    const published = this.checkout.configuration.version;
    if (published && !force) {
      throw new Error(
        `Project prefix '${this.checkout.projectPrefix}' is this module's ` +
          `identity and was fixed when version ${published} was published. ` +
          `Consumers reference every resource and card key by that prefix, ` +
          `so a renamed module is a new module. Create a new module, or run ` +
          `'cyberismo rename ${to} --force' to rename this one; consumers ` +
          `must then install it and remove the old one.`,
      );
    }
    await renameProjectPrefix(this.checkout, to);
  }
}

/** Renames the project's prefix as the handle's actor; see PrefixRename. */
export function renameProject(
  ws: Workspace,
  newPrefix: string,
  { force = false }: { force?: boolean } = {},
): Promise<void> {
  return new PrefixRename(ws).rename(newPrefix, force);
}
