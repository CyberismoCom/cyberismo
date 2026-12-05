// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync } from 'node:fs';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  ChangeEvent,
  ChangeSetLifecycleEvent,
  MergeCheck,
  UpdateResult,
} from '@cyberismo/model';
import type { ChangeSets } from '../../../src/api/changesets/change-sets.js';
import { ChangeSetPool } from '../../../src/api/directory/change-set-pool.js';
import {
  localFolder,
  type LocalFolderOptions,
} from '../../../src/api/directory/local-folder.js';
import { Validate } from '../../../src/domain/validation/validate.js';
import { StepJournal } from '../../../src/infra/changesets/step-journal.js';
import { GitHistory } from '../../../src/infra/git/git-history.js';
import { GitManager } from '../../../src/infra/git/git-manager.js';
import { clingoLogicBackend } from '../../../src/infra/logic/clingo-backend.js';
import {
  LogicNonTotalError,
  type LogicBackendFactory,
} from '../../../src/infra/logic/logic-backend.js';
import type { WriteFrame } from '../../../src/infra/tx/tx-record.js';
import {
  ChangeSetBehindError,
  ChangeSetBusyError,
  ChangeSetClosedError,
  ChangeSetInvalidError,
  ChangeSetLogicError,
  ChangeSetMergeUndoError,
  ChangeSetProjectEditedError,
  ChangeSetUnrecordedError,
} from '../../../src/shared/exceptions/index.js';
import { resourceName } from '../../../src/shared/utils/resource-utils.js';
import { checkoutOf } from '../../../src/state/checkout/internal.js';
import type { ProjectSpec } from '../../helpers/project-builder.js';
import {
  ann,
  bob,
  commit,
  commitAll,
  demo as demoOf,
  git,
  identity,
  removeTempDirs,
  stepOnOlderSchema,
  twoProjects,
} from './setup.js';

const OWNER = 'demo/fieldTypes/owner';
const SINGLE = 'demo/templates/single';
const PAGE = 'demo/cardTypes/page';

const RULES = [
  // D fails a check while A is in review
  `policyCheckFailure(C, "Readiness", "A is open", "A moved on") :- field(C, "title", "D"), field(X, "title", "A"), field(X, "workflowState", "Review").`,
  // B always fails a check, in the project and in the changeset
  `policyCheckFailure(C, "Naming", "B is a stub", "Always") :- field(C, "title", "B").`,
].join('\n');

const PROJECT: ProjectSpec = {
  workflows: [
    {
      name: 'flow',
      states: [
        { name: 'Open', category: 'initial' },
        { name: 'Review', category: 'active' },
        { name: 'Done', category: 'closed' },
      ],
      transitions: [
        { name: 'Create', fromState: [], toState: 'Open' },
        { name: 'Start', fromState: ['Open'], toState: 'Review' },
        { name: 'Close', fromState: ['*'], toState: 'Done' },
      ],
    },
  ],
  fieldTypes: [{ name: 'owner', dataType: 'shortText' }],
  cardTypes: [{ name: 'page', customFields: [{ name: 'owner' }] }],
  cards: [
    { title: 'A', content: 'one\n' },
    { title: 'B' },
    { title: 'C', children: [{ title: 'D' }] },
  ],
  templates: [{ name: 'single', cards: [{ title: 'one' }] }],
  calculations: { rules: RULES, one: '% One\n' },
};

afterEach(async () => {
  vi.restoreAllMocks();
  await removeTempDirs();
});

const demo = (options?: LocalFolderOptions) => demoOf(PROJECT, options);

// The commit, the files of cardRoot and .cards, byte for byte, and what
// git status says of a project.
async function snapshot(project: string) {
  const files: Record<string, string> = {};
  for (const top of ['cardRoot', '.cards']) {
    const entries = await readdir(join(project, top), {
      recursive: true,
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (entry.isFile()) {
        const path = join(entry.parentPath, entry.name);
        files[path.slice(project.length + 1)] = (await readFile(path)).toString(
          'base64',
        );
      }
    }
  }
  return {
    head: (await git(project, 'rev-parse', 'HEAD')).trim(),
    branch: (await git(project, 'branch', '--show-current')).trim(),
    status: await git(
      project,
      'status',
      '--porcelain',
      '--untracked-files=all',
    ),
    files,
  };
}

// A clingo backend that refuses the next commit of a write when told to.
// Clingo refuses nothing when a write commits.
function refusingLogic() {
  const refuse = { next: 0 };
  const logic: LogicBackendFactory = (owner) => {
    const inner = clingoLogicBackend(owner);
    return {
      begin: async () => {
        const tx = await inner.begin();
        return {
          ...tx,
          commit: async (options) => {
            if (!options?.keepNonTotal && refuse.next > 0) {
              refuse.next--;
              await tx.abort();
              throw new LogicNonTotalError('The rules have no answer');
            }
            await tx.commit(options);
          },
        };
      },
      query: (text) => inner.query(text),
      check: (programs) => inner.check(programs),
      exportText: () => inner.exportText(),
      close: () => inner.close(),
    };
  };
  return { refuse, logic };
}

const branchOf = (id: string) => `cyberismo/changesets/${id}`;

describe('merging a changeset', { timeout: 120_000 }, () => {
  it('refuses a changeset the project moved on from, and fast-forwards the project to it after an update', async () => {
    const { project, cs, id, base, keys, changeSets, bobs, inProject, steps } =
      await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await cs.cards.editField(keys.B, OWNER, 'Ann');
    const onto = await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));

    const refused = bobs.merge(id);

    await expect(refused).rejects.toBeInstanceOf(ChangeSetBehindError);
    await expect(refused).rejects.toMatchObject({
      code: 'changeset-behind',
      details: { id, base, projectHead: onto },
    });
    expect(await new GitHistory(project).headCommit()).toBe(onto);
    expect(await changeSets.get(id)).toMatchObject({
      status: 'active',
      behind: true,
    });
    // The refusal left the changeset open to writes
    await cs.cards.editField(keys.C, OWNER, 'Ann');

    expect(await changeSets.update(id)).toMatchObject({ status: 'updated' });
    const head = await new GitHistory(cs.path).headCommit();
    const recorded = await steps();
    const result = await bobs.merge(id);

    expect(result).toEqual({
      commit: head,
      cards: { updated: [keys.A, keys.B, keys.C].sort(), removed: [] },
      warnings: [],
    });
    expect(await new GitHistory(project).headCommit()).toBe(head);
    expect(await git(project, 'branch', '--show-current')).toBe('main\n');
    expect(await git(project, 'status', '--porcelain')).toBe('');
    expect(await git(project, 'rev-list', '--merges', `${onto}..HEAD`)).toBe(
      '',
    );
    // One commit per step, with its original author, time and agent
    const log = (
      await git(
        project,
        'log',
        '--reverse',
        '--format=%H|%an|%ae|%at|%(trailers:key=Cyberismo-Agent,valueonly,separator=)',
        `${onto}..HEAD`,
      )
    )
      .trim()
      .split('\n');
    expect(log).toEqual(
      recorded.map(
        (step) =>
          `${step.commit}|Ann|ann@example.com|${Math.floor(Date.parse(step.at) / 1000)}|Helper`,
      ),
    );
    expect(await changeSets.get(id)).toMatchObject({
      status: 'merged',
      merged: { by: bob, commit: head },
    });
  });

  it('commits the changes the project has not committed, and asks for an update first', async () => {
    const { project, main, cs, id, keys, changeSets } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await main.cards.edit(keys.B, 'Not committed\n');

    await expect(changeSets.merge(id)).rejects.toBeInstanceOf(
      ChangeSetBehindError,
    );

    expect(await git(project, 'status', '--porcelain')).toBe('');
    expect(await git(project, 'log', '-1', '--format=%s')).toBe(
      'Commit changes made in the project\n',
    );
    await changeSets.update(id);
    await changeSets.merge(id);
    expect((await main.cards.details(keys.A)).content).toBe('Mine\n');
    expect((await main.cards.details(keys.B)).content).toBe('Not committed\n');
  });

  it('seals one event with the cards it changed, as the merger', async () => {
    const { main, cs, id, keys, changeSets, bobs } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    const [created] = await cs.cards.create(SINGLE, keys.B);
    await cs.cards.remove(keys.C);
    const head = await new GitHistory(cs.path).headCommit();
    const events: ChangeEvent[] = [];
    main.changes.subscribe((event) => events.push(event));
    const lifecycle: ChangeSetLifecycleEvent[] = [];
    changeSets.subscribe((event) => lifecycle.push(event));

    const result = await bobs.merge(id);

    const updated = [keys.A, created.key].sort();
    const removed = [keys.C, keys.D].sort();
    expect(result.cards).toEqual({ updated, removed });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      project: 'demo',
      workspace: 'main',
      commit: head,
      actor: bob,
      cause: 'merge',
      changeSet: id,
    });
    expect(
      events[0].changes.map((change) =>
        'key' in change ? `${change.kind} ${change.key}` : change.kind,
      ),
    ).toEqual(
      expect.arrayContaining([
        ...updated.map((key) => `card.updated ${key}`),
        ...removed.map((key) => `card.removed ${key}`),
      ]),
    );
    expect(events[0].changes).toHaveLength(updated.length + removed.length);
    expect(lifecycle.map((event) => [event.action, event.actor])).toEqual([
      ['closed', expect.anything()],
      ['merged', bob],
    ]);
    expect((await main.cards.details(keys.A)).content).toBe('Mine\n');
    expect((await main.cards.details(created.key)).parent).toBe(keys.B);
    await expect(main.cards.details(keys.D)).rejects.toThrow();
  });

  it('merges a write that was under way when the merge started', async () => {
    const { main, cs, id, keys, changeSets } = await demo();
    // The changeset's write waits in its commit until it is let go
    let started!: () => void;
    const starting = new Promise<void>((resolve) => (started = resolve));
    let letGo!: () => void;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    const commit = GitManager.prototype.commit;
    const spy = vi
      .spyOn(GitManager.prototype, 'commit')
      .mockImplementation(async function (this: GitManager, ...args) {
        if (spy.mock.calls.length === 1) {
          started();
          await held;
        }
        return commit.apply(this, args);
      });
    const write = cs.cards.edit(keys.A, 'Under way\n');
    await starting;
    // The merge waits for the write before it holds the changeset
    const lock = checkoutOf(cs).lock;
    const exclusive = lock.exclusive.bind(lock);
    let waiting!: () => void;
    const holding = new Promise<void>((resolve) => (waiting = resolve));
    vi.spyOn(lock, 'exclusive').mockImplementation((fn) => {
      waiting();
      return exclusive(fn);
    });

    const merge = changeSets.merge(id);
    await holding;
    letGo();
    await write;
    const result = await merge;

    expect(result.cards.updated).toEqual([keys.A]);
    expect((await main.cards.details(keys.A)).content).toBe('Under way\n');
  });

  it('refuses writes to the changeset while it merges', async () => {
    const { cs, id, keys, changeSets } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    let refused: Promise<unknown> | undefined;
    const fastForward = GitManager.prototype.fastForward;
    vi.spyOn(GitManager.prototype, 'fastForward').mockImplementation(
      async function (this: GitManager, ...args) {
        refused ??= cs.cards.edit(keys.B, 'Meanwhile\n').catch((e) => e);
        return fastForward.apply(this, args);
      },
    );

    await changeSets.merge(id);

    expect(await refused).toBeInstanceOf(ChangeSetBusyError);
  });

  it('warns of the policy checks that fail with the changeset alone', async () => {
    const { cs, id, keys, changeSets } = await demo();
    await cs.cards.transition(keys.A, 'Start');

    const result = await changeSets.merge(id);

    // Not B's check, which fails in the project as well
    expect(result.warnings).toEqual([
      { card: keys.D, category: 'Readiness', title: 'A is open' },
    ]);
  });

  it('refuses to merge changes that add validation errors', async () => {
    const { project, cs, id, keys, changeSets } = await demo();
    const head = await new GitHistory(project).headCommit();
    await cs.changes.apply({
      kind: 'edit',
      target: resourceName(PAGE),
      updateKey: { key: 'workflow' },
      operation: {
        name: 'change',
        target: 'demo/workflows/flow',
        to: 'demo/workflows/missing',
      },
    });

    const refused = changeSets.merge(id);

    await expect(refused).rejects.toBeInstanceOf(ChangeSetInvalidError);
    await expect(refused).rejects.toMatchObject({
      code: 'changeset-invalid',
      details: {
        id,
        errors: [expect.stringContaining('demo/workflows/missing')],
      },
    });
    expect(await new GitHistory(project).headCommit()).toBe(head);
    expect((await changeSets.get(id)).status).toBe('active');
    await cs.cards.edit(keys.A, 'Still open to writes\n');
  });

  it('refuses to merge logic programs that fail together', async () => {
    const { project, cs, id, changeSets } = await demo();
    const head = await new GitHistory(project).headCommit();
    const calculation = (name: string, to: string) =>
      cs.changes.apply({
        kind: 'edit',
        target: resourceName(`demo/calculations/${name}`),
        updateKey: { key: 'content', subKey: 'calculation' },
        operation: { name: 'change', target: '', to },
      });

    // Each program is fine alone; together they define a constant twice
    await calculation('one', '#const limit = 1.\n');
    await cs.changes.apply({
      kind: 'create',
      target: resourceName('demo/calculations/other'),
      params: {},
    } as never);
    await calculation('other', '#const limit = 2.\n');

    const refused = changeSets.merge(id);

    await expect(refused).rejects.toBeInstanceOf(ChangeSetLogicError);
    await expect(refused).rejects.toMatchObject({
      code: 'changeset-logic-failed',
      details: { id, errors: [expect.any(String)] },
    });
    expect(await new GitHistory(project).headCommit()).toBe(head);
    expect((await changeSets.get(id)).status).toBe('active');
  });

  it.each([false, true])(
    'leaves the project byte for byte as it was when the logic programs refuse the merged project (autocommit %s)',
    async (autocommit) => {
      const { refuse, logic } = refusingLogic();
      const { project, main, cs, id, keys, changeSets } = await demo({
        logic,
        autocommit,
      });
      await cs.cards.edit(keys.A, 'Mine\n');
      await cs.cards.remove(keys.C);
      const before = await snapshot(project);
      const events: ChangeEvent[] = [];
      main.changes.subscribe((event) => events.push(event));
      refuse.next = 1;

      await expect(changeSets.merge(id)).rejects.toBeInstanceOf(
        LogicNonTotalError,
      );

      expect(await snapshot(project)).toEqual(before);
      expect((await main.cards.details(keys.A)).content).toBe('one\n');
      expect((await main.cards.details(keys.D)).parent).toBe(keys.C);
      expect(events.map((event) => event.cause)).toEqual(
        autocommit ? [] : ['failed-write'],
      );
      expect(await changeSets.get(id)).toMatchObject({ status: 'active' });
      // Nothing is left half done: the merge goes through when let
      await changeSets.merge(id);
      expect((await main.cards.details(keys.A)).content).toBe('Mine\n');
    },
  );

  it('moves the project back when git first refuses, with autocommit', async () => {
    const { refuse, logic } = refusingLogic();
    const { project, main, cs, id, keys, changeSets } = await demo({
      logic,
      autocommit: true,
    });
    await cs.cards.edit(keys.A, 'Mine\n');
    const before = await snapshot(project);
    const git = checkoutOf(main).git;
    const resetKeep = git.resetKeep.bind(git);
    const tries = vi
      .spyOn(git, 'resetKeep')
      .mockRejectedValueOnce(new Error('error: Entry would be overwritten'))
      .mockImplementation(resetKeep);
    refuse.next = 1;

    await expect(changeSets.merge(id)).rejects.toBeInstanceOf(
      LogicNonTotalError,
    );

    expect(tries).toHaveBeenCalledTimes(2);
    expect(await snapshot(project)).toEqual(before);
  });

  it('says so loudly when it cannot move the project back, without autocommit', async () => {
    const { refuse, logic } = refusingLogic();
    const { project, main, cs, id, base, keys, changeSets } = await demo({
      logic,
    });
    await cs.cards.edit(keys.A, 'Mine\n');
    const head = await new GitHistory(cs.path).headCommit();
    vi.spyOn(checkoutOf(main).git, 'resetKeep').mockRejectedValue(
      new Error('error: Entry would be overwritten'),
    );
    refuse.next = 1;

    const failed = changeSets.merge(id);

    await expect(failed).rejects.toBeInstanceOf(ChangeSetMergeUndoError);
    await expect(failed).rejects.toMatchObject({
      code: 'merge-undo-failed',
      details: { id, old: base, head },
      cause: expect.any(LogicNonTotalError),
    });
    expect(await new GitHistory(project).headCommit()).toBe(head);
    expect(await changeSets.get(id)).toMatchObject({ status: 'active' });
  });

  it('merges while another git process holds the index for a moment', async () => {
    const { project, main, cs, id, keys, changeSets } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    const lock = join(project, '.git', 'index.lock');
    const git = checkoutOf(main).git;
    const fastForward = git.fastForward.bind(git);
    vi.spyOn(git, 'fastForward').mockImplementationOnce(async (ref) => {
      // Another process takes the index, and lets it go a moment later
      await writeFile(lock, '');
      setTimeout(() => void rm(lock, { force: true }), 50);
      return fastForward(ref);
    });

    await changeSets.merge(id);

    expect(existsSync(lock)).toBe(false);
    expect((await main.cards.details(keys.A)).content).toBe('Mine\n');
  });

  it.each([
    ['a file the changeset changes', 'A'],
    ['a file the changeset does not change', 'B'],
  ] as const)(
    'refuses to merge into a project that commits its writes while it has changes made by hand, in %s, and leaves them',
    async (_, card) => {
      const { project, main, cs, id, base, keys, changeSets } = await demo({
        autocommit: true,
      });
      await cs.cards.edit(keys.A, 'Mine\n');
      const file = `cardRoot/${keys[card]}/index.adoc`;
      await writeFile(join(project, file), 'By hand\n');
      const before = await snapshot(project);
      const events: ChangeEvent[] = [];
      main.changes.subscribe((event) => events.push(event));

      const refused = changeSets.merge(id);

      await expect(refused).rejects.toBeInstanceOf(ChangeSetProjectEditedError);
      await expect(refused).rejects.toMatchObject({
        code: 'project-uncommitted',
        details: { id, files: [file] },
      });
      expect(await snapshot(project)).toEqual(before);
      expect(before.head).toBe(base);
      expect(events).toEqual([]);
      expect(await changeSets.get(id)).toMatchObject({
        status: 'active',
        behind: false,
      });
      // Once the edit is undone, the merge goes through
      await git(project, 'checkout', '--', file);
      await changeSets.merge(id);
      expect((await main.cards.details(keys.A)).content).toBe('Mine\n');
    },
  );

  it("refuses to merge, at its write's admission, changes made by hand after the merge started", async () => {
    const { project, main, cs, id, base, keys, changeSets } = await demo({
      autocommit: true,
    });
    await cs.cards.edit(keys.A, 'Mine\n');
    const file = join(project, 'cardRoot', keys.B, 'index.adoc');
    const lock = checkoutOf(main).lock;
    const write = lock.write.bind(lock);
    vi.spyOn(lock, 'write').mockImplementation(
      async (frame: WriteFrame, fn: () => Promise<unknown>) => {
        if (frame.check) {
          // Edited by hand while the merge waits for the project
          await writeFile(file, 'By hand\n');
        }
        return write(frame, fn);
      },
    );

    await expect(changeSets.merge(id)).rejects.toBeInstanceOf(
      ChangeSetProjectEditedError,
    );

    expect(await new GitHistory(project).headCommit()).toBe(base);
    expect(await readFile(file, 'utf-8')).toBe('By hand\n');
    expect(await changeSets.get(id)).toMatchObject({ status: 'active' });
  });

  it('refuses as behind, keeping edits made by hand, when another project of the repository commits while the merge moves', async () => {
    const { project, main, cs, id, base, keys, changeSets } = await demo({
      autocommit: true,
    });
    await cs.cards.edit(keys.A, 'Mine\n');
    const file = join(project, 'cardRoot', keys.B, 'index.adoc');
    const moves = checkoutOf(main).git;
    const fastForward = moves.fastForward.bind(moves);
    vi.spyOn(moves, 'fastForward').mockImplementationOnce(async (ref) => {
      // Edited by hand, and a commit made elsewhere, just before the move
      await writeFile(file, 'By hand\n');
      await commit(project, '--allow-empty', '--quiet', '-m', 'Elsewhere');
      return fastForward(ref);
    });

    const refused = changeSets.merge(id);

    await expect(refused).rejects.toBeInstanceOf(ChangeSetBehindError);
    const log = (await git(project, 'log', '--format=%H %s', `${base}..`))
      .trim()
      .split('\n')
      .map((line) => line.split(' '));
    // The write that merged nothing committed the edit as any write does,
    // under no merge's name; nothing rolled it back
    expect(log.map(([, subject]) => subject)).toEqual([
      'Autocommit',
      'Elsewhere',
    ]);
    await expect(refused).rejects.toMatchObject({
      details: { base, projectHead: log[1][0] },
    });
    expect(await readFile(file, 'utf-8')).toBe('By hand\n');
    expect(await changeSets.get(id)).toMatchObject({ status: 'active' });
  });

  it('refuses, moving nothing, when git refuses the fast-forward', async () => {
    const { project, main, cs, id, keys, changeSets } = await demo({
      autocommit: true,
    });
    await cs.cards.edit(keys.A, 'Mine\n');
    const before = await snapshot(project);
    vi.spyOn(checkoutOf(main).git, 'fastForward').mockRejectedValueOnce(
      new Error('fatal: Not possible to fast-forward, aborting.'),
    );

    await expect(changeSets.merge(id)).rejects.toThrow(
      'Not possible to fast-forward',
    );

    expect(await snapshot(project)).toEqual(before);
    expect(await changeSets.get(id)).toMatchObject({ status: 'active' });
  });

  it('refuses to merge a changeset with a commit that no step records', async () => {
    const { project, cs, id, base, keys, changeSets } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await writeFile(join(cs.path, 'cardRoot', keys.B, 'index.adoc'), 'Git\n');
    await commitAll(cs.path, 'By hand');
    const unrecorded = (await git(cs.path, 'rev-parse', 'HEAD')).trim();

    const refused = changeSets.merge(id);

    await expect(refused).rejects.toBeInstanceOf(ChangeSetUnrecordedError);
    await expect(refused).rejects.toMatchObject({
      details: { id, commits: [unrecorded] },
    });
    expect(await new GitHistory(project).headCommit()).toBe(base);
    expect(await changeSets.get(id)).toMatchObject({ status: 'active' });
  });

  it('merges a changeset with cards not reviewed', async () => {
    const { cs, id, keys, changeSets } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    expect((await changeSets.get(id)).reviewProgress.reviewed).toBe(0);

    await expect(changeSets.merge(id)).resolves.toMatchObject({
      cards: { updated: [keys.A] },
    });
    // Its changes are read from the merged commit
    expect(
      (await changeSets.changes(id)).cards.map((card) => card.key),
    ).toEqual([keys.A]);
    expect((await changeSets.get(id)).reviewProgress).toEqual({
      reviewed: 0,
      cards: 1,
    });
  });

  it('closes a merged changeset, keeping its work under the archive ref', async () => {
    const { project, directory, cs, id, keys, changeSets } = await demo();
    await changeSets.activate(id);
    await cs.cards.edit(keys.A, 'Mine\n');
    const head = await new GitHistory(cs.path).headCommit();

    await changeSets.merge(id);

    expect(
      (
        await git(
          project,
          'rev-parse',
          `refs/cyberismo/changesets/merged/${id}`,
        )
      ).trim(),
    ).toBe(head);
    expect(await git(project, 'branch', '--list', branchOf(id))).toBe('');
    expect(existsSync(cs.path)).toBe(false);
    expect(checkoutOf(cs).disposed).toBe(true);
    expect(await changeSets.active()).toBeUndefined();
    await expect(
      directory.open('demo', ann, identity, { target: id }),
    ).rejects.toMatchObject({ code: 'changeset-closed' });
    await expect(changeSets.merge(id)).rejects.toBeInstanceOf(
      ChangeSetClosedError,
    );
    await expect(changeSets.discard(id)).rejects.toBeInstanceOf(
      ChangeSetClosedError,
    );
  });
});

describe('merging a changeset of a repository of several projects', () => {
  const SIMPLE: ProjectSpec = {
    workflows: [{ name: 'flow' }],
    cardTypes: [{ name: 'page' }],
    cards: [{ title: 'A' }],
  };

  it(
    'merges into its own project only, once updated past a commit of the other',
    { timeout: 120_000 },
    async () => {
      const { root, keys, directory, ones } = await twoProjects(SIMPLE);
      const { id, base } = await ones.start('Only one');
      const cs = await directory.open('one', ann, identity, { target: id });
      await cs.cards.edit(keys.one[0], 'Mine\n');
      const two = await directory.open('two', bob);
      await two.cards.edit(keys.two[0], 'Theirs\n');
      await commitAll(root, 'Change two');
      const sibling = await new GitHistory(root).headCommit();
      const events: ChangeEvent[] = [];
      two.changes.subscribe((event) => events.push(event));

      await expect(ones.merge(id)).rejects.toMatchObject({
        code: 'changeset-behind',
        details: { base, projectHead: sibling },
      });
      await ones.update(id);
      const result = await ones.merge(id);

      expect(await new GitHistory(root).headCommit()).toBe(result.commit);
      const files = (
        await git(root, 'diff', '--name-only', sibling, result.commit)
      )
        .split('\n')
        .filter(Boolean);
      expect(files).toContain(`one/cardRoot/${keys.one[0]}/index.adoc`);
      expect(files.every((file) => file.startsWith('one/'))).toBe(true);
      const one = await directory.open('one', ann, identity);
      expect((await one.cards.details(keys.one[0])).content).toBe('Mine\n');
      expect((await two.cards.details(keys.two[0])).content).toBe('Theirs\n');
      expect(events).toEqual([]);
    },
  );
});

// Merges as a check said it would: refused for its first cause, with its
// details unless the merge commits first, or merged with its warnings.
async function mergeAsChecked(
  changeSets: ChangeSets,
  id: string,
  check: MergeCheck,
  { commitsFirst = false } = {},
) {
  if (check.canMerge) {
    expect((await changeSets.merge(id)).warnings).toEqual(check.warnings);
  } else {
    const [first] = check.refusals;
    await expect(changeSets.merge(id)).rejects.toMatchObject({
      code: first.code,
      ...(!commitsFirst && { details: first.details }),
    });
  }
}

const codesOf = (check: MergeCheck) => check.refusals.map(({ code }) => code);

describe('checking a merge without merging', { timeout: 120_000 }, () => {
  it('tells that a changeset can be merged, with the warnings of the merge', async () => {
    const { project, cs, id, base, keys, changeSets } = await demo();
    await cs.cards.transition(keys.A, 'Start');
    const before = await snapshot(project);

    const check = await changeSets.mergeCheck(id);

    expect(check).toEqual({
      head: await new GitHistory(cs.path).headCommit(),
      projectHead: base,
      canMerge: true,
      refusals: [],
      contentChecked: true,
      warnings: [{ card: keys.D, category: 'Readiness', title: 'A is open' }],
    });
    expect(await snapshot(project)).toEqual(before);
    await mergeAsChecked(changeSets, id, check);
  });

  it('tells that the project moved on', async () => {
    const { cs, id, base, keys, changeSets, inProject } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    const onto = await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));

    const check = await changeSets.mergeCheck(id);

    expect(check).toMatchObject({
      projectHead: onto,
      canMerge: false,
      refusals: [
        {
          code: 'changeset-behind',
          message: expect.stringContaining('update it'),
          details: { id, base, projectHead: onto },
        },
      ],
      contentChecked: true,
    });
    await mergeAsChecked(changeSets, id, check);
  });

  it('counts the changes the project has not committed as moving on, and commits nothing', async () => {
    const { project, main, cs, id, base, keys, changeSets } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await main.cards.edit(keys.B, 'Not committed\n');
    const before = await snapshot(project);

    const check = await changeSets.mergeCheck(id);

    expect(codesOf(check)).toEqual(['changeset-behind']);
    expect(check.projectHead).toBe(base);
    expect(await snapshot(project)).toEqual(before);
    await mergeAsChecked(changeSets, id, check, { commitsFirst: true });
  });

  it('says behind when the changeset, its list and its change list do', async () => {
    // Behind as each of them says it
    const said = async (changeSets: ChangeSets, id: string) => ({
      check: codesOf(await changeSets.mergeCheck(id)).includes(
        'changeset-behind',
      ),
      info: (await changeSets.get(id)).behind,
      list: (await changeSets.list())[0].behind,
      changes: (await changeSets.changes(id)).behind,
    });
    const all = (behind: boolean) => ({
      check: behind,
      info: behind,
      list: behind,
      changes: behind,
    });

    // A project that does not commit its writes
    const { project, main, cs, id, keys, changeSets } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    expect(await said(changeSets, id)).toEqual(all(false));
    // A write of settings alone, not committed
    await main.settings.setDescription('Not committed');
    expect(await said(changeSets, id)).toEqual(all(true));
    // Committed by hand: the project's last commit moved
    await commitAll(project, 'Committed by hand');
    expect(await said(changeSets, id)).toEqual(all(true));
    expect((await changeSets.update(id)).status).toBe('updated');
    expect(await said(changeSets, id)).toEqual(all(false));
    // Edited by hand, not committed
    await writeFile(join(project, 'cardRoot', keys.B, 'index.adoc'), 'Hand\n');
    expect(await said(changeSets, id)).toEqual(all(true));

    // A project that commits its writes: an edit by hand refuses a merge as
    // made by hand, not as behind
    const committing = await demo({ autocommit: true });
    await committing.cs.cards.edit(committing.keys.A, 'Mine\n');
    await writeFile(
      join(committing.project, 'cardRoot', committing.keys.B, 'index.adoc'),
      'Hand\n',
    );
    expect(await said(committing.changeSets, committing.id)).toEqual(
      all(false),
    );
    expect(
      codesOf(await committing.changeSets.mergeCheck(committing.id)),
    ).toEqual(['project-uncommitted']);
  });

  it('tells of changes made by hand in a project that commits its writes', async () => {
    const { project, cs, id, keys, changeSets } = await demo({
      autocommit: true,
    });
    await cs.cards.edit(keys.A, 'Mine\n');
    await writeFile(join(project, 'cardRoot', keys.B, 'index.adoc'), 'Hand\n');

    const check = await changeSets.mergeCheck(id);

    expect(check.refusals).toEqual([
      {
        code: 'project-uncommitted',
        message: expect.any(String),
        details: { id, files: [`cardRoot/${keys.B}/index.adoc`] },
      },
    ]);
    await mergeAsChecked(changeSets, id, check);
  });

  it('tells of changes made outside Cyberismo, and leaves the content unchecked', async () => {
    const { cs, id, keys, changeSets } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    const file = `cardRoot/${keys.B}/index.adoc`;
    await writeFile(join(cs.path, file), 'By hand\n');
    const validate = vi.spyOn(Validate.prototype, 'validate');

    const check = await changeSets.mergeCheck(id);

    expect(check).toMatchObject({
      canMerge: false,
      refusals: [
        {
          code: 'changeset-unrecorded',
          details: { id, dirty: true, files: [file], commits: [] },
        },
      ],
      contentChecked: false,
      warnings: [],
    });
    expect(validate).not.toHaveBeenCalled();
    await mergeAsChecked(changeSets, id, check);
  });

  it('tells of the validation errors the changeset adds', async () => {
    const { cs, id, changeSets } = await demo();
    await cs.changes.apply({
      kind: 'edit',
      target: resourceName(PAGE),
      updateKey: { key: 'workflow' },
      operation: {
        name: 'change',
        target: 'demo/workflows/flow',
        to: 'demo/workflows/missing',
      },
    });

    const check = await changeSets.mergeCheck(id);

    expect(check.refusals).toEqual([
      {
        code: 'changeset-invalid',
        message: expect.any(String),
        details: {
          id,
          errors: [expect.stringContaining('demo/workflows/missing')],
        },
      },
    ]);
    await mergeAsChecked(changeSets, id, check);
  });

  it('tells of logic programs that fail together', async () => {
    const { cs, id, changeSets } = await demo();
    const calculation = (name: string, to: string) =>
      cs.changes.apply({
        kind: 'edit',
        target: resourceName(`demo/calculations/${name}`),
        updateKey: { key: 'content', subKey: 'calculation' },
        operation: { name: 'change', target: '', to },
      });
    await calculation('one', '#const limit = 1.\n');
    await cs.changes.apply({
      kind: 'create',
      target: resourceName('demo/calculations/other'),
      params: {},
    } as never);
    await calculation('other', '#const limit = 2.\n');

    const check = await changeSets.mergeCheck(id);

    expect(check.refusals).toEqual([
      {
        code: 'changeset-logic-failed',
        message: expect.any(String),
        details: { id, errors: [expect.any(String)] },
      },
    ]);
    await mergeAsChecked(changeSets, id, check);
  });

  it('tells every cause, in the order the merge meets them', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.changes.apply({
      kind: 'edit',
      target: resourceName(PAGE),
      updateKey: { key: 'workflow' },
      operation: {
        name: 'change',
        target: 'demo/workflows/flow',
        to: 'demo/workflows/missing',
      },
    });
    await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));

    const check = await changeSets.mergeCheck(id);

    expect(codesOf(check)).toEqual(['changeset-behind', 'changeset-invalid']);
    await mergeAsChecked(changeSets, id, check);
  });

  it('tells that an update holds the changeset', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));
    let checking: Promise<MergeCheck> | undefined;
    changeSets.subscribe((event) => {
      if (event.action === 'updating') {
        checking ??= changeSets.mergeCheck(id);
      }
    });

    await changeSets.update(id);
    const check = await checking!;

    expect(check).toMatchObject({
      canMerge: false,
      refusals: [
        { code: 'changeset-busy', details: { id, doing: 'update' } },
        { code: 'changeset-behind' },
      ],
      contentChecked: false,
    });
    // Once it ended
    const after = await changeSets.mergeCheck(id);
    expect(after.canMerge).toBe(true);
    await mergeAsChecked(changeSets, id, after);
  });

  it('tells that an update holds the changeset when it starts after the check looked', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));
    let updating: Promise<UpdateResult> | undefined;
    const acquire = ChangeSetPool.prototype.acquire;
    vi.spyOn(ChangeSetPool.prototype, 'acquire').mockImplementation(
      async function (this: ChangeSetPool, ...args) {
        if (!updating) {
          // The check saw nothing hold the changeset. An update starts
          // now, and its worktree is off its branch while it makes the
          // changeset's steps again; the check reads the steps then.
          const replaying = new Promise<void>((resolve) =>
            changeSets.subscribe((event) => {
              if (event.action === 'updating' && event.progress?.op) {
                resolve();
              }
            }),
          );
          updating = changeSets.update(id);
          await replaying;
        }
        return acquire.apply(this, args);
      },
    );

    const check = await changeSets.mergeCheck(id);

    expect(check).toMatchObject({
      canMerge: false,
      refusals: [
        { code: 'changeset-busy', details: { id, doing: 'update' } },
        { code: 'changeset-behind' },
      ],
      contentChecked: false,
    });
    expect((await updating!).status).toBe('updated');
  });

  it('tells that an update ran while the check read the steps without opening the changeset', async () => {
    const opened = await demo();
    const { root, dir, cs, id, keys, inProject } = opened;
    await cs.cards.edit(keys.A, 'Mine\n');
    await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));
    // Another server over the same folders, which has not opened it
    const { directory } = await localFolder(root, { changeSets: { dir } });
    const changeSets = (await directory.changeSets!('demo', ann, identity))!;
    let started = false;
    let updated: UpdateResult | undefined;
    const adoptPending = StepJournal.prototype.adoptPending;
    vi.spyOn(StepJournal.prototype, 'adoptPending').mockImplementation(
      async function (this: StepJournal, ...args) {
        if (!started) {
          // The check reads the steps of its worktree; a whole update runs
          // meanwhile, and nothing holds the changeset when the read ends
          started = true;
          updated = await changeSets.update(id);
        }
        return adoptPending.apply(this, args);
      },
    );

    const check = await changeSets.mergeCheck(id);

    expect(updated?.status).toBe('updated');
    expect(check).toMatchObject({
      canMerge: false,
      refusals: [
        { code: 'changeset-busy', details: { id, doing: 'update' } },
        { code: 'changeset-behind' },
      ],
      contentChecked: false,
    });
    expect((await changeSets.mergeCheck(id)).canMerge).toBe(true);
  });

  it('tells that an update cut short holds the changeset, and leaves it as it is', async () => {
    const { cs, id, keys, store, changeSets, inProject } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));
    const head = await new GitHistory(cs.path).headCommit();
    // A crash after the worktree was put on the project
    const checkoutDetached = GitManager.prototype.checkoutDetached;
    vi.spyOn(GitManager.prototype, 'checkoutDetached').mockImplementation(
      async function (this: GitManager, ref: string) {
        await checkoutDetached.call(this, ref);
        throw new Error('Crashed');
      },
    );
    vi.spyOn(GitManager.prototype, 'forceCheckout').mockRejectedValue(
      new Error('Crashed'),
    );
    await expect(changeSets.update(id)).rejects.toThrow();
    vi.restoreAllMocks();
    const events: ChangeSetLifecycleEvent[] = [];
    changeSets.subscribe((event) => events.push(event));

    const check = await changeSets.mergeCheck(id);

    expect(check).toMatchObject({
      canMerge: false,
      refusals: [
        { code: 'changeset-busy', details: { id, doing: 'update' } },
        { code: 'changeset-behind' },
      ],
      contentChecked: false,
    });
    expect(store.hasRebuild(id)).toBe(true);
    expect((await git(cs.path, 'rev-parse', branchOf(id))).trim()).toBe(head);
    expect(await git(cs.path, 'branch', '--show-current')).toBe('');
    expect(events).toEqual([]);
  });

  it('tells that a changeset left on an older schema is behind, without opening it', async () => {
    const opened = await demo();
    const { root, dir, id, keys, inProject } = opened;
    await stepOnOlderSchema(opened, keys.A);
    const onto = await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));
    // Another server over the same folders, which cannot open it as it is
    const { directory } = await localFolder(root, { changeSets: { dir } });
    const changeSets = (await directory.changeSets!('demo', ann, identity))!;

    const check = await changeSets.mergeCheck(id);

    expect(check).toMatchObject({
      projectHead: onto,
      canMerge: false,
      refusals: [{ code: 'changeset-behind' }],
      contentChecked: false,
    });
    // A merge refuses it the same way, before it opens it
    await mergeAsChecked(changeSets, id, check);
    expect(await snapshot(opened.project)).toMatchObject({ head: onto });
  });

  it('tells that a changeset left on an older schema is behind also when the project has not moved', async () => {
    const opened = await demo();
    const { root, dir, id, base, keys } = opened;
    await stepOnOlderSchema(opened, keys.A);
    const { directory } = await localFolder(root, { changeSets: { dir } });
    const changeSets = (await directory.changeSets!('demo', ann, identity))!;

    const check = await changeSets.mergeCheck(id);

    expect(check).toMatchObject({
      projectHead: base,
      canMerge: false,
      refusals: [
        { code: 'changeset-behind', details: { id, base, projectHead: base } },
      ],
      contentChecked: false,
    });
    await mergeAsChecked(changeSets, id, check);
    // The changeset, its list and its change list say it too
    expect((await changeSets.get(id)).behind).toBe(true);
    expect((await changeSets.list())[0].behind).toBe(true);
    expect((await changeSets.changes(id)).behind).toBe(true);
    // An update migrates it, on the same base
    expect(await changeSets.update(id)).toMatchObject({
      status: 'updated',
      base,
      replayed: 1,
    });
    expect((await changeSets.get(id)).behind).toBe(false);
    const updated = await changeSets.mergeCheck(id);
    expect(updated.canMerge).toBe(true);
    await mergeAsChecked(changeSets, id, updated);
  });

  it('checks the content again only when the changeset or the project moves', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    const validate = vi.spyOn(Validate.prototype, 'validate');

    await changeSets.mergeCheck(id);
    // The changeset and the project
    expect(validate).toHaveBeenCalledTimes(2);
    const kept = await changeSets.mergeCheck(id);
    expect(validate).toHaveBeenCalledTimes(2);
    await cs.cards.edit(keys.B, 'Mine\n');
    const moved = await changeSets.mergeCheck(id);
    expect(validate).toHaveBeenCalledTimes(4);
    expect(moved.head).not.toBe(kept.head);
    await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));
    await changeSets.mergeCheck(id);
    expect(validate).toHaveBeenCalledTimes(6);
  });

  it('refuses a changeset that is closed', async () => {
    const { id, changeSets } = await demo();
    await changeSets.discard(id);

    await expect(changeSets.mergeCheck(id)).rejects.toBeInstanceOf(
      ChangeSetClosedError,
    );
  });
});
