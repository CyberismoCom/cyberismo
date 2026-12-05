// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The 'changeset' commands' mapping: arguments to a ChangeSets call, its
// result to stdout, its error to stderr and an exit code. What the output
// says is tested in changeset-lines.test.ts, and the commands on a real
// project in changeset-flow.test.ts.

import { CommanderError } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ChangeSetBusyError,
  ChangeSetUnrecordedError,
} from '@cyberismo/data-handler';
import type { ChangeSetInfo } from '@cyberismo/model';

import program from '../src/index.js';
import { exitCodeFor } from '../src/lib/errors.js';

type Mock = ReturnType<typeof vi.fn>;
const opened = vi.hoisted(() => ({
  changeSets: {} as Record<string, Mock>,
  pathOf: vi.fn(async (id: string) => `/worktrees/${id}`),
  dispose: vi.fn(async () => {}),
}));
const openChangeSets = vi.hoisted(() => vi.fn(async () => opened));
vi.mock('../src/lib/open.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openChangeSets,
}));

const ann = { kind: 'user', id: 'ann', name: 'Ann' } as const;
const ID = 'abcd1234';
const info = (over: Partial<ChangeSetInfo> = {}): ChangeSetInfo => ({
  id: ID,
  title: 'Work',
  owner: ann,
  created: '2026-01-01T00:00:00.000Z',
  branch: `cyberismo/changesets/${ID}`,
  base: 'b',
  status: 'active',
  active: true,
  behind: false,
  updating: false,
  reviewProgress: { reviewed: 0, cards: 0 },
  ...over,
});
const EMPTY_LIST = {
  base: 'b',
  head: 'h',
  behind: false,
  updating: false,
  resources: [],
  settingsChanged: false,
  cards: [],
  steps: 0,
  reviewed: 0,
  counts: {
    cards: 0,
    created: 0,
    modified: 0,
    moved: 0,
    deleted: 0,
    reviewed: 0,
    changedAfterReview: 0,
    notReviewed: 0,
    stateChangedInProject: 0,
    configuration: 0,
  },
};
const PLAN = { planId: 'p1', drop: [], dependents: [], collateral: [] };
const MERGED = {
  commit: 'h',
  cards: { updated: [], removed: [] },
  warnings: [],
};

// argv, ChangeSets method, its arguments, its result, stdout
const TABLE: [string, string, unknown[], unknown, string][] = [
  [
    'start Work',
    'start',
    ['Work', { activate: true }],
    info(),
    `Started changeset ${ID}: Work\nThe app and its agents work in it now\n` +
      `To change it with the CLI, give its folder: -p /worktrees/${ID}`,
  ],
  [
    'start Work --no-activate',
    'start',
    ['Work', { activate: false }],
    info({ active: false }),
    `Started changeset ${ID}: Work\n` +
      `To change it with the CLI, give its folder: -p /worktrees/${ID}`,
  ],
  [
    'list',
    'list',
    [{ includeClosed: false }],
    [info()],
    `* ${ID}  Work  (0 of 0 reviewed)`,
  ],
  ['list -a', 'list', [{ includeClosed: true }], [], 'No changesets'],
  [
    `use ${ID}`,
    'activate',
    [ID],
    undefined,
    `The app and its agents work in changeset ${ID} now\n` +
      `To change it with the CLI, give its folder: -p /worktrees/${ID}`,
  ],
  [
    'use main',
    'deactivate',
    [],
    undefined,
    'The app and its agents work in the project now',
  ],
  [
    `diff ${ID}`,
    'changes',
    [ID],
    EMPTY_LIST,
    `Changeset ${ID}: 0 changed card(s), 0 configuration change(s); 0 of 0 reviewed`,
  ],
  [
    `diff ${ID} --json`,
    'changes',
    [ID],
    EMPTY_LIST,
    JSON.stringify(EMPTY_LIST, null, 2),
  ],
  [
    `diff ${ID} t_a --json`,
    'cardDiff',
    [ID, 't_a'],
    { change: {} },
    JSON.stringify({ change: {} }, null, 2),
  ],
  [
    `review ${ID} t_a f1`,
    'markReviewed',
    [ID, 't_a', true, { fingerprint: 'f1' }],
    undefined,
    'Marked t_a reviewed',
  ],
  [
    `review ${ID} t_a --clear`,
    'markReviewed',
    [ID, 't_a', false, {}],
    undefined,
    'Took the review mark of t_a back',
  ],
  [
    `revert ${ID} t_a`,
    'revertPlan',
    [ID, 't_a'],
    PLAN,
    'Reverting t_a drops these changes:\nTo revert it as planned:\n' +
      `  cyberismo changeset revert ${ID} t_a --plan p1`,
  ],
  [
    `revert ${ID} t_a --plan p1 --skip q1 --skip q2`,
    'revert',
    [ID, 't_a', { planId: 'p1', decisions: { q1: 'skip', q2: 'skip' } }],
    { status: 'up-to-date' },
    `Changeset ${ID} is up to date with the project`,
  ],
  [
    `update ${ID}`,
    'update',
    [ID, { decisions: {} }],
    { status: 'up-to-date' },
    `Changeset ${ID} is up to date with the project`,
  ],
  [
    `update ${ID} --apply q1 --skip q2 --apply q3`,
    'update',
    [ID, { decisions: { q1: 'apply', q2: 'skip', q3: 'apply' } }],
    { status: 'up-to-date' },
    `Changeset ${ID} is up to date with the project`,
  ],
  [
    `update ${ID} --cancel`,
    'cancelUpdate',
    [ID],
    undefined,
    `Forgot the answers given to update changeset ${ID}`,
  ],
  [
    `merge ${ID}`,
    'merge',
    [ID],
    MERGED,
    `Merged changeset ${ID} into the project at h: 0 card(s) updated, 0 removed`,
  ],
  [
    `discard ${ID}`,
    'discard',
    [ID],
    undefined,
    `Discarded changeset ${ID}. Its work stays under refs/cyberismo/changesets/discarded/${ID}`,
  ],
  [
    `drop-unrecorded ${ID}`,
    'dropUnrecorded',
    [ID],
    undefined,
    `Dropped any changes of changeset ${ID} not made through Cyberismo`,
  ],
  [
    `drop-recovered ${ID}`,
    'dropRecoveredEdits',
    [ID],
    undefined,
    `Dropped the edits saved after a crash of changeset ${ID}`,
  ],
];

let stdout: string;
let stderr: string;

async function cli(argv: string) {
  stdout = stderr = '';
  try {
    await program.parseAsync(['changeset', ...argv.split(' ')], {
      from: 'user',
    });
    return 0;
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode;
    throw error;
  }
}

beforeEach(() => {
  opened.changeSets = { get: vi.fn(async () => info()) };
  opened.dispose.mockClear();
  openChangeSets.mockClear();
  program
    .exitOverride()
    .configureOutput({ writeErr: (text) => (stderr += text) });
  vi.spyOn(console, 'log').mockImplementation(
    (text) => (stdout += `${text}\n`),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('changeset commands', () => {
  it.each(TABLE)('%s calls %s', async (argv, method, args, result, out) => {
    const call = vi.fn(async () => structuredClone(result));
    opened.changeSets[method] = call;

    expect(await cli(argv)).toBe(0);
    expect(call).toHaveBeenCalledExactlyOnceWith(...args);
    expect({ stdout, stderr }).toEqual({ stdout: `${out}\n`, stderr: '' });
    expect(opened.dispose).toHaveBeenCalledOnce();
  });

  it('opens the project of -p with the CLI options', async () => {
    opened.changeSets.list = vi.fn(async () => []);

    expect(await cli('list -p /some/project')).toBe(0);
    expect(openChangeSets).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ projectPath: '/some/project' }),
    );
  });

  it.each(TABLE.map(([argv, method]) => [argv, method]))(
    '%s fails with the error of %s, and closes the project',
    async (argv, method) => {
      const error = new ChangeSetBusyError(ID, 'update');
      opened.changeSets[method] = vi.fn(async () => {
        throw error;
      });

      expect(await cli(argv)).toBe(exitCodeFor(error.code));
      expect({ stdout, stderr }).toEqual({
        stdout: '',
        stderr: `${error.message}\n`,
      });
      expect(opened.dispose).toHaveBeenCalledOnce();
    },
  );

  it('lists what a refusal says to fix', async () => {
    opened.changeSets.update = vi.fn(async () => {
      throw new ChangeSetUnrecordedError(ID, {
        dirty: true,
        files: ['cardRoot/t_a/index.adoc'],
        commits: ['c1'],
      });
    });

    expect(await cli(`update ${ID}`)).toBe(1);
    expect(stderr).toBe(
      `Changeset '${ID}' has changes not made through Cyberismo; drop them first\n` +
        '  cardRoot/t_a/index.adoc\n  commit c1\n',
    );
  });

  it('fails with the message of an update that failed', async () => {
    opened.changeSets.update = vi.fn(async () => ({
      status: 'failed',
      message: 'Something broke',
    }));

    expect(await cli(`update ${ID}`)).toBe(1);
    expect({ stdout, stderr }).toEqual({
      stdout: '',
      stderr: 'Something broke\n',
    });
  });

  it('refuses a question both applied and skipped', async () => {
    opened.changeSets.update = vi.fn();

    expect(await cli(`update ${ID} --apply q1 --skip q1`)).toBe(1);
    expect(stderr).toBe("Question 'q1' cannot be both applied and skipped\n");
    expect(opened.changeSets.update).not.toHaveBeenCalled();
  });

  it('marks a card reviewed only by the fingerprint shown', async () => {
    opened.changeSets.markReviewed = vi.fn();

    expect(await cli(`review ${ID} t_a`)).toBe(1);
    expect(stderr).toBe(
      `Give the fingerprint that 'cyberismo changeset diff ${ID} t_a' shows\n`,
    );
    expect(openChangeSets).not.toHaveBeenCalled();
  });

  it('notes the cards a merge brings in without a review', async () => {
    opened.changeSets.get = vi.fn(async () =>
      info({ reviewProgress: { reviewed: 1, cards: 3 } }),
    );
    opened.changeSets.merge = vi.fn(async () => MERGED);

    expect(await cli(`merge ${ID}`)).toBe(0);
    expect(stdout).toBe(
      `Merged changeset ${ID} into the project at h: 0 card(s) updated, 0 removed\n` +
        '2 of 3 changed card(s) were not reviewed\n',
    );
  });

  it.each([
    [`revert ${ID} t_a --skip q1`, 'Give --skip only together with --plan'],
    [
      `update ${ID} --cancel --apply q1`,
      'Give --cancel without --apply or --skip',
    ],
    [
      `update ${ID} --cancel --skip q1`,
      'Give --cancel without --apply or --skip',
    ],
  ])('refuses %s, which would ignore an answer', async (argv, message) => {
    expect(await cli(argv)).toBe(1);
    expect({ stdout, stderr }).toEqual({ stdout: '', stderr: `${message}\n` });
    expect(openChangeSets).not.toHaveBeenCalled();
  });
});
