// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  cp,
  mkdir,
  readdir,
  readFile,
  rename,
  writeFile,
} from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';

import { DEFAULT_HUB } from '@cyberismo/assets';
import { logToStream } from '@cyberismo/node-common/log';

import { Workspace } from '../../../src/api/workspace.js';
import { localFolder } from '../../../src/api/directory/local-folder.js';
import {
  ActionDeniedError,
  ProjectExistsError,
  ProjectNotFoundError,
} from '../../../src/shared/exceptions/index.js';
import { resetEgressDispatcherForTest } from '../../../src/shared/utils/egress.js';
import { GitManager } from '../../../src/infra/git/git-manager.js';
import { SYSTEM_ACTOR } from '../../../src/infra/tx/tx-record.js';
import {
  isolatedGitEnv,
  OFFLINE_EGRESS_PROXY,
} from '../../helpers/project-snapshot.js';
import { folders } from './folder.js';
import { buildProject } from '../../helpers/project-builder.js';
import { checkoutOf } from '../../../src/state/checkout/internal.js';
import {
  PERMIT_ALL,
  PERMIT_READ,
  type Permits,
} from '../../../src/api/authorization.js';

const folder = folders();

const ann = {
  actor: { kind: 'user', id: 'ann', name: 'Ann' },
  identity: { name: 'Ann', email: 'ann@example.com' },
} as const;

const git = (cwd: string, ...args: string[]) =>
  promisify(execFile)('git', args, { cwd }).then(({ stdout }) => stdout.trim());

// Holds the next call of `method` until `release`; `reached` resolves when it
// starts.
function hold<T extends object>(target: T, method: keyof T & string) {
  let reached!: () => void;
  let release!: () => void;
  const atCall = new Promise<void>((resolve) => (reached = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const original = target[method] as any;
  const spy = vi
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .spyOn(target, method as any)
    .mockImplementationOnce(async function (this: unknown, ...args: unknown[]) {
      reached();
      await released;
      return original.apply(this, args);
    });
  return { reached: atCall, release, restore: () => spy.mockRestore() };
}

// A repository at its root holding a project per spec.
async function repoOf(...specs: Parameters<typeof folder>) {
  const source = await folder(...specs);
  await commitAll(source.root);
  return source;
}

// Makes `path` a repository with its files committed.
async function commitAll(path: string) {
  await git(path, 'init', '--initial-branch=main');
  await git(path, 'add', '.');
  await git(
    path,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'Projects',
  );
}

describe('localFolder', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens every project in the folder and lists it', async () => {
    const { root } = await folder(
      { prefix: 'one', name: 'One' },
      { prefix: 'two', name: 'Two' },
    );
    const { directory, failed } = await localFolder(root);
    await (
      await directory.open('two', SYSTEM_ACTOR, PERMIT_ALL)
    ).settings.update({ category: 'Ops' });

    expect(failed).toEqual([]);
    const listed = await directory.list(() => PERMIT_ALL);
    expect(listed.sort((a, b) => a.prefix.localeCompare(b.prefix))).toEqual([
      { prefix: 'one', name: 'One' },
      { prefix: 'two', name: 'Two', category: 'Ops' },
    ]);
  });

  it('lists only the projects the permits for each let the caller read', async () => {
    const { root } = await folder({ prefix: 'one' }, { prefix: 'two' });
    const { directory } = await localFolder(root);
    const asked: string[] = [];

    const listed = await directory.list((prefix) => (request) => {
      asked.push(`${prefix} ${request.action}`);
      return prefix === 'two';
    });

    expect(listed.map((p) => p.prefix)).toEqual(['two']);
    expect(asked.sort()).toEqual(['one project.read', 'two project.read']);
  });

  it("needs the caller's permits to list", async () => {
    const { root } = await folder({ prefix: 'one' });
    const { directory } = await localFolder(root);
    // @ts-expect-error: the caller's permits are required
    await expect(directory.list()).rejects.toThrow();
  });

  it('refuses to open a project the caller may do nothing in as if it did not exist', async () => {
    const { root } = await folder({ prefix: 'one' });
    const { directory } = await localFolder(root);
    const nothing: Permits = () => false;
    const failure = (prefix: string, permits: Permits) =>
      directory.open(prefix, SYSTEM_ACTOR, permits).catch((error) => error);

    const unreadable = await failure('one', nothing);
    const unknown = await failure('one-gone', PERMIT_ALL);

    expect(unreadable).toBeInstanceOf(ProjectNotFoundError);
    expect(unknown).toBeInstanceOf(ProjectNotFoundError);
    expect(unreadable.message).toBe(unknown.message.replace('one-gone', 'one'));
    await expect(
      directory.open('one', SYSTEM_ACTOR, PERMIT_READ),
    ).resolves.toBeDefined();
  });

  it('neither lists nor opens a project for permits that answer a Promise', async () => {
    const { root } = await folder({ prefix: 'one' });
    const { directory } = await localFolder(root);
    const promised = (() => Promise.resolve(true)) as unknown as Permits;

    expect(await directory.list(() => promised)).toEqual([]);
    await expect(directory.open('one', SYSTEM_ACTOR, promised)).rejects.toThrow(
      ProjectNotFoundError,
    );
  });

  it.each<[string, Permits]>([
    ['reading', (request) => request.action === 'project.read'],
    ['writing cards', (request) => request.action === 'cards.write'],
    [
      'changing the configuration only',
      (request) => request.action === 'configuration.write',
    ],
  ])('opens a project for a caller %s', async (_, permits) => {
    const { root } = await folder({ prefix: 'one' });
    const { directory } = await localFolder(root);
    await expect(
      directory.open('one', SYSTEM_ACTOR, permits),
    ).resolves.toBeDefined();
  });

  it('opens a folder that is itself a project', async () => {
    const { root } = await folder({ prefix: 'solo' });
    const { directory } = await localFolder(join(root, 'solo'));

    expect(
      (await directory.list(() => PERMIT_ALL)).map((p) => p.prefix),
    ).toEqual(['solo']);
  });

  it('reports a project that fails to load under its prefix and still opens the others', async () => {
    const { root } = await folder({ prefix: 'broken' }, { prefix: 'good' });
    const brokenPath = join(root, 'elsewhere');
    await rename(join(root, 'broken'), brokenPath);
    // Found by the scan, refused by the schema gate.
    await writeFile(
      join(brokenPath, '.cards', 'local', 'cardsConfig.json'),
      JSON.stringify({ cardKeyPrefix: 'broken', name: 'Broken' }),
    );

    const { directory, failed } = await localFolder(root);

    expect(
      (await directory.list(() => PERMIT_ALL)).map((p) => p.prefix),
    ).toEqual(['good']);
    expect(failed).toEqual([
      {
        prefix: 'broken',
        errors: [
          expect.stringContaining(`Failed to load project (${brokenPath}):`),
        ],
      },
    ]);
    await expect(
      directory.open('broken', SYSTEM_ACTOR, PERMIT_ALL),
    ).rejects.toThrow(ProjectNotFoundError);
  });

  it('opens a project two folders down', async () => {
    const { root } = await folder({ prefix: 'deep' });
    await mkdir(join(root, 'repo'));
    await rename(join(root, 'deep'), join(root, 'repo', 'deep'));

    const { directory } = await localFolder(root);

    expect(
      (await directory.list(() => PERMIT_ALL)).map((p) => p.prefix),
    ).toEqual(['deep']);
  });

  it('keeps one project of a prefix two folders have, warning of the other', async () => {
    const { root } = await folder({ prefix: 'dup' });
    await cp(join(root, 'dup'), join(root, 'copy'), { recursive: true });

    const { directory, failed, warnings } = await localFolder(root);

    expect(
      (await directory.list(() => PERMIT_ALL)).map((p) => p.prefix),
    ).toEqual(['dup']);
    expect(failed).toEqual([]);
    expect(warnings).toEqual([
      {
        code: 'duplicate-project-prefix',
        message: expect.stringMatching(
          /^Skipped the folder '(copy|dup)': prefix 'dup' is already used by '(copy|dup)'$/,
        ),
        details: expect.objectContaining({ prefix: 'dup' }),
      },
    ]);
  });

  it('skips a project whose configuration names no prefix, warning of it', async () => {
    const { root } = await folder({ prefix: 'bad' }, { prefix: 'good' });
    await writeFile(
      join(root, 'bad', '.cards', 'local', 'cardsConfig.json'),
      JSON.stringify({ invalid: true }),
    );

    const { directory, failed, warnings } = await localFolder(root);

    expect(
      (await directory.list(() => PERMIT_ALL)).map((p) => p.prefix),
    ).toEqual(['good']);
    expect(failed).toEqual([]);
    expect(warnings).toEqual([
      {
        code: 'invalid-project-folder',
        message:
          "Skipped the folder 'bad': Invalid project configuration in " +
          `'${join('.cards', 'local', 'cardsConfig.json')}': missing cardKeyPrefix or name`,
        details: { path: 'bad' },
      },
    ]);
  });

  it('refuses a project folder whose configuration names no prefix', async () => {
    const { root } = await folder({ prefix: 'bad' });
    await writeFile(
      join(root, 'bad', '.cards', 'local', 'cardsConfig.json'),
      JSON.stringify({ invalid: true }),
    );

    await expect(localFolder(join(root, 'bad'))).rejects.toThrow(
      'Invalid project configuration',
    );
  });

  it('refuses a folder it cannot scan', async () => {
    await expect(localFolder('/nonexistent/cyberismo-folder')).rejects.toThrow(
      'does not exist or is not a directory',
    );
  });

  it('logs opening the projects of a folder with their prefix, and adds nothing to what a host runs', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const records: any[] = [];
    logToStream({
      stream: { write: (line: string) => records.push(JSON.parse(line)) },
      level: 'trace',
    });
    onTestFinished(() => logToStream({ stream: { write: () => {} } }));
    const project = await buildProject({
      git: true,
      prefix: 'tagged',
      cards: [{ title: 'A' }],
    });
    onTestFinished(() => project.cleanup());
    records.length = 0;

    const { directory } = await localFolder(project.path, {
      autocommit: true,
    });
    const opening = records.splice(0);
    const ws = await directory.open('tagged', ann.actor, PERMIT_ALL);
    await ws.cards.remove(project.keys[0]);
    const operating = records.splice(0);

    // Module-level loggers, made at import, among them.
    expect(opening.map((r) => r.module)).toContain('resourceCache');
    for (const record of opening) {
      expect(record).toMatchObject({ project: 'tagged' });
    }
    // The host sets the context of its own work.
    expect(operating.map((r) => r.module)).toContain('GitManager');
    for (const record of operating) {
      expect(record).not.toHaveProperty('project');
    }
  });
});

describe('directory.open', () => {
  it("gives the actor's handle: its writes commit as the actor", async () => {
    const { root, keys } = await folder({
      prefix: 'one',
      git: true,
      cards: [{ title: 'Alpha' }],
    });
    const { directory } = await localFolder(root, { autocommit: true });

    const ws = await directory.open('one', ann.actor, PERMIT_ALL, ann.identity);
    await ws.cards.addLabel(keys.one[0], 'first');

    expect([ws.actor, ws.identity]).toEqual([ann.actor, ann.identity]);
    expect(
      await git(join(root, 'one'), 'log', '-1', '--format=%an <%ae>'),
    ).toBe('Ann <ann@example.com>');
  });

  it("gives the system's handle over the same checkout", async () => {
    const { root } = await folder({ prefix: 'one' });
    const { directory } = await localFolder(root);

    const system = await directory.openAsSystem('one');

    expect(system.actor).toEqual(SYSTEM_ACTOR);
    expect(checkoutOf(system)).toBe(
      checkoutOf(await directory.open('one', ann.actor, PERMIT_ALL)),
    );
    await expect(directory.openAsSystem('nope')).rejects.toThrow(
      ProjectNotFoundError,
    );
  });

  it('gives handles over one checkout per project', async () => {
    const { root } = await folder({ prefix: 'one' }, { prefix: 'two' });
    const { directory } = await localFolder(root);

    const [a, b, other] = await Promise.all([
      directory.open('one', SYSTEM_ACTOR, PERMIT_ALL),
      directory.open('one', ann.actor, PERMIT_ALL),
      directory.open('two', SYSTEM_ACTOR, PERMIT_ALL),
    ]);
    expect(checkoutOf(a)).toBe(checkoutOf(b));
    expect(checkoutOf(other)).not.toBe(checkoutOf(a));
  });

  it('refuses a prefix the directory does not have', async () => {
    const { root } = await folder({ prefix: 'one' });
    const { directory } = await localFolder(root);

    await expect(
      directory.open('nope', SYSTEM_ACTOR, PERMIT_ALL),
    ).rejects.toThrow(new ProjectNotFoundError('nope'));
  });
});

describe('directory.replace', () => {
  it('reopens the project from its files and refuses the old handle', async () => {
    const { root } = await folder({ prefix: 'one', name: 'Before' });
    const { directory } = await localFolder(root);
    const before = await directory.open('one', SYSTEM_ACTOR, PERMIT_ALL);
    const config = join(root, 'one', '.cards', 'local', 'cardsConfig.json');
    await writeFile(
      config,
      (await readFile(config, 'utf-8')).replace('"Before"', '"After"'),
    );

    await directory.replace('one');

    const after = await directory.open('one', SYSTEM_ACTOR, PERMIT_ALL);
    await expect(
      before.modules.install(`file:${join(root, 'one')}`),
    ).rejects.toMatchObject({ code: 'workspace-disposed' });
    expect(checkoutOf(after)).not.toBe(checkoutOf(before));
    expect(after.settings.name).toBe('After');
  });

  it('refuses a prefix the directory does not have', async () => {
    const { root } = await folder({ prefix: 'one' });
    const { directory } = await localFolder(root);

    await expect(directory.replace('nope')).rejects.toThrow(
      ProjectNotFoundError,
    );
  });
});

describe('directory.rename', () => {
  const prefixOf = (root: string, project: string) =>
    JSON.parse(
      readFileSync(
        join(root, project, '.cards', 'local', 'cardsConfig.json'),
        'utf-8',
      ),
    ).cardKeyPrefix;

  it('keeps the project under its new prefix', async () => {
    const { root } = await folder({ prefix: 'one' }, { prefix: 'two' });
    const { directory } = await localFolder(root);
    const before = await directory.open('one', SYSTEM_ACTOR, PERMIT_ALL);

    await directory.rename('one', 'uno', ann.actor, PERMIT_ALL);

    expect(
      checkoutOf(await directory.open('uno', SYSTEM_ACTOR, PERMIT_ALL)),
    ).toBe(checkoutOf(before));
    await expect(
      directory.open('one', SYSTEM_ACTOR, PERMIT_ALL),
    ).rejects.toThrow(ProjectNotFoundError);
    expect(
      (await directory.list(() => PERMIT_ALL)).map((p) => p.prefix).sort(),
    ).toEqual(['two', 'uno']);
    expect(prefixOf(root, 'one')).toBe('uno');
  });

  it('commits the rename as the caller', async () => {
    const { root } = await folder({ prefix: 'one', git: true });
    const { directory } = await localFolder(root, { autocommit: true });

    await directory.rename('one', 'uno', ann.actor, PERMIT_ALL, ann.identity);

    const repo = join(root, 'one');
    expect(await git(repo, 'log', '-1', '--format=%an <%ae>')).toBe(
      'Ann <ann@example.com>',
    );
  });

  it('refuses a prefix another project has, renaming nothing', async () => {
    const { root } = await folder({ prefix: 'one' }, { prefix: 'two' });
    const { directory } = await localFolder(root);

    await expect(
      directory.rename('one', 'two', ann.actor, PERMIT_ALL),
    ).rejects.toThrow(new ProjectExistsError('two'));
    expect(prefixOf(root, 'one')).toBe('one');
    expect(
      (await directory.list(() => PERMIT_ALL)).map((p) => p.prefix).sort(),
    ).toEqual(['one', 'two']);
  });

  it('refuses a reader before telling whether the prefix is taken', async () => {
    const { root } = await folder({ prefix: 'one' }, { prefix: 'two' });
    const { directory } = await localFolder(root);

    await expect(
      directory.rename('one', 'two', ann.actor, PERMIT_READ),
    ).rejects.toBeInstanceOf(ActionDeniedError);
    expect(prefixOf(root, 'one')).toBe('one');
  });

  it("refuses the project's own prefix as the rename does, not as taken", async () => {
    const { root } = await folder({ prefix: 'one' });
    const { directory } = await localFolder(root);

    await expect(
      directory.rename('one', 'one', ann.actor, PERMIT_ALL),
    ).rejects.toThrow("Project prefix is already 'one'");
  });

  it('refuses a prefix an earlier rename is taking', async () => {
    const { root } = await folder({ prefix: 'one' }, { prefix: 'two' });
    const { directory } = await localFolder(root);
    const rename = hold(Workspace.prototype, 'atomic');
    try {
      const first = directory.rename('one', 'uno', ann.actor, PERMIT_ALL);
      await rename.reached;
      const second = directory.rename('two', 'uno', ann.actor, PERMIT_ALL);
      rename.release();

      await first;
      await expect(second).rejects.toThrow(new ProjectExistsError('uno'));
      expect(prefixOf(root, 'two')).toBe('two');
    } finally {
      rename.restore();
    }
  });

  it('refuses a prefix a rename inside a write still open has taken', async () => {
    const { root } = await folder({ prefix: 'one' }, { prefix: 'two' });
    const { directory } = await localFolder(root);
    const ws = await directory.open('one', ann.actor, PERMIT_ALL);

    await ws.atomic(async () => {
      await directory.rename('one', 'uno', ann.actor, PERMIT_ALL);
      await expect(
        directory.rename('two', 'uno', ann.actor, PERMIT_ALL),
      ).rejects.toThrow(new ProjectExistsError('uno'));
    }, 'Update project settings');

    expect(prefixOf(root, 'two')).toBe('two');
    expect(
      (await directory.list(() => PERMIT_ALL)).map((p) => p.prefix).sort(),
    ).toEqual(['two', 'uno']);
  });

  it('follows a rename of a reopened project', async () => {
    const { root } = await folder({ prefix: 'one' });
    const { directory } = await localFolder(root);
    await directory.replace('one');
    const reopened = await directory.open('one', SYSTEM_ACTOR, PERMIT_ALL);

    await directory.rename('one', 'uno', ann.actor, PERMIT_ALL);

    expect(
      checkoutOf(await directory.open('uno', SYSTEM_ACTOR, PERMIT_ALL)),
    ).toBe(checkoutOf(reopened));
    expect(
      (await directory.list(() => PERMIT_ALL)).map((p) => p.prefix),
    ).toEqual(['uno']);
  });

  it('refuses a published project unless forced', async () => {
    const { root } = await folder({ prefix: 'one', version: '1.0.0' });
    const { directory } = await localFolder(root);

    await expect(
      directory.rename('one', 'uno', ann.actor, PERMIT_ALL),
    ).rejects.toThrow('is this module');
    await directory.rename('one', 'uno', ann.actor, PERMIT_ALL, undefined, {
      force: true,
    });

    expect(
      (await directory.list(() => PERMIT_ALL)).map((p) => p.prefix),
    ).toEqual(['uno']);
  });

  it('keeps the old prefix when the write the rename is part of fails', async () => {
    const { root } = await folder({ prefix: 'one', git: true });
    const { directory } = await localFolder(root, { autocommit: true });
    const ws = await directory.open('one', ann.actor, PERMIT_ALL, ann.identity);

    await expect(
      ws.atomic(async () => {
        await directory.rename(
          'one',
          'uno',
          ann.actor,
          PERMIT_ALL,
          ann.identity,
        );
        throw new Error('a later step fails');
      }, 'Update project settings'),
    ).rejects.toThrow('a later step fails');

    expect(prefixOf(root, 'one')).toBe('one');
    expect(
      (await directory.list(() => PERMIT_ALL)).map((p) => p.prefix),
    ).toEqual(['one']);
  });
});

describe('directory.create', () => {
  beforeEach(async () => {
    vi.stubEnv('CYBERISMO_EGRESS_PROXY', OFFLINE_EGRESS_PROXY);
    await resetEgressDispatcherForTest();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await resetEgressDispatcherForTest();
  });

  it('creates the project under its prefix, with the default hub, and lists it', async () => {
    const { root } = await folder();
    const { directory } = await localFolder(root);

    const created = await directory.create(
      { name: 'New', prefix: 'newp', category: 'Test', description: 'A test' },
      ann.actor,
      PERMIT_ALL,
    );

    const ws = await directory.open('newp', SYSTEM_ACTOR, PERMIT_ALL);
    expect(ws.path).toBe(join(root, 'newp'));
    expect(
      checkoutOf(ws).configuration.hubs.map((hub) => hub.location),
    ).toEqual([DEFAULT_HUB]);
    expect(await directory.list(() => PERMIT_ALL)).toEqual([
      { prefix: 'newp', name: 'New', category: 'Test', description: 'A test' },
    ]);
    expect(created).toEqual({
      path: join(root, 'newp'),
      prefix: 'newp',
      failures: [],
      warnings: [
        {
          code: 'hub-not-fetched',
          message: `Could not fetch hub data - ${DEFAULT_HUB}: fetch failed`,
          details: { location: DEFAULT_HUB },
        },
      ],
    });
  });

  it.each([
    ['without autocommit', false],
    ['with autocommit', true],
  ])('makes the initial commit as the actor %s', async (_, autocommit) => {
    const { root } = await folder();
    for (const [name, value] of Object.entries(await isolatedGitEnv(root))) {
      vi.stubEnv(name, value);
    }
    const { directory } = await localFolder(root, { autocommit });

    await directory.create(
      { name: 'New', prefix: 'newp' },
      ann.actor,
      PERMIT_ALL,
      {
        name: 'Bea',
        email: 'bea@example.com',
      },
    );

    expect(
      await git(
        join(root, 'newp'),
        'log',
        '--reverse',
        '--format=%an <%ae> %s',
      ),
    ).toMatch(/^Bea <bea@example.com> Initial commit/);
  });

  it('refuses a prefix an earlier rename is taking, writing nothing', async () => {
    const { root } = await folder({ prefix: 'one' });
    const { directory } = await localFolder(root);
    const rename = hold(Workspace.prototype, 'atomic');
    try {
      const first = directory.rename('one', 'uno', ann.actor, PERMIT_ALL);
      await rename.reached;
      const second = directory.create(
        { name: 'New', prefix: 'uno' },
        ann.actor,
        PERMIT_ALL,
      );
      rename.release();

      await first;
      await expect(second).rejects.toThrow(new ProjectExistsError('uno'));
      expect(await readdir(root)).toEqual(['one']);
    } finally {
      rename.restore();
    }
  });

  it("refuses the prefix a renamed project's folder still has", async () => {
    const { root } = await folder({ prefix: 'one' });
    const { directory } = await localFolder(root);
    await directory.rename('one', 'uno', ann.actor, PERMIT_ALL);

    await expect(
      directory.create({ name: 'New', prefix: 'one' }, ann.actor, PERMIT_ALL),
    ).rejects.toThrow(new ProjectExistsError('one'));
  });

  it('makes a clone started meanwhile skip its prefix', async () => {
    const { root } = await folder();
    const source = await repoOf({ prefix: 'newp' });
    const { directory } = await localFolder(root);
    const init = hold(GitManager.prototype, 'initialize');
    try {
      const first = directory.create(
        { name: 'New', prefix: 'newp' },
        ann.actor,
        PERMIT_ALL,
      );
      await init.reached;
      const second = directory.clone(source.root, PERMIT_ALL);
      init.release();

      await first;
      expect(await second).toEqual({
        projects: [],
        skippedDuplicates: ['newp'],
        warnings: [],
      });
      expect(
        (await directory.open('newp', SYSTEM_ACTOR, PERMIT_ALL)).path,
      ).toBe(join(root, 'newp'));
    } finally {
      init.restore();
    }
  });
});

describe('directory.clone', () => {
  it('adds the projects of a cloned repository, skipping a prefix it has', async () => {
    const { root } = await folder({ prefix: 'one' });
    const source = await repoOf({ prefix: 'one' }, { prefix: 'two' });
    const { directory } = await localFolder(root);

    const result = await directory.clone(source.root, PERMIT_ALL);

    expect(result).toEqual({
      projects: [{ prefix: 'two', name: expect.any(String) }],
      skippedDuplicates: ['one'],
      warnings: [],
    });
    expect(
      (await directory.list(() => PERMIT_ALL)).map((p) => p.prefix).sort(),
    ).toEqual(['one', 'two']);
    // Cloned under the repository's name; the temporary clone is gone.
    expect((await readdir(root)).sort()).toEqual(
      ['one', basename(source.root)].sort(),
    );
  });

  it('skips a prefix a rename inside a write still open has taken', async () => {
    const { root } = await folder({ prefix: 'one' });
    const source = await repoOf({ prefix: 'uno' });
    const { directory } = await localFolder(root);
    const ws = await directory.open('one', ann.actor, PERMIT_ALL);

    await ws.atomic(async () => {
      await directory.rename('one', 'uno', ann.actor, PERMIT_ALL);
      expect(await directory.clone(source.root, PERMIT_ALL)).toEqual({
        projects: [],
        skippedDuplicates: ['uno'],
        warnings: [],
      });
    }, 'Update project settings');

    expect(
      (await directory.list(() => PERMIT_ALL)).map((p) => p.prefix),
    ).toEqual(['uno']);
    expect((await directory.open('uno', SYSTEM_ACTOR, PERMIT_ALL)).path).toBe(
      join(root, 'one'),
    );
  });

  it('returns a warning for a cloned folder whose configuration names no prefix', async () => {
    const { root } = await folder();
    const source = await folder({ prefix: 'bad' }, { prefix: 'good' });
    await writeFile(
      join(source.root, 'bad', '.cards', 'local', 'cardsConfig.json'),
      JSON.stringify({ invalid: true }),
    );
    await commitAll(source.root);
    const { directory } = await localFolder(root);

    const result = await directory.clone(source.root, PERMIT_ALL);

    expect(result.projects).toEqual([
      { prefix: 'good', name: expect.any(String) },
    ]);
    // Relative to the projects directory: neither it nor the temporary
    // clone reaches the client.
    const bad = join(basename(source.root), 'bad');
    expect(result.warnings).toEqual([
      {
        code: 'invalid-project-folder',
        message: expect.stringContaining(`Skipped the folder '${bad}'`),
        details: { path: bad },
      },
    ]);
    const sent = JSON.stringify(result);
    expect(sent).not.toContain(root);
    expect(sent).not.toContain('.cyberismo-clone-');
  });

  it('returns a warning, without server paths, for a cloned folder with a prefix another has', async () => {
    const { root } = await folder();
    const source = await folder({ prefix: 'dup' });
    await cp(join(source.root, 'dup'), join(source.root, 'copy'), {
      recursive: true,
    });
    await commitAll(source.root);
    const { directory } = await localFolder(root);

    const result = await directory.clone(source.root, PERMIT_ALL);

    expect(result.projects).toEqual([
      { prefix: 'dup', name: expect.any(String) },
    ]);
    // Folders are named with the platform's separator.
    const named = `${basename(source.root)}[\\\\/](copy|dup)`;
    expect(result.warnings).toEqual([
      {
        code: 'duplicate-project-prefix',
        message: expect.stringMatching(
          new RegExp(
            `^Skipped the folder '${named}': prefix 'dup' is already used by '${named}'$`,
          ),
        ),
        details: expect.objectContaining({ prefix: 'dup' }),
      },
    ]);
    expect(JSON.stringify(result)).not.toContain(root);
  });

  it('refuses a repository whose projects all lack a prefix, keeping none of it', async () => {
    const { root } = await folder({ prefix: 'one' });
    const source = await folder({ prefix: 'bad' });
    await writeFile(
      join(source.root, 'bad', '.cards', 'local', 'cardsConfig.json'),
      JSON.stringify({ invalid: true }),
    );
    await commitAll(source.root);
    const { directory } = await localFolder(root);

    const error = await directory
      .clone(source.root, PERMIT_ALL)
      .catch((error: Error) => error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(
      `Failed to clone repository '${source.root}': Cloned repository does not contain any Cyberismo projects; ` +
        `Skipped the folder '${join(basename(source.root), 'bad')}': Invalid project configuration`,
    );
    expect((error as Error).message).not.toContain('.cyberismo-clone-');
    expect(await readdir(root)).toEqual(['one']);
  });

  it('refuses a repository that is a project with a broken configuration, keeping none of it', async () => {
    const { root } = await folder({ prefix: 'one' });
    const source = await folder({ prefix: 'solo' });
    const repo = join(source.root, 'solo');
    await writeFile(join(repo, '.cards', 'local', 'cardsConfig.json'), '{');
    await commitAll(repo);
    const { directory } = await localFolder(root);

    const error = await directory
      .clone(repo, PERMIT_ALL)
      .catch((error: Error) => error);
    expect((error as Error).message).toContain(
      `Failed to clone repository '${repo}': Invalid JSON`,
    );
    expect((error as Error).message).not.toContain('.cyberismo-clone-');
    expect(await readdir(root)).toEqual(['one']);
  });
});
