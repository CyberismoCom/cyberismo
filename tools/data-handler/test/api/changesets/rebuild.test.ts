// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { simpleGit } from 'simple-git';

import type { Step } from '@cyberismo/model';
import {
  rebuild,
  type RebuildOptions,
} from '../../../src/api/changesets/rebuild.js';
import { GitHistory } from '../../../src/infra/git/git-history.js';
import { GitManager } from '../../../src/infra/git/git-manager.js';
import { GitRepository } from '../../../src/infra/git/git-repository.js';
import { Cards } from '../../../src/api/cards.js';
import {
  CardNotFoundError,
  ChangeSetBusyError,
  ChangeSetUnrecordedError,
  PermissionDeniedError,
} from '../../../src/shared/exceptions/index.js';
import { flow } from '../../domain/cards/fixture.js';
import {
  openChangeSetCheckout,
  type ChangeSetCheckout,
} from '../../helpers/change-set-checkout.js';
import { buildProject } from '../../helpers/project-builder.js';

const SINGLE = 'test/templates/single';
const BRANCH = 'cyberismo/changesets/cs000001';

const actor = { kind: 'user', id: 'writer', name: 'Writer' } as const;
const author = { name: 'Writer', email: 'writer@example.com' };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Opened extends ChangeSetCheckout {
  path: string;
  base: string;
  /** Card A, at the root. */
  A: string;
  history: GitHistory;
  steps(): Promise<Step[]>;
  /** What a rebuild must leave as it was when it does not move the branch. */
  state(): Promise<{
    branch: string | undefined;
    head: string;
    tree: string;
    stepFiles: string[];
    dirty: boolean;
  }>;
}

// A changeset with two steps: one creates a card under A, the next edits
// that card.
async function open(): Promise<Opened & { created: string }> {
  const project = await buildProject({
    git: true,
    workflows: [flow],
    cardTypes: [{ name: 'page' }],
    cards: [{ title: 'A' }],
    templates: [{ name: 'single', cards: [{ title: 'one' }] }],
  });
  cleanups.push(project.cleanup);
  const git = simpleGit(project.path);
  const base = (await git.revparse(['HEAD'])).trim();
  const opened = await openChangeSetCheckout(project.path, {
    actor,
    identity: author,
  });
  cleanups.push(() => opened.checkout.dispose());
  const [A] = project.keys;
  const history = new GitHistory(project.path);
  const [card] = await opened.ws.cards.create(SINGLE, A);
  await opened.ws.cards.edit(card.key, 'Edited\n');
  return {
    ...opened,
    path: project.path,
    base,
    A,
    created: card.key,
    history,
    steps: async () => {
      const steps: Step[] = [];
      for (const sha of await history.commits(
        base,
        await history.headCommit(),
      )) {
        steps.push((await opened.journal.step(sha))!);
      }
      return steps;
    },
    state: async () => ({
      branch: await new GitRepository(project.path).currentBranch(),
      head: await history.headCommit(),
      tree: (await git.revparse(['HEAD^{tree}'])).trim(),
      stepFiles: await opened.journal.commits(),
      dirty: await opened.checkout.git.hasUncommittedChanges(),
    }),
  };
}

// Rebuilds the changeset onto its own base.
function rebuildOf(opened: Opened, options: Partial<RebuildOptions> = {}) {
  return rebuild(opened.checkout, {
    base: opened.base,
    onto: opened.base,
    mode: 'revert',
    actor,
    ...options,
  });
}

describe('rebuild', { timeout: 60_000 }, () => {
  it('stops with a question for an op that cannot be made again, leaving the changeset as it was', async () => {
    const opened = await open();
    const [, edit] = await opened.steps();
    const before = await opened.state();
    const events: unknown[] = [];
    opened.checkout.changeFeed.subscribe((event) => events.push(event));
    vi.spyOn(Cards.prototype, 'edit').mockRejectedValueOnce(
      new CardNotFoundError(opened.created),
    );

    const result = await rebuildOf(opened);

    expect(result).toMatchObject({
      status: 'stopped',
      questions: [
        {
          id: `missing:op:${edit.ops[0].id}`,
          reason: 'missing',
          card: opened.created,
          ops: [{ op: edit.ops[0].id, step: edit.id, kind: 'cards.edit' }],
          choices: ['skip'],
          canApply: false,
          position: { step: 2, steps: 2 },
        },
      ],
      progress: { steps: 2, ops: 2 },
    });
    expect(await opened.state()).toEqual(before);
    expect(opened.binding).toMatchObject({ rebuilding: false });
    expect(opened.binding.gate).toBeUndefined();
    // The checkout reads the branch again, and its listeners are told so.
    expect(opened.checkout.keyRegistry.has(opened.created)).toBe(true);
    expect(events).toEqual([expect.objectContaining({ cause: 'update' })]);
  });

  it('skips an op the question was answered for, and leaves out a step with no ops left', async () => {
    const opened = await open();
    const [create, edit] = await opened.steps();
    vi.spyOn(Cards.prototype, 'edit').mockRejectedValue(
      new CardNotFoundError(opened.created),
    );

    const result = await rebuildOf(opened, {
      decisions: { [`missing:op:${edit.ops[0].id}`]: 'skip' },
    });

    expect(result).toMatchObject({
      status: 'updated',
      base: opened.base,
      replayed: 1,
      skipped: [{ op: edit.ops[0].id, why: 'chosen' }],
      counts: { replayed: 1, asRecorded: 1, skipped: 1 },
    });
    const rebuilt = await opened.steps();
    expect(rebuilt.map((step) => step.id)).toEqual([create.id]);
    expect(await opened.state()).toMatchObject({
      branch: BRANCH,
      stepFiles: [rebuilt[0].commit],
      dirty: false,
    });
  });

  it('leaves out the ops that build on a dropped op, without a question', async () => {
    const opened = await open();
    const [create, edit] = await opened.steps();

    const result = await rebuildOf(opened, {
      drop: async () => [create.ops[0].id],
    });

    expect(result).toMatchObject({
      status: 'updated',
      base: opened.base,
      head: opened.base,
      replayed: 0,
      skipped: [
        { op: create.ops[0].id, why: 'reverted' },
        { op: edit.ops[0].id, why: 'depends-on', on: create.ops[0].id },
      ],
    });
    expect(await opened.state()).toEqual({
      branch: BRANCH,
      head: opened.base,
      tree: (
        await simpleGit(opened.path).revparse([`${opened.base}^{tree}`])
      ).trim(),
      stepFiles: [],
      dirty: false,
    });
    expect(opened.checkout.keyRegistry.has(opened.created)).toBe(false);
  });

  it('makes a step again without its op that failed, and keeps its other ops', async () => {
    const opened = await open();
    await opened.ws.cards.transition(opened.A, 'Start');
    await opened.ws.atomic(async () => {
      await opened.ws.cards.edit(opened.A, 'Kept\n');
      await opened.ws.cards.transition(opened.A, 'Finish');
    }, 'Edit and finish A');
    const [create, change, start, both] = await opened.steps();
    const [edit, finish] = both.ops;
    const question = `not-allowed:op:${finish.id}`;
    // A rule that refuses the finish now
    const transition = Cards.prototype.transition;
    vi.spyOn(Cards.prototype, 'transition').mockImplementation(async function (
      this: Cards,
      cardKey: string,
      name: string,
    ) {
      if (name === 'Finish') {
        throw new PermissionDeniedError(['Not finished yet']);
      }
      return transition.call(this, cardKey, name);
    });

    expect(await rebuildOf(opened)).toMatchObject({
      status: 'stopped',
      questions: [
        {
          id: question,
          reason: 'not-allowed',
          ops: [{ op: finish.id, step: both.id, summary: 'Transition Finish' }],
          refusedBy: 'Not finished yet',
          details: {
            transition: { name: 'Finish', from: 'Review', to: 'Done' },
          },
        },
      ],
    });

    const result = await rebuildOf(opened, {
      decisions: { [question]: 'skip' },
    });

    expect(result).toMatchObject({
      status: 'updated',
      replayed: 4,
      skipped: [{ op: finish.id, why: 'chosen' }],
    });
    const rebuilt = await opened.steps();
    expect(rebuilt.map((step) => step.id)).toEqual([
      create.id,
      change.id,
      start.id,
      both.id,
    ]);
    expect(rebuilt[3].ops.map((op) => op.id)).toEqual([edit.id]);
    const card = await opened.ws.cards.details(opened.A);
    expect(card.content).toBe('Kept\n');
    expect(card.metadata?.workflowState).toBe('Review');
  });

  it('fails for an error that no question covers, with a message without paths', async () => {
    const opened = await open();
    await opened.ws.cards.addAttachment(opened.A, 'a.bin', Buffer.from('a'));
    const before = await opened.state();
    const path = opened.checkout.basePath;
    vi.spyOn(GitHistory.prototype, 'readBlob').mockRejectedValue(
      new Error(`${path}/x broke`),
    );

    const result = await rebuildOf(opened);

    expect(result).toEqual({ status: 'failed', message: './x broke' });
    expect(await opened.state()).toEqual(before);
    expect(opened.binding.gate).toBeUndefined();
  });

  it('keeps refusing writes when it cannot put the changeset back on its branch', async () => {
    const opened = await open();
    const broken = new Error('Checkout refused');
    vi.spyOn(GitManager.prototype, 'forceCheckout').mockRejectedValue(broken);
    vi.spyOn(Cards.prototype, 'edit').mockRejectedValueOnce(
      new CardNotFoundError(opened.created),
    );

    const refused = rebuildOf(opened, { mode: 'update' });

    await expect(refused).rejects.toMatchObject({ cause: broken });
    expect(opened.binding).toMatchObject({
      rebuilding: true,
      gate: { doing: 'update' },
    });
    await expect(
      opened.ws.cards.edit(opened.A, 'Written meanwhile'),
    ).rejects.toBeInstanceOf(ChangeSetBusyError);
  });

  it('tells listeners once to read the changeset again', async () => {
    const opened = await open();
    const events: unknown[] = [];
    opened.checkout.changeFeed.subscribe((event) => events.push(event));

    expect((await rebuildOf(opened)).status).toBe('updated');
    expect(events).toEqual([
      expect.objectContaining({
        workspace: { changeSet: 'cs000001' },
        actor,
        cause: 'update',
        changes: [{ kind: 'project.reloaded' }],
      }),
    ]);
  });

  it('refuses writes while it runs, as busy with it', async () => {
    const opened = await open();
    const original = GitManager.prototype.checkoutDetached;
    const detached = vi.spyOn(GitManager.prototype, 'checkoutDetached');
    let refused: Promise<unknown> | undefined;
    detached.mockImplementation(function (this: GitManager, ref: string) {
      refused ??= opened.ws.cards.edit(opened.A, 'Written meanwhile');
      // Not caught here, so that the refusal is checked below.
      refused.catch(() => {});
      detached.mockRestore();
      return original.call(this, ref);
    });

    expect(await rebuildOf(opened, { mode: 'update' })).toMatchObject({
      status: 'updated',
    });
    await expect(refused).rejects.toBeInstanceOf(ChangeSetBusyError);
    await expect(refused).rejects.toMatchObject({
      details: { id: 'cs000001', doing: 'update' },
    });
    // Once it has ended, writes are let in.
    await opened.ws.cards.edit(opened.A, 'Written after');
  });

  it('refuses to start while something else holds the changeset', async () => {
    const opened = await open();
    opened.binding.gate = { token: Symbol('merge'), doing: 'merge' };

    await expect(rebuildOf(opened)).rejects.toBeInstanceOf(ChangeSetBusyError);
    expect(opened.binding.gate).toMatchObject({ doing: 'merge' });
  });

  it('refuses a changeset with an edit or a commit that no step records', async () => {
    const opened = await open();
    const file = join(opened.checkout.cardTree.pathOf(opened.A), 'index.adoc');
    await writeFile(file, 'Edited by hand');

    await expect(rebuildOf(opened)).rejects.toMatchObject({
      code: 'changeset-unrecorded',
      details: { id: 'cs000001', dirty: true, commits: [] },
    });

    const git = simpleGit(opened.path);
    await git.add('.');
    await git.commit('By hand');
    const unrecorded = (await git.revparse(['HEAD'])).trim();
    const refused = rebuildOf(opened);
    await expect(refused).rejects.toBeInstanceOf(ChangeSetUnrecordedError);
    await expect(refused).rejects.toMatchObject({
      details: { dirty: false, commits: [unrecorded] },
    });
    expect(opened.binding.gate).toBeUndefined();
  });

  it('fails without moving the branch when the branch moved while it ran', async () => {
    const opened = await open();
    const [create] = await opened.steps();
    const move = GitManager.prototype.moveBranchHere;
    vi.spyOn(GitManager.prototype, 'moveBranchHere').mockImplementation(
      async function (this: GitManager, branch, expected) {
        // Someone else moves the branch, which the worktree is not on now.
        await simpleGit(opened.path).raw([
          'update-ref',
          `refs/heads/${branch}`,
          create.commit,
        ]);
        return move.call(this, branch, expected);
      },
    );

    expect(await rebuildOf(opened)).toEqual({
      status: 'failed',
      message: 'The changeset changed while it was rebuilt; try again',
    });
    expect(await opened.state()).toEqual({
      branch: BRANCH,
      head: create.commit,
      tree: (
        await simpleGit(opened.path).revparse([`${create.commit}^{tree}`])
      ).trim(),
      stepFiles: [create.commit],
      dirty: false,
    });
  });
});
