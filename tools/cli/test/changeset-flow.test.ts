// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The 'changeset' commands of the built binary on a project in git: a
// changeset is started, changed with '-p' in its folder, updated past a
// question, reviewed, reverted in part and merged.

import { execFile } from 'node:child_process';
import { appendFile, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MOCK_USER_ID } from '@cyberismo/backend';
import { localFolder } from '@cyberismo/data-handler';

import {
  buildProject,
  type BuiltProject,
} from '../../data-handler/test/helpers/project-builder.js';

const bin = join(import.meta.dirname, '..', 'bin', 'run');
type Transcript = { code: number; stdout: string; stderr: string };

let project: BuiltProject;
let home: string;
let env: NodeJS.ProcessEnv;

function spawn(
  cwd: string,
  args: string[],
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<Transcript> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [bin, ...args],
      { cwd, env: { ...env, ...extraEnv } },
      (error, stdout, stderr) => {
        const code = error ? (error.signal ? -1 : Number(error.code)) : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

// Runs the CLI in the project, and expects it to succeed.
async function cli(...args: string[]): Promise<string> {
  const run = await spawn(project.path, args);
  expect(run, args.join(' ')).toMatchObject({ code: 0, stderr: '' });
  return run.stdout;
}

const git = async (cwd: string, ...args: string[]) =>
  new Promise<string>((resolve, reject) =>
    execFile('git', args, { cwd, env }, (error, stdout) =>
      error ? reject(error) : resolve(stdout.trim()),
    ),
  );

// Whether the app's user works in the changeset, as the app opens it.
async function activeForApp(id: string): Promise<boolean | undefined> {
  const { directory } = await localFolder(project.path, {
    changeSets: { dir: join(home, 'state', 'cyberismo', 'changesets') },
  });
  try {
    const [{ prefix }] = await directory.list();
    const app = { kind: 'user', id: MOCK_USER_ID, name: 'App' } as const;
    const changeSets = await directory.changeSets!(prefix, app);
    return (await changeSets!.list()).find((info) => info.id === id)?.active;
  } finally {
    await directory.dispose?.();
  }
}

// Starts a changeset; its id and the folder to change it in.
async function start(...args: string[]) {
  const out = await cli('changeset', 'start', ...args);
  const id = out.match(/^Started changeset ([a-z0-9]{8}): /)![1];
  const path = out.match(/give its folder: -p (.*)$/m)![1];
  return { id, path };
}

describe('changeset', { timeout: 180_000 }, () => {
  beforeEach(async () => {
    project = await buildProject({
      git: true,
      cards: [{ title: 'Alpha' }, { title: 'Beta' }],
    });
    // The local user comes from git, and changeset worktrees go under the
    // state folder; pin both to a home folder of the test's own.
    home = await realpath(await mkdtemp(join(tmpdir(), 'cyberismo-cs-home-')));
    await writeFile(
      join(home, '.gitconfig'),
      '[user]\n\tname = Cli Tester\n\temail = cli-tester@example.com\n' +
        '[commit]\n\tgpgsign = false\n',
    );
    env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !/^(GIT_(AUTHOR|COMMITTER|CONFIG)_|CYBERISMO_)/.test(key),
      ),
    );
    Object.assign(env, {
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: home,
      XDG_STATE_HOME: join(home, 'state'),
      LOCALAPPDATA: join(home, 'state'),
      GIT_CONFIG_NOSYSTEM: '1',
      NO_COLOR: '1',
    });
  }, 60_000);

  afterEach(async () => {
    await project.cleanup();
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  });

  it('fails with a changeset folder set that cannot be used', async () => {
    const dir = join(project.path, 'changesets');

    const run = await spawn(project.path, ['changeset', 'list'], {
      CYBERISMO_CHANGESETS_DIR: dir,
    });

    expect(run.code).not.toBe(0);
    expect(run.stderr).toContain(
      `The changeset folder must not be inside the folder of the projects: '${dir}'`,
    );
  });

  it('updates past a question, reviews, reverts a card and merges', async () => {
    const [alpha, beta] = project.keys;
    const { id, path } = await start('Labels');
    expect(
      path.startsWith(join(home, 'state', 'cyberismo', 'changesets')),
    ).toBe(true);
    expect(await cli('changeset', 'list')).toBe(
      `* ${id}  Labels  (0 of 0 reviewed)\n`,
    );

    // Changes in the changeset's folder are recorded in it, as their author
    const editor = {
      GIT_AUTHOR_NAME: 'Editor',
      GIT_AUTHOR_EMAIL: 'editor@example.com',
    };
    for (const [key, label] of [
      [alpha, 'urgent'],
      [beta, 'later'],
    ]) {
      expect(
        await spawn(
          project.path,
          ['create', 'label', key, label, '-p', path],
          editor,
        ),
      ).toMatchObject({ code: 0, stderr: '' });
    }
    // The project transitions the card meanwhile
    await cli('--autocommit', 'transition', alpha, 'To In Progress');

    // The update stops with a question, and leaves the changeset as it was
    const head = await git(path, 'rev-parse', 'HEAD');
    const stopped = await cli('changeset', 'update', id);
    const question = `transitioned:card:${alpha}`;
    expect(stopped).toMatch(
      new RegExp(
        `^Changeset ${id} is as it was: 1 question\\(s\\) to answer, in the order of its changes\\.\\n\\n` +
          `Change 1 of 2: .*\\n` +
          `  Question: ${question}\\n` +
          `  The changes it covers:\\n` +
          `    \\S+ Editor: Add label urgent \\[${alpha} Alpha\\]\\n` +
          `  State: Open at the base, Open in the changeset, In Progress in the project\\n`,
      ),
    );
    expect(stopped).toContain('  Choices: apply, skip\n');
    expect(stopped).toContain(
      `  cyberismo changeset update ${id} --apply ${question}\n`,
    );
    expect(await git(path, 'rev-parse', 'HEAD')).toBe(head);

    // Answered, it updates
    expect(await cli('changeset', 'update', id, '--apply', question)).toBe(
      `Updated changeset ${id} with the project\n` +
        'Changes made again: 2 (1 as recorded, 1 applied); 0 already in the project; 0 skipped\n',
    );
    expect(await cli('changeset', 'diff', id)).toBe(
      `Changeset ${id}: 2 changed card(s) (2 modified), 0 configuration change(s); 0 of 2 reviewed\n` +
        'Cards:\n' +
        // By path, which their keys order
        [
          `    modified  ${alpha}  Alpha  (labels)\n`,
          `    modified  ${beta}  Beta  (labels)\n`,
        ]
          .sort()
          .join('') +
        '(✓ reviewed, ! changed after review)\n',
    );

    // A card is reviewed as diff shows it
    const fingerprint = JSON.parse(
      await cli('changeset', 'diff', id, alpha, '--json'),
    ).change.fingerprint;
    expect(await cli('changeset', 'diff', id, alpha)).toContain(
      `Fingerprint: ${fingerprint}\n`,
    );
    expect(await cli('changeset', 'review', id, alpha, fingerprint)).toBe(
      `Marked ${alpha} reviewed\n`,
    );

    // A card is reverted by its plan
    const plan = await cli('changeset', 'revert', id, beta);
    expect(plan).toMatch(
      new RegExp(
        `^Reverting ${beta} drops these changes:\\n` +
          `  \\S+ Editor: Add label later \\[${beta} Beta\\]\\n` +
          'To revert it as planned:\\n' +
          `  cyberismo changeset revert ${id} ${beta} --plan (\\w+)\\n$`,
      ),
    );
    const planId = plan.trim().split(' ').pop()!;
    expect(
      await cli('changeset', 'revert', id, beta, '--plan', planId),
    ).toMatch(new RegExp(`^Reverted ${beta} in changeset ${id}\\n`));

    // Merged by another user, the project has the changes with their author
    expect(await cli('changeset', 'merge', id)).toMatch(
      new RegExp(
        `^Merged changeset ${id} into the project at \\w+: 1 card\\(s\\) updated, 0 removed\\n$`,
      ),
    );
    expect(await git(project.path, 'log', '-1', '--format=%an: %s')).toBe(
      `Editor: Add label urgent to ${alpha}`,
    );
    const card = JSON.parse(await cli('show', 'card', alpha));
    expect(card.metadata).toMatchObject({
      labels: ['urgent'],
      workflowState: 'In Progress',
    });
    expect(JSON.parse(await cli('show', 'card', beta)).metadata.labels).toEqual(
      [],
    );
    expect(await cli('changeset', 'list', '--all')).toBe(
      `  ${id}  Labels  (merged, 1 of 1 reviewed)\n`,
    );
  });

  it('drops the changes not made through Cyberismo, and discards', async () => {
    const [alpha] = project.keys;
    const { id, path } = await start('Hand edits', '--no-activate');
    expect(await cli('changeset', 'list')).toBe(
      `  ${id}  Hand edits  (0 of 0 reviewed)\n`,
    );
    expect(await cli('changeset', 'use', id)).toBe(
      `The app and its agents work in changeset ${id} now\n` +
        `To change it with the CLI, give its folder: -p ${path}\n`,
    );
    expect(await cli('changeset', 'list')).toMatch(new RegExp(`^\\* ${id} `));
    // The CLI acts as the app's user: the app works in it too
    expect(await activeForApp(id)).toBe(true);

    // An edit by hand blocks the merge, which names it
    const edited = join('cardRoot', alpha, 'index.adoc');
    await appendFile(join(path, edited), 'By hand\n');
    expect(await spawn(project.path, ['changeset', 'merge', id])).toEqual({
      code: 1,
      stdout: '',
      stderr:
        `Changeset '${id}' has changes not made through Cyberismo; drop them first\n` +
        `  ${edited.replaceAll('\\', '/')}\n`,
    });
    // Changesets are managed from the project, not from a changeset's folder
    expect(await spawn(path, ['changeset', 'list'])).toEqual({
      code: 1,
      stdout: '',
      stderr: `This is the folder of changeset ${id}; manage changesets from the project's folder\n`,
    });

    expect(await cli('changeset', 'drop-unrecorded', id)).toBe(
      `Dropped any changes of changeset ${id} not made through Cyberismo\n`,
    );
    expect(await git(path, 'status', '--porcelain')).toBe('');

    expect(await cli('changeset', 'use', 'main')).toBe(
      'The app and its agents work in the project now\n',
    );
    expect(await activeForApp(id)).toBe(false);
    expect(await cli('changeset', 'discard', id)).toBe(
      `Discarded changeset ${id}. Its work stays under refs/cyberismo/changesets/discarded/${id}\n`,
    );
    expect(await spawn(project.path, ['changeset', 'discard', id])).toEqual({
      code: 1,
      stdout: '',
      stderr: `Changeset '${id}' was discarded\n`,
    });
    expect(await cli('changeset', 'list')).toBe('No changesets\n');
  });
});
