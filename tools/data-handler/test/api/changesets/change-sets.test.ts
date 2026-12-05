// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChangeSetInfo, ChangeSetLifecycleEvent } from '@cyberismo/model';
import type { ChangeSets } from '../../../src/api/changesets/change-sets.js';
import { ChangeSetManager } from '../../../src/api/changesets/manager.js';
import { rebuild } from '../../../src/api/changesets/rebuild.js';
import { ChangeSetPool } from '../../../src/api/directory/change-set-pool.js';
import {
  changeSetOfFolder,
  localFolder,
  openProjectAt,
  type ChangeSetOptions,
} from '../../../src/api/directory/local-folder.js';
import type { ProjectDirectory } from '../../../src/api/directory/project-directory.js';
import { renameProject } from '../../../src/api/directory/rename-project.js';
import type { PendingStep } from '../../../src/infra/changesets/step-journal.js';
import { ChangeSetStore } from '../../../src/infra/changesets/store.js';
import { GitHistory } from '../../../src/infra/git/git-history.js';
import { GitRepository } from '../../../src/infra/git/git-repository.js';
import {
  SYSTEM_FRAME,
  type TxRecord,
} from '../../../src/infra/tx/tx-record.js';
import {
  ChangeSetBusyError,
  ChangeSetClosedError,
  ChangeSetNotFoundError,
  ChangeSetsDirError,
  ChangeSetsOpenError,
  ChangeSetsUnavailableError,
  ChangeSetUnrecordedError,
  DHValidationError,
  WorkspaceDisposedError,
} from '../../../src/shared/exceptions/index.js';
import { Checkout } from '../../../src/state/checkout/checkout.js';
import { checkoutOf } from '../../../src/state/checkout/internal.js';
import type * as LogUtils from '../../../src/shared/utils/log-utils.js';
import { folders } from '../directory/folder.js';
import {
  ann,
  annsAgent,
  bob,
  commit,
  git,
  identity,
  removeTempDirs,
  sync,
  tempDir,
  twoProjects,
} from './setup.js';

// The warnings that the local folder logs.
const warned = vi.hoisted(() => vi.fn());
vi.mock('../../../src/shared/utils/log-utils.js', async (importOriginal) => {
  const actual = await importOriginal<typeof LogUtils>();
  return {
    ...actual,
    getChildLogger: (...args: Parameters<typeof actual.getChildLogger>) => {
      const logger = actual.getChildLogger(...args);
      if (args[0].module === 'localFolder') {
        logger.warn = warned;
      }
      return logger;
    },
  };
});

const folder = folders();

const PROJECT = {
  workflows: [{ name: 'flow' }],
  cardTypes: [{ name: 'page' }],
  cards: [{ title: 'A' }],
};

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  await removeTempDirs();
});

// A folder for changeset worktrees, outside the projects.
function worktreeFolder(): Promise<string> {
  return tempDir('cyberismo-changesets-');
}

// Makes the built-in default folder for changeset worktrees
// `<state>/cyberismo/changesets`, and returns it.
function defaultFolder(state: string): string {
  vi.stubEnv('XDG_STATE_HOME', state);
  vi.stubEnv('LOCALAPPDATA', state);
  return join(state, 'cyberismo', 'changesets');
}

// Makes `path` a repository with its files committed.
async function makeRepository(path: string) {
  await git(path, 'init', '--initial-branch=main');
  await git(path, 'add', '.');
  await commit(path, '-m', 'Projects');
}

interface Demo {
  root: string;
  /** The project 'demo', a repository of its own. */
  project: string;
  /** Card A. */
  key: string;
  dir: string;
  directory: ProjectDirectory;
  /** Ann's changesets of 'demo'. */
  changeSets: ChangeSets;
  changeSetsOf(actor: typeof bob | typeof sync): Promise<ChangeSets>;
}

// A folder holding the project 'demo', which is a git repository of its own.
async function demo(options: ChangeSetOptions = {}): Promise<Demo> {
  const { root, keys } = await folder({
    prefix: 'demo',
    git: true,
    ...PROJECT,
  });
  const dir = await worktreeFolder();
  const { directory } = await localFolder(root, {
    changeSets: { dir, ...options },
  });
  const changeSetsOf = async (actor: Parameters<Demo['changeSetsOf']>[0]) =>
    (await directory.changeSets!('demo', actor))!;
  return {
    root,
    project: join(root, 'demo'),
    key: keys.demo[0],
    dir,
    directory,
    changeSets: (await directory.changeSets!('demo', ann, identity))!,
    changeSetsOf,
  };
}

// The content of a card, as a handle sees it.
async function contentOf(
  directory: ProjectDirectory,
  key: string,
  target: string,
): Promise<string | undefined> {
  const ws = await directory.open('demo', ann, identity, { target });
  return (await ws.cards.details(key)).content;
}

async function branches(path: string): Promise<string> {
  return git(path, 'branch', '--list', 'cyberismo/*');
}

// `promise`, unless it takes longer than `ms`: two that wait on each other
// would wait forever.
async function within<T>(ms: number, promise: Promise<T>): Promise<T> {
  let timer!: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Still waiting after ${ms} ms`)),
      ms,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// The changesets that some actor has active, as the store keeps them.
async function activeIds(project: string): Promise<string[]> {
  return Object.values(
    await (await ChangeSetStore.forProject(project))!.active(),
  );
}

describe('changesets of a local folder', { timeout: 60_000 }, () => {
  it('refuses a project that its repository ignores', async () => {
    const { root } = await folder({ prefix: 'ignored', ...PROJECT });
    await writeFile(join(root, '.gitignore'), 'ignored/\n');
    await makeRepository(root);
    const { directory } = await localFolder(root, {
      changeSets: { dir: await worktreeFolder() },
    });

    expect(await directory.changeSets!('ignored', ann)).toBeUndefined();
    const ws = await directory.open('ignored', ann, identity, {
      target: 'active',
    });
    expect(checkoutOf(ws).changeSet).toBeUndefined();
    expect(ws.path).toBe(join(root, 'ignored'));
    await expect(
      directory.open('ignored', ann, identity, { target: 'abcd1234' }),
    ).rejects.toThrow(ChangeSetsUnavailableError);
    expect(await branches(root)).toBe('');
  });

  it('says so clearly when git is too old', async () => {
    const version = vi
      .spyOn(GitRepository, 'gitVersion')
      .mockResolvedValue('2.30.1');
    const { root } = await folder({ prefix: 'demo', git: true, ...PROJECT });
    const { directory } = await localFolder(root, {
      changeSets: { dir: await worktreeFolder() },
    });

    expect(await directory.changeSets!('demo', ann)).toBeUndefined();
    await expect(
      directory.open('demo', ann, identity, { target: 'abcd1234' }),
    ).rejects.toThrow(
      "Project 'demo' cannot have changesets: Changesets need git 2.36.0 or newer; this system has 2.30.1",
    );

    // A no is remembered until the project is reopened
    version.mockRestore();
    expect(await directory.changeSets!('demo', ann)).toBeUndefined();
    await directory.replace('demo');
    expect(await directory.changeSets!('demo', ann)).toBeDefined();
  });

  it('asks a project without git once, and again once it is reopened or read again', async () => {
    const { root } = await folder({ prefix: 'demo', ...PROJECT });
    const { directory } = await localFolder(root, {
      changeSets: { dir: await worktreeFolder() },
    });
    const asked = vi.spyOn(GitRepository, 'gitVersion');

    expect(await directory.changeSets!('demo', ann)).toBeUndefined();
    const ws = await directory.open('demo', ann, identity, {
      target: 'active',
    });
    expect(checkoutOf(ws).changeSet).toBeUndefined();
    expect(await directory.changeSets!('demo', ann)).toBeUndefined();
    expect(asked).toHaveBeenCalledOnce();

    // It comes to be in a repository of its own
    await makeRepository(join(root, 'demo'));
    expect(await directory.changeSets!('demo', ann)).toBeUndefined();
    await directory.replace('demo');
    expect(await directory.changeSets!('demo', ann)).toBeDefined();
    expect(asked).toHaveBeenCalledTimes(2);

    // A write that reads the project again has it asked again too
    const { root: other } = await folder({ prefix: 'other', ...PROJECT });
    const { directory: later } = await localFolder(other, {
      changeSets: { dir: await worktreeFolder() },
    });
    expect(await later.changeSets!('other', ann)).toBeUndefined();
    await makeRepository(join(other, 'other'));
    expect(await later.changeSets!('other', ann)).toBeUndefined();
    await later.rename('other', 'renamed', ann, identity);
    expect(await later.changeSets!('renamed', ann)).toBeDefined();
  });

  it('does not keep a no found while the project was read again', async () => {
    const { root } = await folder({ prefix: 'demo', ...PROJECT });
    const { directory } = await localFolder(root, {
      changeSets: { dir: await worktreeFolder() },
    });
    const create = ChangeSetManager.create.bind(ChangeSetManager);
    vi.spyOn(ChangeSetManager, 'create').mockImplementationOnce(
      async (main, settings) => {
        const found = await create(main, settings);
        // A write read the project again meanwhile
        main.changeFeed.publish({
          event: { project: 'demo', changes: [{ kind: 'project.reloaded' }] },
        } as unknown as TxRecord);
        return found;
      },
    );

    expect(await directory.changeSets!('demo', ann)).toBeUndefined();
    await makeRepository(join(root, 'demo'));
    expect(await directory.changeSets!('demo', ann)).toBeDefined();
  });

  it('asks again each time when setting up changesets failed', async () => {
    const { root } = await folder({ prefix: 'demo', git: true, ...PROJECT });
    const { directory } = await localFolder(root, {
      changeSets: { dir: await worktreeFolder() },
    });
    vi.spyOn(ChangeSetManager, 'create').mockRejectedValueOnce(
      new Error('Failed'),
    );

    expect(await directory.changeSets!('demo', ann)).toBeUndefined();
    expect(await directory.changeSets!('demo', ann)).toBeDefined();
  });

  it('creates the default changeset folder when the first changeset starts', async () => {
    const { root } = await folder({ prefix: 'demo', git: true, ...PROJECT });
    const dir = defaultFolder(join(await worktreeFolder(), 'state'));
    const { directory } = await localFolder(root);
    const changeSets = (await directory.changeSets!('demo', ann, identity))!;

    expect(await changeSets.list()).toEqual([]);
    const main = await directory.open('demo', ann, identity, {
      target: 'active',
    });
    expect(existsSync(dir)).toBe(false);

    const { id } = await changeSets.start('First');
    expect(existsSync(dir)).toBe(true);
    const ws = await directory.open('demo', ann, identity, { target: id });
    expect(ws.path.startsWith(dir)).toBe(true);
    expect(ws.changeSet).toBe(id);
    expect(main.changeSet).toBeUndefined();
  });

  it('creates a changeset folder that was set as the folder opens', async () => {
    const { root } = await folder({ prefix: 'demo', git: true, ...PROJECT });
    const dir = join(await worktreeFolder(), 'not', 'yet');

    const { directory } = await localFolder(root, { changeSets: { dir } });

    expect(existsSync(dir)).toBe(true);
    const changeSets = (await directory.changeSets!('demo', ann, identity))!;
    const { id } = await changeSets.start('First');
    const ws = await directory.open('demo', ann, identity, { target: id });
    expect(ws.path.startsWith(dir)).toBe(true);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'turns changesets off when the default folder cannot be created as the first changeset starts',
    async () => {
      const { root } = await folder({ prefix: 'demo', git: true, ...PROJECT });
      const locked = await worktreeFolder();
      defaultFolder(locked);
      const { directory } = await localFolder(root);
      const changeSets = (await directory.changeSets!('demo', ann, identity))!;
      await chmod(locked, 0o555);
      try {
        await expect(changeSets.start('First')).rejects.toThrow(
          "Project 'demo' cannot have changesets: The changeset folder cannot be created or written",
        );
        expect(await directory.changeSets!('demo', ann)).toBeUndefined();
        expect(await changeSets.list()).toEqual([]);
        expect(await branches(join(root, 'demo'))).toBe('');
      } finally {
        await chmod(locked, 0o755);
      }
    },
  );

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'turns changesets off when the default folder cannot be created as a missing worktree is checked out again',
    async () => {
      const { root } = await folder({ prefix: 'demo', git: true, ...PROJECT });
      const locked = await worktreeFolder();
      const dir = defaultFolder(locked);
      const { directory } = await localFolder(root);
      const changeSets = (await directory.changeSets!('demo', ann, identity))!;
      const { id } = await changeSets.start('First');
      await directory.dispose!();
      await rm(join(locked, 'cyberismo'), { recursive: true, force: true });
      await chmod(locked, 0o555);
      try {
        // Another server over the same folders
        const { directory: later } = await localFolder(root);
        await expect(
          later.open('demo', ann, identity, { target: id }),
        ).rejects.toThrow(
          "Project 'demo' cannot have changesets: The changeset folder cannot be created or written",
        );
        expect(await later.changeSets!('demo', ann)).toBeUndefined();
        expect(existsSync(dir)).toBe(false);
      } finally {
        await chmod(locked, 0o755);
      }
    },
  );

  it('turns changesets off when the default folder is inside the projects', async () => {
    const { root } = await folder({ prefix: 'demo', git: true, ...PROJECT });
    const dir = defaultFolder(join(root, 'state'));
    warned.mockClear();

    const { directory } = await localFolder(root);

    expect(await directory.changeSets!('demo', ann)).toBeUndefined();
    await expect(
      directory.open('demo', ann, identity, { target: 'abcd1234' }),
    ).rejects.toThrow('must not be inside the folder of the projects');
    expect(existsSync(join(root, 'state'))).toBe(false);
    expect(warned).toHaveBeenCalledOnce();
    expect(warned).toHaveBeenCalledWith(
      {
        reason:
          'The changeset folder must not be inside the folder of the projects',
        dir,
      },
      'Changesets are turned off for the folder',
    );
  });

  describe('a changeset folder that was set and cannot be used', () => {
    // That opening the folder of projects at `root` with the changeset
    // folder `dir` fails, naming `reason` and the folder, before any
    // project is opened.
    async function failsToOpen(root: string, dir: string, reason: string) {
      const open = vi.spyOn(Checkout, 'open');
      const opening = localFolder(root, { changeSets: { dir } });
      await expect(opening).rejects.toThrow(ChangeSetsDirError);
      await expect(opening).rejects.toThrow(`${reason}: '${dir}'`);
      expect(open).not.toHaveBeenCalled();
    }

    it('fails the open when it is inside the projects', async () => {
      const { root } = await folder({ prefix: 'demo', git: true, ...PROJECT });
      const dir = join(root, 'changesets');

      await failsToOpen(
        root,
        dir,
        'The changeset folder must not be inside the folder of the projects',
      );
      expect(existsSync(dir)).toBe(false);
    });

    it.each(['.git', 'node_modules', 'modules'])(
      "fails the open when it is inside a '%s' folder",
      async (segment) => {
        const { root } = await folder({
          prefix: 'demo',
          git: true,
          ...PROJECT,
        });
        const dir = join(await worktreeFolder(), segment, 'changesets');

        await failsToOpen(
          root,
          dir,
          "The changeset folder must not be inside a '.git', 'node_modules' or 'modules' folder",
        );
        expect(existsSync(dir)).toBe(false);
      },
    );

    it('fails the open when it is not absolute', async () => {
      const { root } = await folder({ prefix: 'demo', git: true, ...PROJECT });

      await failsToOpen(
        root,
        'changesets',
        'The changeset folder must be an absolute path',
      );
    });

    it('fails the open when it cannot be created', async () => {
      const { root } = await folder({ prefix: 'demo', git: true, ...PROJECT });
      const file = join(await worktreeFolder(), 'file');
      await writeFile(file, 'Not a folder');

      await failsToOpen(
        root,
        join(file, 'changesets'),
        'The changeset folder cannot be created or written',
      );
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'fails the open when it cannot be written',
      async () => {
        const { root } = await folder({
          prefix: 'demo',
          git: true,
          ...PROJECT,
        });
        const dir = await worktreeFolder();
        await chmod(dir, 0o555);
        try {
          await failsToOpen(
            root,
            dir,
            'The changeset folder cannot be created or written',
          );
        } finally {
          await chmod(dir, 0o755);
        }
      },
    );
  });

  it('starts from main, committing its uncommitted changes first', async () => {
    const { project, key, directory, changeSets } = await demo();
    await writeFile(
      join(project, 'cardRoot', key, 'index.adoc'),
      'Edited outside the app',
    );
    const events: ChangeSetLifecycleEvent[] = [];
    changeSets.subscribe((event) => events.push(event));

    const info = await changeSets.start('Rework', { activate: true });

    expect(info).toMatchObject({
      title: 'Rework',
      owner: ann,
      status: 'active',
      branch: `cyberismo/changesets/${info.id}`,
      active: true,
      behind: false,
      updating: false,
    });
    expect(info.id).toMatch(/^[a-z0-9]{8}$/);
    expect(await git(project, 'status', '--porcelain')).toBe('');
    expect(info.base).toBe(await new GitHistory(project).headCommit());
    expect(await git(project, 'log', '-1', '--format=%an|%s')).toBe(
      'Cyberismo Bot|Commit changes made in the project\n',
    );
    expect(await changeSets.list()).toEqual([info]);
    expect(await changeSets.get(info.id)).toEqual(info);
    expect(await changeSets.active()).toEqual(info);
    expect(await contentOf(directory, key, info.id)).toBe(
      'Edited outside the app',
    );
    expect(events.map(({ id, action, actor }) => [id, action, actor])).toEqual([
      [info.id, 'started', ann],
      [info.id, 'activated', ann],
    ]);
    expect(events[0].project).toBe('demo');
    await expect(changeSets.start('  ')).rejects.toThrow(DHValidationError);
  });

  it('starts from the last commit of a project that commits its writes, leaving hand edits alone', async () => {
    const { root, keys } = await folder({
      prefix: 'demo',
      git: true,
      ...PROJECT,
    });
    const project = join(root, 'demo');
    const [key] = keys.demo;
    const { directory } = await localFolder(root, {
      autocommit: true,
      changeSets: { dir: await worktreeFolder() },
    });
    const head = await new GitHistory(project).headCommit();
    const file = join(project, 'cardRoot', key, 'index.adoc');
    const original = await readFile(file, 'utf-8');
    await writeFile(file, 'Edited outside the app');

    const info = await (await directory.changeSets!('demo', ann))!.start(
      'From HEAD',
    );

    expect(info.base).toBe(head);
    expect(await new GitHistory(project).headCommit()).toBe(head);
    expect(await git(project, 'status', '--porcelain')).toBe(
      ` M cardRoot/${key}/index.adoc\n`,
    );
    expect(await readFile(file, 'utf-8')).toBe('Edited outside the app');
    expect(await contentOf(directory, key, info.id)).toBe(original);
  });

  it('works in a changeset apart from the project', async () => {
    const { project, key, directory, changeSets } = await demo();
    const { id } = await changeSets.start('Apart');
    const ws = await directory.open('demo', ann, identity, { target: id });

    await ws.cards.edit(key, 'In the changeset');

    expect(await contentOf(directory, key, 'main')).not.toBe(
      'In the changeset',
    );
    expect(await contentOf(directory, key, id)).toBe('In the changeset');
    // The write is a recorded step on the changeset's branch
    const head = await new GitHistory(ws.path).headCommit();
    const store = (await ChangeSetStore.forProject(project))!;
    expect((await store.journal(id).step(head))?.ops).toMatchObject([
      { kind: 'cards.edit', args: [key, 'In the changeset'] },
    ]);
    // The project moved on, so the changeset is behind
    const main = await directory.open('demo', ann, identity);
    await main.cards.edit(key, 'In the project');
    await git(project, 'add', '.');
    await commit(project, '-m', 'Project edit');
    expect((await changeSets.get(id)).behind).toBe(true);
    await expect(
      directory.open('demo', ann, identity, { target: 'zzzzzzzz' }),
    ).rejects.toThrow(ChangeSetNotFoundError);
    await expect(
      directory.open('demo', ann, identity, { target: '../etc' }),
    ).rejects.toThrow(ChangeSetNotFoundError);
  });

  it("keeps each user's active changeset until it is discarded", async () => {
    const { project, directory, changeSets, changeSetsOf } = await demo();
    const bobs = await changeSetsOf(bob);
    const one = await changeSets.start('One');
    const two = await changeSets.start('Two');
    const events: string[][] = [];
    changeSets.subscribe(({ action, id, actor }) =>
      events.push([action, id, actor.id]),
    );
    expect(await changeSets.active()).toBeUndefined();

    await changeSets.activate(one.id);
    await bobs.activate(one.id);
    expect((await changeSets.active())?.id).toBe(one.id);
    await changeSets.activate(two.id);
    expect((await changeSets.active())?.id).toBe(two.id);
    expect(
      (await changeSets.list()).map(({ id, active }) => [id, active]),
    ).toEqual([
      [one.id, false],
      [two.id, true],
    ]);

    // Agents follow their user; a connector works in the project
    const agents = await directory.open('demo', annsAgent, identity, {
      target: 'active',
    });
    expect(checkoutOf(agents).changeSet?.id).toBe(two.id);
    const syncs = await changeSetsOf(sync);
    await syncs.activate(one.id);
    expect(await syncs.active()).toBeUndefined();
    const connector = await directory.open('demo', sync, undefined, {
      target: 'active',
    });
    expect(checkoutOf(connector).changeSet).toBeUndefined();

    await bobs.discard(one.id);
    expect(await activeIds(project)).toEqual([two.id]);
    expect((await changeSets.active())?.id).toBe(two.id);
    await expect(bobs.activate(one.id)).rejects.toThrow(ChangeSetClosedError);
    await expect(bobs.activate(one.id)).rejects.toThrow('discarded');
    await changeSets.deactivate();
    expect(await changeSets.active()).toBeUndefined();
    // Nothing to deactivate
    await changeSets.deactivate();
    const ws = await directory.open('demo', ann, identity, {
      target: 'active',
    });
    expect(checkoutOf(ws).changeSet).toBeUndefined();
    expect(events).toEqual([
      ['activated', one.id, 'ann'],
      ['activated', one.id, 'bob'],
      ['activated', two.id, 'ann'],
      ['activated', one.id, 'sync'],
      ['discarded', one.id, 'bob'],
      ['deactivated', two.id, 'ann'],
    ]);
    expect((await changeSets.list()).map((info) => info.id)).toEqual([two.id]);
    expect(
      (await changeSets.list({ includeClosed: true })).map((info) => info.id),
    ).toEqual([one.id, two.id]);
  });

  it('opens a changeset once, however many ask at the same time', async () => {
    const { directory, changeSets } = await demo();
    const { id } = await changeSets.start('Once');

    const [first, second] = await Promise.all([
      directory.open('demo', ann, identity, { target: id }),
      directory.open('demo', bob, undefined, { target: id }),
    ]);

    expect(checkoutOf(first)).toBe(checkoutOf(second));
    expect(first.actor).toBe(ann);
    expect(second.actor).toBe(bob);
  });

  it('keeps a changeset in use open beyond the limit', async () => {
    // The limit is per server: the changesets are of two projects
    const { root } = await folder(
      { prefix: 'one', git: true, ...PROJECT },
      { prefix: 'two', git: true, ...PROJECT },
    );
    const { directory } = await localFolder(root, {
      changeSets: { dir: await worktreeFolder(), maxOpen: 1 },
    });
    const ones = (await directory.changeSets!('one', ann))!;
    const twos = (await directory.changeSets!('two', ann))!;
    const a = await ones.start('A');
    const b = await twos.start('B');
    const c = await ones.start('C');
    const open = async (prefix: string, id: string) =>
      checkoutOf(await directory.open(prefix, ann, identity, { target: id }));

    const inA = await open('one', a.id);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const write = inA.lock.write(SYSTEM_FRAME, () => held);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 60_000);
    const inB = await open('two', b.id);
    expect(inA.disposed).toBe(false);

    release();
    await write;
    vi.spyOn(Date, 'now').mockReturnValue(now + 120_000);
    const inC = await open('one', c.id);

    expect([inA.disposed, inB.disposed, inC.disposed]).toEqual([
      true,
      true,
      false,
    ]);
    // A closed changeset opens again
    expect(await open('one', a.id)).not.toBe(inA);
  });

  it('closes changesets left unused, keeping their worktrees', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const { directory, changeSets } = await demo();
    const { id } = await changeSets.start('Idle');
    const closed: ChangeSetLifecycleEvent[] = [];
    changeSets.subscribe(
      (event) => event.action === 'closed' && closed.push(event),
    );
    const ws = await directory.open('demo', ann, identity, { target: id });
    const checkout = checkoutOf(ws);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(checkout.disposed).toBe(false);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    // Closing runs on its own: wait for it in real time
    for (let i = 0; i < 100 && closed.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    expect(checkout.disposed).toBe(true);
    expect(closed).toMatchObject([{ id, action: 'closed' }]);
    expect(existsSync(ws.path)).toBe(true);
    const again = await directory.open('demo', ann, identity, { target: id });
    expect(checkoutOf(again)).not.toBe(checkout);
  });

  it('checks a changeset out again when its worktree went missing', async () => {
    const { root, project, key, dir, directory, changeSets } = await demo();
    const { id, base } = await changeSets.start('Recover');
    const ws = await directory.open('demo', ann, identity, { target: id });
    await ws.cards.edit(key, 'Kept');
    const kept = await new GitHistory(ws.path).headCommit();
    // A step file of a commit that is not on the branch
    const journal = (await ChangeSetStore.forProject(project))!.journal(id);
    const stray = join(journal.dir, 'steps', `${base}.json`);
    await writeFile(stray, '{}');
    await rm(ws.path, { recursive: true, force: true });

    // Another server over the same folders
    const { directory: later } = await localFolder(root, {
      changeSets: { dir },
    });

    expect(await contentOf(later, key, id)).toBe('Kept');
    expect(existsSync(ws.path)).toBe(true);
    // Opening keeps the steps of the branch alone
    expect(await journal.step(kept)).toBeDefined();
    expect(existsSync(stray)).toBe(false);
  });

  it('finds a worktree checked out under another folder', async () => {
    const { root, key, directory, changeSets } = await demo();
    const { id } = await changeSets.start('Elsewhere');
    const path = (await directory.open('demo', ann, identity, { target: id }))
      .path;
    const other = await worktreeFolder();

    const { directory: cli } = await localFolder(root, {
      changeSets: { dir: other },
    });
    const ws = await cli.open('demo', ann, identity, { target: id });

    expect(ws.path).toBe(path);
    expect(await contentOf(cli, key, id)).toBe(
      await contentOf(directory, key, id),
    );
  });

  it('has no changesets in the worktree of a changeset', async () => {
    const { directory, changeSets, project } = await demo();
    const { id } = await changeSets.start('Inside');
    const path = (await directory.open('demo', ann, identity, { target: id }))
      .path;

    const { directory: inside } = await localFolder(path, {
      changeSets: { dir: await worktreeFolder() },
    });
    try {
      expect(await inside.changeSets!('demo', ann, identity)).toBeUndefined();
      await expect(
        inside.open('demo', ann, identity, { target: id }),
      ).rejects.toThrow(
        new ChangeSetsUnavailableError(
          'demo',
          'The folder is the worktree of a changeset',
        ),
      );
    } finally {
      await inside.dispose?.();
    }
    // Which says where they are managed from
    expect(await changeSetOfFolder(path)).toBe(id);
    expect(await changeSetOfFolder(project)).toBeUndefined();
  });

  it('refuses writes to a changeset whose worktree is off its branch', async () => {
    const { key, directory, changeSets } = await demo();
    const { id, branch, base } = await changeSets.start('Detached');
    const ws = await directory.open('demo', ann, identity, { target: id });
    await git(ws.path, 'checkout', '--quiet', '--detach');

    const refused = ws.cards.edit(key, 'Lost');

    await expect(refused).rejects.toThrow(ChangeSetBusyError);
    expect(
      (await git(ws.path, 'rev-parse', branch, 'HEAD')).split('\n'),
    ).toEqual([base, base, '']);
    expect(await git(ws.path, 'status', '--porcelain')).toBe('');
    // Back on the branch, writes are let through again
    await git(ws.path, 'checkout', '--quiet', branch);
    await ws.cards.edit(key, 'Kept');
    expect(await contentOf(directory, key, id)).toBe('Kept');
  });

  it('puts a worktree that a rebuild left off its branch back on it', async () => {
    const { root, key, dir, directory, changeSets } = await demo();
    const { id, branch } = await changeSets.start('Cut short');
    const ws = await directory.open('demo', ann, identity, { target: id });
    await ws.cards.edit(key, 'Kept');
    const kept = await new GitHistory(ws.path).headCommit();
    // A rebuild made a commit on a detached HEAD, and a file, then stopped
    await git(ws.path, 'checkout', '--quiet', '--detach');
    const file = join(ws.path, 'cardRoot', key, 'index.adoc');
    await writeFile(file, 'Rebuilt');
    await git(ws.path, 'add', '.');
    await commit(ws.path, '-m', 'Rebuilt');
    await writeFile(file, 'Half rebuilt');

    // Another server over the same folders
    const { directory: later } = await localFolder(root, {
      changeSets: { dir },
    });
    const again = await later.open('demo', ann, identity, { target: id });

    expect(await new GitRepository(again.path).currentBranch()).toBe(branch);
    expect(await new GitHistory(again.path).headCommit()).toBe(kept);
    expect(await git(again.path, 'status', '--porcelain')).toBe('');
    expect(await contentOf(later, key, id)).toBe('Kept');
    await again.cards.edit(key, 'Written');
    expect(await contentOf(later, key, id)).toBe('Written');
    // What the worktree had is kept, as it cannot be told from a hand edit
    const { recoveredEdits } = await (await later.changeSets!(
      'demo',
      ann,
    ))!.get(id);
    expect(recoveredEdits?.files).toEqual([`cardRoot/${key}/index.adoc`]);
    expect(
      await git(
        again.path,
        'show',
        `${recoveredEdits!.ref}:cardRoot/${key}/index.adoc`,
      ),
    ).toBe('Half rebuilt');
  });

  it('keeps what was edited in a worktree after a crash under a ref until it is dropped', async () => {
    const { project, key, directory, changeSets } = await demo();
    const { id, branch, base } = await changeSets.start('Crashed');
    const worktree = (await new GitRepository(project).listWorktrees())[1].path;
    await git(worktree, 'checkout', '--quiet', '--detach');
    const store = (await ChangeSetStore.forProject(project))!;
    await store.saveRebuild(id, {
      v: 1,
      oldHead: base,
      base,
      onto: base,
      mode: 'update',
      startedAt: new Date().toISOString(),
    });
    // Edited by hand after the crash, before anything recovered it
    const card = join(worktree, 'cardRoot', key);
    await writeFile(join(card, 'index.adoc'), 'Edited after the crash');
    await writeFile(join(card, 'notes.txt'), 'A new file');

    const ws = await directory.open('demo', ann, identity, { target: id });

    expect(await new GitRepository(ws.path).currentBranch()).toBe(branch);
    expect(await git(ws.path, 'status', '--porcelain')).toBe('');
    const { recoveredEdits } = await changeSets.get(id);
    const ref = `refs/cyberismo/changesets/${id}/recovered`;
    expect(recoveredEdits).toEqual({
      ref,
      commit: (await git(project, 'rev-parse', ref)).trim(),
      at: expect.any(String),
      files: [`cardRoot/${key}/index.adoc`, `cardRoot/${key}/notes.txt`],
    });
    expect(
      await git(project, 'show', `${ref}:cardRoot/${key}/index.adoc`),
    ).toBe('Edited after the crash');
    expect(await git(project, 'show', `${ref}:cardRoot/${key}/notes.txt`)).toBe(
      'A new file',
    );
    expect((await git(project, 'rev-parse', `${ref}^`)).trim()).toBe(base);
    expect(await git(project, 'reflog', 'show', '--format=%gs', ref)).toBe(
      'Recover the worktree\n',
    );
    expect((await changeSets.list())[0].recoveredEdits).toEqual(recoveredEdits);

    await changeSets.dropRecoveredEdits(id);

    expect((await changeSets.get(id)).recoveredEdits).toBeUndefined();
    await expect(git(project, 'rev-parse', '--verify', ref)).rejects.toThrow();
    // Dropping again does nothing
    await changeSets.dropRecoveredEdits(id);
    await expect(changeSets.dropRecoveredEdits('abcd1234')).rejects.toThrow(
      ChangeSetNotFoundError,
    );
  });

  it('keeps what was edited in a worktree after a crash when the rebuild had moved the branch', async () => {
    const { root, project, key, dir, directory, changeSets } = await demo();
    const { id, branch, base } = await changeSets.start('Moved');
    const ws = await directory.open('demo', ann, identity, { target: id });
    // The rebuild moved the branch to a commit with its step, and crashed
    // before the worktree was back on the branch
    await ws.cards.edit(key, 'Rebuilt');
    const head = await new GitHistory(ws.path).headCommit();
    await git(ws.path, 'checkout', '--quiet', '--detach');
    const store = (await ChangeSetStore.forProject(project))!;
    await store.saveRebuild(id, {
      v: 1,
      oldHead: base,
      base,
      onto: base,
      mode: 'update',
      startedAt: new Date().toISOString(),
    });
    const file = join('cardRoot', key, 'index.adoc');
    await writeFile(join(ws.path, file), 'Edited after the crash');

    // Another server over the same folders
    const { directory: later } = await localFolder(root, {
      changeSets: { dir },
    });
    const again = await later.open('demo', ann, identity, { target: id });

    expect(store.hasRebuild(id)).toBe(false);
    expect(await new GitRepository(again.path).currentBranch()).toBe(branch);
    expect(await new GitHistory(again.path).headCommit()).toBe(head);
    expect(await git(again.path, 'status', '--porcelain')).toBe('');
    expect(await contentOf(later, key, id)).toBe('Rebuilt');
    const { recoveredEdits } = await (await later.changeSets!(
      'demo',
      ann,
    ))!.get(id);
    expect(recoveredEdits?.files).toEqual([`cardRoot/${key}/index.adoc`]);
    expect(await git(project, 'show', `${recoveredEdits!.ref}:${file}`)).toBe(
      'Edited after the crash',
    );
    expect(
      (await git(project, 'rev-parse', `${recoveredEdits!.ref}^`)).trim(),
    ).toBe(head);
  });

  it('closes a failed start again', async () => {
    const { project, changeSets } = await demo();
    vi.spyOn(GitRepository.prototype, 'addWorktree').mockRejectedValueOnce(
      new Error('no worktree'),
    );

    await expect(
      changeSets.start('Failed', { activate: true }),
    ).rejects.toThrow('no worktree');

    expect(await changeSets.list()).toEqual([]);
    expect(await changeSets.active()).toBeUndefined();
    expect(await branches(project)).toBe('');
  });

  it('discards a changeset, keeping its work recoverable', async () => {
    const { project, key, directory, changeSets } = await demo();
    const { id, branch } = await changeSets.start('Abandon', {
      activate: true,
    });
    const ws = await directory.open('demo', ann, identity, { target: id });
    await ws.cards.edit(key, 'Draft');
    const events: string[] = [];
    changeSets.subscribe(({ action }) => events.push(action));

    await changeSets.discard(id);

    expect(await changeSets.get(id)).toMatchObject({
      status: 'discarded',
      discarded: { by: ann },
      active: false,
      behind: false,
    });
    expect(await activeIds(project)).toEqual([]);
    expect(checkoutOf(ws).disposed).toBe(true);
    expect(existsSync(ws.path)).toBe(false);
    expect(await branches(project)).toBe('');
    expect(
      await git(
        project,
        'show',
        `refs/cyberismo/changesets/discarded/${id}:cardRoot/${key}/index.adoc`,
      ),
    ).toBe('Draft');
    expect(events).toEqual(['closed', 'discarded']);
    await expect(
      directory.open('demo', ann, identity, { target: id }),
    ).rejects.toThrow(ChangeSetClosedError);
    await expect(changeSets.discard(id)).rejects.toThrow(ChangeSetClosedError);
    expect(branch).toBe(`cyberismo/changesets/${id}`);
  });

  it('archives a write under way when its changeset is discarded, or refuses it', async () => {
    const { project, key, directory, changeSets } = await demo();
    const { id } = await changeSets.start('Raced');
    // The changeset's checkout is still opening when the discard starts
    let started!: () => void;
    const starting = new Promise<void>((resolve) => (started = resolve));
    let opened!: () => void;
    const opening = new Promise<void>((resolve) => (opened = resolve));
    const open = Checkout.open.bind(Checkout);
    vi.spyOn(Checkout, 'open').mockImplementation(async (...args) => {
      const checkout = await open(...args);
      started();
      await opening;
      return checkout;
    });
    const handle = directory.open('demo', ann, identity, { target: id });
    const settled = handle
      .then((ws) => ws.cards.edit(key, 'Raced'))
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    await starting;
    // It opens once the discard holds the changeset
    const whileClosing = ChangeSetPool.prototype.whileClosing;
    vi.spyOn(ChangeSetPool.prototype, 'whileClosing').mockImplementation(
      function (this: ChangeSetPool, ...args) {
        const closing = whileClosing.apply(this, args);
        opened();
        return closing as never;
      },
    );
    // The write lands while the discard archives the branch, unless the
    // discard waits for it
    const updateRef = GitRepository.prototype.updateRef;
    vi.spyOn(GitRepository.prototype, 'updateRef').mockImplementation(
      async function (this: GitRepository, ...args) {
        if (args[0].startsWith('refs/cyberismo/changesets/discarded/')) {
          await settled;
        }
        return updateRef.apply(this, args);
      },
    );

    await changeSets.discard(id);

    // The open under way ended, and the discard closed what it opened
    expect(checkoutOf(await handle).disposed).toBe(true);
    const refused = await settled;
    const archived = await git(
      project,
      'show',
      `refs/cyberismo/changesets/discarded/${id}:cardRoot/${key}/index.adoc`,
    );
    if (refused) {
      expect(refused).toBeInstanceOf(ChangeSetBusyError);
      expect(archived).not.toBe('Raced');
    } else {
      expect(archived).toBe('Raced');
    }
    await expect(
      directory.open('demo', ann, identity, { target: id }),
    ).rejects.toThrow(ChangeSetClosedError);
  });

  it('finishes closing a changeset left half closed', async () => {
    const { root, project, dir, changeSets } = await demo();
    const { id, branch } = await changeSets.start('Crashed', {
      activate: true,
    });
    const worktree = (await new GitRepository(project).listWorktrees())[1].path;
    // The record was saved as discarded, but nothing else happened
    const record = join(
      project,
      '.git',
      'cyberismo',
      'projects',
      '%2F',
      'changesets',
      id,
      'record.json',
    );
    const saved = JSON.parse(await readFile(record, 'utf-8'));
    await writeFile(record, JSON.stringify({ ...saved, status: 'discarded' }));

    await localFolder(root, { changeSets: { dir } });

    expect(existsSync(worktree)).toBe(false);
    expect(await git(project, 'branch', '--list', branch)).toBe('');
    expect(
      (
        await git(
          project,
          'rev-parse',
          `refs/cyberismo/changesets/discarded/${id}`,
        )
      ).trim(),
    ).toBe(saved.base);
    expect(await activeIds(project)).toEqual([]);
    // Doing it again changes nothing
    await localFolder(root, { changeSets: { dir } });
    expect((await changeSets.get(id)).status).toBe('discarded');
  });

  it('can finish closing a changeset interrupted part-way', async () => {
    const { root, project, dir, changeSets } = await demo();
    const { id, branch } = await changeSets.start('Interrupted');
    vi.spyOn(GitRepository.prototype, 'deleteBranch').mockRejectedValueOnce(
      new Error('interrupted'),
    );

    await expect(changeSets.discard(id)).rejects.toThrow('interrupted');

    // The record says discarded, so a clean-up knows what to finish
    expect((await changeSets.get(id)).status).toBe('discarded');
    expect(await git(project, 'branch', '--list', branch)).not.toBe('');
    await localFolder(root, { changeSets: { dir } });
    expect(await git(project, 'branch', '--list', branch)).toBe('');
  });

  it('marks a changeset whose branch is gone as discarded', async () => {
    const { root, project, dir, changeSets } = await demo();
    const { id, branch } = await changeSets.start('Lost');
    const worktree = (await new GitRepository(project).listWorktrees())[1].path;
    await git(project, 'worktree', 'remove', '--force', worktree);
    await git(project, 'branch', '-D', branch);

    await localFolder(root, { changeSets: { dir } });

    expect(await changeSets.get(id)).toMatchObject({
      status: 'discarded',
      discarded: { by: { kind: 'system' } },
    });
    await expect(
      git(project, 'rev-parse', `refs/cyberismo/changesets/discarded/${id}`),
    ).rejects.toThrow();
  });

  it('leaves a changeset with a rebuild cut short to its recovery, which puts it back on its branch', async () => {
    const { root, project, key, dir, directory, changeSets } = await demo();
    const { id, branch, base } = await changeSets.start('Rebuilding');
    const worktree = (await new GitRepository(project).listWorktrees())[1].path;
    await git(worktree, 'checkout', '--quiet', '--detach');
    const store = (await ChangeSetStore.forProject(project))!;
    const journal = {
      v: 1,
      oldHead: base,
      base,
      onto: base,
      mode: 'update',
      startedAt: new Date().toISOString(),
    } as const;
    await store.saveRebuild(id, journal);
    const stray = join(
      store.journal(id).dir,
      'steps',
      `${'0'.repeat(40)}.json`,
    );
    await mkdir(dirname(stray), { recursive: true });
    await writeFile(stray, '{}');

    expect((await changeSets.get(id)).updating).toBe(true);
    // A clean-up leaves it alone, even when its record says it was closed
    const record = (await store.record(id))!;
    await store.saveRecord({ ...record, status: 'discarded' });
    await localFolder(root, { changeSets: { dir } });
    expect(await git(project, 'branch', '--list', branch)).not.toBe('');
    expect(existsSync(stray)).toBe(true);
    await store.saveRecord(record);

    // Opening it recovers it: the branch never moved
    const ws = await directory.open('demo', ann, identity, { target: id });
    expect(await new GitRepository(ws.path).currentBranch()).toBe(branch);
    expect(existsSync(stray)).toBe(false);
    expect(store.hasRebuild(id)).toBe(false);
    expect((await changeSets.get(id)).updating).toBe(false);
    await ws.cards.edit(key, 'Written');
    expect(await contentOf(directory, key, id)).toBe('Written');
  });

  it('leaves alone a changeset branch that has no record', async () => {
    const { root, project, dir, changeSets } = await demo();
    await changeSets.start('Has a record');
    await git(project, 'branch', 'cyberismo/changesets/orphan00');

    await localFolder(root, { changeSets: { dir } });

    expect(await branches(project)).toContain('cyberismo/changesets/orphan00');
  });

  it('closes the changesets and the projects when the folder is disposed', async () => {
    const { directory, changeSets } = await demo();
    const { id } = await changeSets.start('Disposed');
    const ws = await directory.open('demo', ann, identity, { target: id });
    const main = await directory.open('demo', ann, identity);
    const closed: string[] = [];
    changeSets.subscribe(
      (event) => event.action === 'closed' && closed.push(event.id),
    );

    await directory.dispose!();

    expect(checkoutOf(ws).disposed).toBe(true);
    expect(checkoutOf(main).disposed).toBe(true);
    expect(closed).toEqual([id]);
    await expect(
      directory.open('demo', ann, identity, { target: id }),
    ).rejects.toThrow(WorkspaceDisposedError);
    await expect(changeSets.start('Too late')).rejects.toThrow(
      WorkspaceDisposedError,
    );
    expect((await changeSets.list()).map((info) => info.id)).toEqual([id]);
  });

  it('closes the changesets of a project before reloading it', async () => {
    const { directory, changeSets } = await demo();
    const { id } = await changeSets.start('Reloaded');
    const ws = await directory.open('demo', ann, identity, { target: id });
    const closed: string[] = [];
    changeSets.subscribe(
      (event) => event.action === 'closed' && closed.push(event.id),
    );

    await directory.replace('demo');

    expect(checkoutOf(ws).disposed).toBe(true);
    expect(closed).toEqual([id]);
    const again = await directory.open('demo', ann, identity, { target: id });
    expect(checkoutOf(again).disposed).toBe(false);
  });

  it('refuses to rename the project while changesets are open', async () => {
    const { directory, changeSets } = await demo();
    const { id } = await changeSets.start('Open');
    const main = await directory.open('demo', ann, identity);

    await expect(directory.rename('demo', 'renamed', ann)).rejects.toThrow(
      ChangeSetsOpenError,
    );
    await expect(renameProject(main, 'renamed')).rejects.toThrow(
      `The project has open changesets (${id})`,
    );

    await changeSets.discard(id);
    await directory.rename('demo', 'renamed', ann);
    expect((await directory.list()).map((project) => project.prefix)).toEqual([
      'renamed',
    ]);
  });

  it('starts a changeset while a write of the project renames it', async () => {
    const { project, directory, changeSets } = await demo();
    const main = await directory.open('demo', ann, identity);
    const lock = checkoutOf(main).lock;
    let reached!: () => void;
    const waiting = new Promise<void>((resolve) => (reached = resolve));
    // The start runs outside the write, as another request's would
    let go!: () => void;
    const starting = new Promise<void>((resolve) => (go = resolve)).then(() =>
      changeSets.start('Meanwhile'),
    );

    // The start waits for the project's lock, which the write holds
    const renamed = main.atomic(async () => {
      const spies = (['write', 'exclusive'] as const).map((method) => {
        const original = lock[method].bind(lock) as (
          ...args: unknown[]
        ) => Promise<unknown>;
        return vi.spyOn(lock, method).mockImplementation(((
          ...args: unknown[]
        ) => {
          reached();
          return original(...args);
        }) as never);
      });
      go();
      await waiting;
      spies.forEach((spy) => spy.mockRestore());
      await renameProject(main, 'renamed');
    }, 'Rename the project');

    const [, info] = await within(15_000, Promise.all([renamed, starting]));

    expect((await directory.list()).map((p) => p.prefix)).toEqual(['renamed']);
    // The changeset starts from the renamed project
    expect(info.base).toBe(await new GitHistory(project).headCommit());
    expect(
      JSON.parse(
        await git(
          project,
          'show',
          `${info.base}:.cards/local/cardsConfig.json`,
        ),
      ).cardKeyPrefix,
    ).toBe('renamed');
  });

  it('starts a changeset and renames the project at the same time', async () => {
    const { project, directory, changeSets } = await demo();

    const [started, renamed] = await within(
      15_000,
      Promise.allSettled([
        changeSets.start('Meanwhile'),
        directory.rename('demo', 'renamed', ann),
      ]),
    );

    expect(started.status).toBe('fulfilled');
    // The rename ran first, and the changeset starts from the renamed
    // project; or the rename saw the changeset and was refused
    if (renamed.status === 'rejected') {
      expect(renamed.reason).toBeInstanceOf(ChangeSetsOpenError);
    }
    const { base } = (started as PromiseFulfilledResult<ChangeSetInfo>).value;
    expect(
      JSON.parse(
        await git(project, 'show', `${base}:.cards/local/cardsConfig.json`),
      ).cardKeyPrefix,
    ).toBe(renamed.status === 'fulfilled' ? 'renamed' : 'demo');
  });

  // A project that commits its writes, with a changeset of Ann's started
  // when `open` is set, and changes made by hand to card A's content and a
  // new file.
  async function editedByHand(open: boolean) {
    const { root, keys } = await folder({
      prefix: 'demo',
      git: true,
      ...PROJECT,
    });
    const project = join(root, 'demo');
    const [key] = keys.demo;
    const { directory } = await localFolder(root, {
      autocommit: true,
      changeSets: { dir: await worktreeFolder() },
    });
    const changeSets = (await directory.changeSets!('demo', ann))!;
    if (open) {
      await changeSets.start('Open');
    }
    const file = join(project, 'cardRoot', key, 'index.adoc');
    await writeFile(file, 'Edited outside the app');
    await writeFile(join(project, 'cardRoot', 'notes.txt'), 'New');
    return {
      project,
      key,
      directory,
      changeSets,
      main: await directory.open('demo', ann, identity),
      // Whether the changes made by hand are there still
      kept: async () => {
        expect(await readFile(file, 'utf-8')).toBe('Edited outside the app');
        expect(await git(project, 'status', '--porcelain')).toBe(
          ` M cardRoot/${key}/index.adoc\n?? cardRoot/notes.txt\n`,
        );
      },
    };
  }

  it('refuses to rename a project that commits its writes, keeping its hand edits', async () => {
    const { directory, kept } = await editedByHand(true);

    await expect(directory.rename('demo', 'renamed', ann)).rejects.toThrow(
      ChangeSetsOpenError,
    );

    await kept();
  });

  it('refuses a rename that a start got ahead of, keeping the hand edits', async () => {
    const { directory, changeSets, main, kept } = await editedByHand(false);
    const lock = checkoutOf(main).lock;
    // The project is busy: the start waits for its lock, then the rename
    let release!: () => void;
    const busy = lock.exclusive(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const exclusive = vi.spyOn(lock, 'exclusive');
    const write = vi.spyOn(lock, 'write');
    const started = changeSets.start('First');
    await vi.waitFor(() => expect(exclusive).toHaveBeenCalled());
    const renamed = directory.rename('demo', 'renamed', ann);
    renamed.catch(() => {});
    await vi.waitFor(() => expect(write).toHaveBeenCalled());

    release();
    await busy;

    // The start saved its record before the rename's write was let in
    await expect(renamed).rejects.toThrow(ChangeSetsOpenError);
    await started;
    await kept();
  });

  it('refuses a rename inside a write of the project, keeping the hand edits', async () => {
    const { key, main, kept } = await editedByHand(true);

    await expect(
      main.atomic(() => renameProject(main, 'renamed'), 'Rename'),
    ).rejects.toThrow(ChangeSetsOpenError);

    await kept();
    // A write that changed something before the refusal is undone, as any
    // write that fails
    await expect(
      main.atomic(async () => {
        await main.cards.edit(key, 'In the write');
        await renameProject(main, 'renamed');
      }, 'Edit and rename'),
    ).rejects.toThrow(ChangeSetsOpenError);
    expect((await main.cards.details(key)).content).not.toBe('In the write');
  });

  it('turns changesets off for a project whose repository holds the folder', async () => {
    // The folder is outside the projects, but inside their repository
    const { root } = await folder({ prefix: 'demo', ...PROJECT });
    await makeRepository(root);
    const { directory } = await localFolder(join(root, 'demo'), {
      changeSets: { dir: join(root, 'changesets') },
    });

    expect(await directory.changeSets!('demo', ann)).toBeUndefined();
    await expect(
      directory.open('demo', ann, identity, { target: 'abcd1234' }),
    ).rejects.toThrow('inside the git repository of the project');
  });

  it('turns changesets off when told', async () => {
    const { root } = await folder({ prefix: 'demo', git: true, ...PROJECT });
    const { directory } = await localFolder(root, { changeSets: false });

    expect(await directory.changeSets!('demo', ann)).toBeUndefined();
  });

  it('records the writes made with the CLI in a worktree', async () => {
    const { project, key, directory, changeSets } = await demo();
    const { id } = await changeSets.start('From the CLI');
    const path = (await directory.open('demo', ann, identity, { target: id }))
      .path;

    // The server is in the middle of a write: its step is pending, and its
    // commit has not landed
    const journal = (await ChangeSetStore.forProject(project))!.journal(id);
    const inFlight: PendingStep = {
      v: 1,
      id: 'in-flight',
      parent: await new GitHistory(path).headCommit(),
      actor: ann,
      at: new Date().toISOString(),
      timeZone: 'UTC',
      message: 'Edit',
      schemaVersion: 8,
      ops: [],
    };
    await journal.prepare(inFlight);

    // The CLI opens the folder it is given, with a checkout of its own
    const cli = await openProjectAt(path, ann, identity);
    try {
      expect(checkoutOf(cli).changeSet?.id).toBe(id);
      expect(await journal.pending()).toEqual(inFlight);
      await cli.cards.edit(key, 'From the CLI');

      const head = await new GitHistory(path).headCommit();
      const store = (await ChangeSetStore.forProject(project))!;
      expect((await store.journal(id).step(head))?.ops).toMatchObject([
        { kind: 'cards.edit', args: [key, 'From the CLI'] },
      ]);
    } finally {
      await checkoutOf(cli).dispose();
    }
    // The project itself is not a changeset's
    const main = await openProjectAt(project, ann, identity);
    expect(checkoutOf(main).changeSet).toBeUndefined();
    await checkoutOf(main).dispose();
  });

  it('refuses the writes of the CLI in a worktree off its branch', async () => {
    const { key, directory, changeSets } = await demo();
    const { id } = await changeSets.start('Detached');
    const ws = await directory.open('demo', ann, identity, { target: id });
    await ws.cards.edit(key, 'Recorded');
    const head = (await git(ws.path, 'rev-parse', 'HEAD')).trim();
    // As a rebuild leaves it until it ends or is recovered
    await git(ws.path, 'checkout', '--quiet', '--detach');

    const cli = await openProjectAt(ws.path, ann, identity);
    try {
      expect(checkoutOf(cli).changeSet?.id).toBe(id);
      await expect(cli.cards.edit(key, 'From the CLI')).rejects.toBeInstanceOf(
        ChangeSetBusyError,
      );
    } finally {
      await checkoutOf(cli).dispose();
    }

    expect((await git(ws.path, 'rev-parse', 'HEAD')).trim()).toBe(head);
    expect(
      (await git(ws.path, 'rev-parse', `cyberismo/changesets/${id}`)).trim(),
    ).toBe(head);
    expect(await git(ws.path, 'status', '--porcelain')).toBe('');
  });

  it('binds no other worktree to a changeset while it rebuilds', async () => {
    const { project, key, directory, changeSets } = await demo();
    const { id, base } = await changeSets.start('Rebuilding');
    const ws = await directory.open('demo', ann, identity, { target: id });
    // As a rebuild leaves it, with its record of the rebuild
    await git(ws.path, 'checkout', '--quiet', '--detach');
    const store = (await ChangeSetStore.forProject(project))!;
    await store.saveRebuild(id, {
      v: 1,
      oldHead: base,
      base,
      onto: base,
      mode: 'update',
      startedAt: new Date().toISOString(),
    });
    // Worktrees of the user's own, detached and on a branch of theirs
    const others = await tempDir('cyberismo-elsewhere-');
    await git(
      project,
      'worktree',
      'add',
      '--quiet',
      '--detach',
      join(others, 'copy'),
      `cyberismo/changesets/${id}`,
    );
    await git(
      project,
      'worktree',
      'add',
      '--quiet',
      '-b',
      'feature',
      join(others, 'feature'),
    );
    try {
      for (const path of [
        project,
        join(others, 'copy'),
        join(others, 'feature'),
      ]) {
        const cli = await openProjectAt(path, ann, identity);
        try {
          expect(checkoutOf(cli).changeSet).toBeUndefined();
          await cli.cards.edit(key, `Edited in ${path}`);
        } finally {
          await checkoutOf(cli).dispose();
        }
      }
      // The changeset's own worktree is bound, by its folder's name
      const cli = await openProjectAt(ws.path, ann, identity);
      try {
        expect(checkoutOf(cli).changeSet?.id).toBe(id);
      } finally {
        await checkoutOf(cli).dispose();
      }
    } finally {
      await store.removeRebuild(id);
    }
  });
});

describe('changeset worktrees', { timeout: 60_000 }, () => {
  describe('of a project at the root of its repository', () => {
    it('checks out every file, leaving the repository settings alone', async () => {
      const { root, keys } = await folder({
        prefix: 'demo',
        git: true,
        ...PROJECT,
      });
      const project = join(root, 'demo');
      const config = await readFile(join(project, '.git', 'config'), 'utf-8');
      const { directory } = await localFolder(root, {
        changeSets: { dir: await worktreeFolder() },
      });
      const changeSets = (await directory.changeSets!('demo', ann))!;
      const { id } = await changeSets.start('Plain');

      const ws = await directory.open('demo', ann, identity, { target: id });

      expect(
        (await git(ws.path, 'ls-files')).split('\n').filter(Boolean),
      ).toEqual((await git(project, 'ls-files')).split('\n').filter(Boolean));
      expect(await git(ws.path, 'rev-parse', '--show-prefix')).toBe('\n');
      expect(await readFile(join(project, '.git', 'config'), 'utf-8')).toBe(
        config,
      );
      await expect(git(ws.path, 'sparse-checkout', 'list')).rejects.toThrow();
      expect((await ws.cards.details(keys.demo[0])).metadata?.title).toBe('A');
    });
  });

  // A repository holding two projects, 'one' and 'two', in subfolders
  describe('of a project in a repository of several projects', () => {
    it("keeps each project's changesets to itself", async () => {
      const { ones, twos } = await twoProjects(PROJECT);

      const info = await ones.start('Only one', { activate: true });

      expect(await twos.list({ includeClosed: true })).toEqual([]);
      expect(await twos.active()).toBeUndefined();
      expect((await ones.active())?.id).toBe(info.id);
      await expect(twos.get(info.id)).rejects.toThrow('not found');
    });

    it('checks out only its project', async () => {
      const { root, keys, directory, ones } = await twoProjects(PROJECT);
      const { id } = await ones.start('Sparse');

      const ws = await directory.open('one', ann, identity, { target: id });

      const worktree = dirname(ws.path);
      expect(ws.path).toBe(join(worktree, 'one'));
      expect(existsSync(join(ws.path, 'cardRoot'))).toBe(true);
      expect(existsSync(join(worktree, 'two'))).toBe(false);
      expect(await git(ws.path, 'status', '--porcelain')).toBe('');
      // The main worktree keeps every project
      expect(existsSync(join(root, 'two', 'cardRoot'))).toBe(true);
      expect(await git(root, 'config', 'extensions.worktreeConfig')).toBe(
        'true\n',
      );
      expect((await ws.cards.details(keys.one[0])).metadata?.title).toBe('A');

      // Writes commit the project's files alone
      await ws.cards.edit(keys.one[0], 'Edited');
      const files = (
        await git(ws.path, 'show', '--name-only', '--format=', 'HEAD')
      )
        .split('\n')
        .filter(Boolean);
      expect(files).toContain(`one/cardRoot/${keys.one[0]}/index.adoc`);
      expect(files.every((file) => file.startsWith('one/'))).toBe(true);
    });

    it('refuses to rebuild a changeset with a commit outside its project', async () => {
      const { keys, directory, ones } = await twoProjects(PROJECT);
      const info = await ones.start('Outside');
      const ws = await directory.open('one', ann, identity, {
        target: info.id,
      });
      await ws.cards.edit(keys.one[0], 'Edited');
      const history = new GitHistory(ws.path);
      const journal = (await ChangeSetStore.forProject(ws.path))!.journal(
        info.id,
      );
      const step = (await journal.step(await history.headCommit()))!;
      // The recorded commit is changed to take in a file outside the
      // project, and filed again under its new SHA
      const worktree = dirname(ws.path);
      await writeFile(join(worktree, 'README.md'), 'Changed\n');
      await git(worktree, 'add', 'README.md');
      await commit(worktree, '--amend', '--no-edit');
      const amended = await history.headCommit();
      await writeFile(
        join(journal.dir, 'steps', `${amended}.json`),
        JSON.stringify({ ...step, commit: amended }),
      );

      const rebuilt = rebuild(checkoutOf(ws), {
        base: info.base,
        onto: info.base,
        mode: 'update',
        actor: ann,
      });

      await expect(rebuilt).rejects.toThrow(ChangeSetUnrecordedError);
      await expect(rebuilt).rejects.toMatchObject({
        details: { dirty: false, commits: [amended] },
      });
    });
  });
});
