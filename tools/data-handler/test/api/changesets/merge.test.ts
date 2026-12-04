// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync } from 'node:fs';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  ChangeEvent,
  ChangeSetLifecycleEvent,
  Step,
} from '@cyberismo/model';
import type { ChangeSets } from '../../../src/api/changesets/change-sets.js';
import {
  localFolder,
  type LocalFolderOptions,
} from '../../../src/api/directory/local-folder.js';
import type { ProjectDirectory } from '../../../src/api/directory/project-directory.js';
import type { Workspace } from '../../../src/api/workspace.js';
import { ChangeSetStore } from '../../../src/infra/changesets/store.js';
import { GitHistory } from '../../../src/infra/git/git-history.js';
import { GitManager } from '../../../src/infra/git/git-manager.js';
import { clingoLogicBackend } from '../../../src/infra/logic/clingo-backend.js';
import {
  LogicNonTotalError,
  type LogicBackendFactory,
} from '../../../src/infra/logic/logic-backend.js';
import {
  ChangeSetBehindError,
  ChangeSetBusyError,
  ChangeSetClosedError,
  ChangeSetInvalidError,
  ChangeSetLogicError,
  ChangeSetMergeUndoError,
} from '../../../src/shared/exceptions/index.js';
import { resourceName } from '../../../src/shared/utils/resource-utils.js';
import { checkoutOf } from '../../../src/state/checkout/internal.js';
import type { ProjectSpec } from '../../helpers/project-builder.js';
import { folders } from '../directory/folder.js';
import {
  ann,
  annsAgent,
  bob,
  commit,
  commitAll,
  git,
  identity,
  removeTempDirs,
  tempDir,
} from './setup.js';

const folder = folders();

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

interface Demo {
  project: string;
  directory: ProjectDirectory;
  /** Ann's changesets. */
  changeSets: ChangeSets;
  /** Bob's changesets: he merges. */
  bobs: ChangeSets;
  /** The project, as Ann. */
  main: Workspace;
  /** The changeset 'Work', as Ann's agent. */
  cs: Workspace;
  id: string;
  base: string;
  keys: { A: string; B: string; C: string; D: string };
  /** Makes writes in the project and commits them as 'Test'. */
  inProject(fn: (main: Workspace) => Promise<unknown>): Promise<string>;
  /** The changeset's steps, oldest first. */
  steps(): Promise<Step[]>;
}

async function demo(options: LocalFolderOptions = {}): Promise<Demo> {
  const { root, keys } = await folder({
    prefix: 'demo',
    git: true,
    ...PROJECT,
  });
  const dir = await tempDir('cyberismo-changesets-');
  const { directory } = await localFolder(root, {
    ...options,
    changeSets: { dir },
  });
  const project = join(root, 'demo');
  const changeSets = (await directory.changeSets!('demo', ann, identity))!;
  const { id, base } = await changeSets.start('Work');
  const main = await directory.open('demo', ann, identity);
  const cs = await directory.open('demo', annsAgent, identity, { target: id });
  const [A, B, C, D] = keys.demo;
  const store = (await ChangeSetStore.forProject(project))!;
  return {
    project,
    directory,
    changeSets,
    bobs: (await directory.changeSets!('demo', bob))!,
    main,
    cs,
    id,
    base,
    keys: { A, B, C, D },
    inProject: async (fn) => {
      await fn(main);
      await commitAll(project, 'Project change');
      return new GitHistory(project).headCommit();
    },
    steps: async () => {
      const { base } = await changeSets.get(id);
      const list: Step[] = [];
      for (const sha of await new GitHistory(cs.path).commits(
        base,
        `cyberismo/changesets/${id}`,
      )) {
        list.push((await store.journal(id).step(sha))!);
      }
      return list;
    },
  };
}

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

    const merge = changeSets.merge(id);
    // The merge waits for the write
    await new Promise((resolve) => setTimeout(resolve, 200));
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

  it('checks logic programs before merging, alone and together', async () => {
    const { project, cs, id, changeSets } = await demo();
    const head = await new GitHistory(project).headCommit();
    const calculation = (name: string, to: string) =>
      cs.changes.apply({
        kind: 'edit',
        target: resourceName(`demo/calculations/${name}`),
        updateKey: { key: 'content', subKey: 'calculation' },
        operation: { name: 'change', target: '', to },
      });

    // A program that fails alone is refused when it is written
    await expect(
      calculation('one', 'unsafe(X) :- field(_, "title", "A").\n'),
    ).rejects.toThrow('unsafe');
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

  it('tries the fast-forward again while another git process holds the index', async () => {
    const { project, main, cs, id, keys, changeSets } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    const lock = join(project, '.git', 'index.lock');
    const git = checkoutOf(main).git;
    const fastForward = git.fastForward.bind(git);
    const tries = vi
      .spyOn(git, 'fastForward')
      .mockImplementation(async (ref) => {
        if (tries.mock.calls.length === 1) {
          // Another process takes the index, and lets it go a moment later
          await writeFile(lock, '');
          setTimeout(() => void rm(lock, { force: true }), 50);
        }
        return fastForward(ref);
      });

    await changeSets.merge(id);

    expect(tries.mock.calls.length).toBeGreaterThan(1);
    expect((await main.cards.details(keys.A)).content).toBe('Mine\n');
  });

  it('merges a changeset with cards not reviewed', async () => {
    const { cs, id, keys, changeSets } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    expect((await changeSets.get(id)).reviewProgress.reviewed).toBe(0);

    await expect(changeSets.merge(id)).resolves.toMatchObject({
      cards: { updated: [keys.A] },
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
  // A repository holding two projects, 'one' and 'two', in subfolders
  async function twoProjects() {
    const simple = {
      workflows: [{ name: 'flow' }],
      cardTypes: [{ name: 'page' }],
      cards: [{ title: 'A' }],
    };
    const { root, keys } = await folder(
      { prefix: 'one', ...simple },
      { prefix: 'two', ...simple },
    );
    await git(root, 'init', '--initial-branch=main');
    await git(root, 'add', '.');
    await commit(root, '-m', 'Two projects');
    const { directory } = await localFolder(root, {
      changeSets: { dir: await tempDir('cyberismo-changesets-') },
    });
    return {
      root,
      keys,
      directory,
      ones: (await directory.changeSets!('one', ann, identity))!,
    };
  }

  it(
    'merges into its own project only, once updated past a commit of the other',
    { timeout: 120_000 },
    async () => {
      const { root, keys, directory, ones } = await twoProjects();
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
