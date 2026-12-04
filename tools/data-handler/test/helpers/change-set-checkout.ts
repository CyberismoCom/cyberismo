// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { simpleGit } from 'simple-git';

import type { ActorRef, CommitIdentity } from '@cyberismo/model';
import type { Workspace, WorkspaceOptions } from '../../src/api/workspace.js';
import { ChangeSetStore } from '../../src/infra/changesets/store.js';
import type { StepJournal } from '../../src/infra/changesets/step-journal.js';
import { GitRepository } from '../../src/infra/git/git-repository.js';
import type { ChangeSetBinding } from '../../src/state/checkout/change-set-binding.js';
import type { Checkout } from '../../src/state/checkout/checkout.js';
import { checkoutOf } from '../../src/state/checkout/internal.js';
import { openTestWorkspace } from './open-test-workspace.js';

/** A checkout bound to a changeset, and what the binding writes to. */
export interface ChangeSetCheckout {
  ws: Workspace;
  checkout: Checkout;
  binding: ChangeSetBinding;
  journal: StepJournal;
  store: ChangeSetStore;
}

/**
 * Opens the project at `path`, a git repository, as the checkout of a
 * changeset: on the changeset's branch, created from HEAD unless it is
 * checked out already, with a binding whose step files go to the
 * repository's changeset store. The system acts unless an actor is given.
 */
export async function openChangeSetCheckout(
  path: string,
  {
    id = 'cs000001',
    actor,
    identity,
    ...options
  }: WorkspaceOptions & {
    id?: string;
    actor?: ActorRef;
    identity?: CommitIdentity;
  } = {},
): Promise<ChangeSetCheckout> {
  const repository = new GitRepository(path);
  const branch = `cyberismo/changesets/${id}`;
  if ((await repository.currentBranch()) !== branch) {
    await simpleGit(path).raw(['switch', '-c', branch]);
  }
  const store = ChangeSetStore.of(
    await repository.commonDir(),
    await repository.pathInRepo(),
  );
  const binding: ChangeSetBinding = {
    id,
    journal: store.journal(id),
    rebuilding: false,
  };
  const ws = await openTestWorkspace(path, {
    ...options,
    actor,
    identity,
    changeSet: binding,
  });
  return {
    ws,
    checkout: checkoutOf(ws),
    binding,
    journal: binding.journal,
    store,
  };
}
