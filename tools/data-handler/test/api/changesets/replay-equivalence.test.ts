// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { simpleGit } from 'simple-git';

import {
  OP_KINDS,
  type ActorRef,
  type ChangeOperation,
  type OpKind,
  type UpdateResult,
} from '@cyberismo/model';
import { rebuild } from '../../../src/api/changesets/rebuild.js';
import { Workspace } from '../../../src/api/workspace.js';
import { GitHistory } from '../../../src/infra/git/git-history.js';
import { GitRepository } from '../../../src/infra/git/git-repository.js';
import { resourceName } from '../../../src/shared/utils/resource-utils.js';
import { checkoutOf } from '../../../src/state/checkout/internal.js';
import { flow } from '../../domain/cards/fixture.js';
import {
  openChangeSetCheckout,
  type ChangeSetCheckout,
} from '../../helpers/change-set-checkout.js';
import { openTestWorkspace } from '../../helpers/open-test-workspace.js';
import {
  buildProject,
  type ProjectSpec,
} from '../../helpers/project-builder.js';

const run = promisify(execFile);
const packageDir = join(dirname(fileURLToPath(import.meta.url)), '../../..');

// The loader that runs the TypeScript sources in a child process, if this
// package can resolve it; tsx is a dependency of the workspace root.
const tsxLoader = (() => {
  try {
    const require = createRequire(join(packageDir, 'package.json'));
    return pathToFileURL(require.resolve('tsx')).href;
  } catch {
    return undefined;
  }
})();

// The original writes are made at UTC-12 and the replay runs at UTC+14, so
// their dates differ at any time of day; Danish orders 'aa' after 'z'.
const RECORD_TZ = 'Etc/GMT+12';
const REPLAY_ENV = {
  TZ: 'Pacific/Kiritimati',
  LANG: 'da_DK.UTF-8',
  LC_ALL: 'da_DK.UTF-8',
};

const LINK = 'test/linkTypes/relates';
const PAGE = 'test/cardTypes/page';
const TPL = 'test/templates/tpl';
const SINGLE = 'test/templates/single';
const NOTE = 'test/fieldTypes/note';
const OTHER = 'test/fieldTypes/other';

// A sets its note when started and closes C, whose note is then the date of
// the write; a card made from the template 'z' gets a note when created.
const hooks = [
  `onTransitionSetField(X, "Start", X, "${NOTE}", "started") :- field(X, "title", "A").`,
  `onTransitionExecuteTransition(X, "Start", Y, "Close") :- field(X, "title", "A"), field(Y, "title", "C").`,
  `onTransitionSetField(X, "Close", X, "${NOTE}", @today()) :- field(X, "title", "C").`,
  `onTransitionSetField(X, "Create", X, "${NOTE}", "made") :- field(X, "title", "z").`,
].join('\n');

// Cards A (one label, linked to B), B (two labels, a dormant field), C with
// a child D; a template of two cards, and templates of one card each. The
// templates 'aa' and 'z' are in the other order in a Danish collation.
const spec: ProjectSpec = {
  git: true,
  workflows: [flow],
  fieldTypes: [
    { name: 'note', dataType: 'shortText' },
    { name: 'other', dataType: 'shortText' },
  ],
  cardTypes: [{ name: 'page', customFields: [{ name: 'note' }] }],
  linkTypes: [{ name: 'relates', enableLinkDescription: true }],
  cards: [
    { title: 'A', labels: ['one'], links: [{ linkType: 'relates', to: 1 }] },
    { title: 'B', labels: ['x', 'y'], fields: { [OTHER]: 'dormant' } },
    { title: 'C', children: [{ title: 'D' }] },
  ],
  templates: [
    { name: 'tpl', cards: [{ title: 'new', children: [{ title: 'kid' }] }] },
    { name: 'single', cards: [{ title: 'one' }] },
    { name: 'aa', cards: [{ title: 'aa' }] },
    { name: 'z', cards: [{ title: 'z' }] },
  ],
  calculations: { hooks },
};

const writer: ActorRef = {
  kind: 'user',
  id: 'writer',
  name: 'Writer',
  agent: { name: 'Agent Smith' },
};
const writerIdentity = { name: 'Writer', email: 'writer@example.com' };
const editor: ActorRef = { kind: 'user', id: 'editor', name: 'Editor' };
const editorIdentity = { name: 'Editor', email: 'editor@example.com' };

interface Keys {
  A: string;
  B: string;
  C: string;
  D: string;
  /** The cards of the template 'tpl'. */
  tplNew: string;
  kid: string;
}

// Every byte value, and line ends that a text conversion would change.
const bytes = Buffer.concat([
  Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
  Buffer.from('\r\n\n\r'),
]);

interface Case {
  /** The op kinds the case records; checked against what it records. */
  kinds: Exclude<OpKind, 'system.migrate'>[];
  /** The writes, made through the API. */
  write: (ws: Workspace, k: Keys, other: Workspace) => Promise<unknown>;
}

const cases: Record<string, Case> = {
  'create from a nested template with attachments': {
    kinds: ['cards.addAttachment', 'cards.create'],
    write: async (ws, k) => {
      await ws.cards.addAttachment(k.tplNew, 'top.bin', bytes);
      await ws.cards.addAttachment(k.kid, 'kid.txt', Buffer.from('kid\n'));
      await ws.cards.create(TPL, k.A);
      await ws.cards.create(TPL);
    },
  },
  'importCsv with a skipped row and a failing label': {
    kinds: ['cards.importCsv'],
    write: (ws, k) =>
      ws.cards.importCsv(
        [
          `title,template,description,labels,${NOTE}`,
          `One,${SINGLE},Text of one,l1 bad!label,first`,
          `Skipped,${TPL},Two cards,,`,
          `Three,${SINGLE},,l1 l1,third`,
        ].join('\n') + '\n',
        k.A,
      ),
  },
  'runAction that creates two cards and triggers hooks': {
    kinds: ['cards.runAction'],
    write: (ws, k) =>
      ws.cards.runAction(k.B, [
        [
          'create(C, "test/templates/z") :- actionCard(C).',
          'create(C, "test/templates/aa") :- actionCard(C).',
          `setField(C, "${NOTE}", @today()) :- actionCard(C).`,
        ].join('\n'),
        `transition(${k.D}, "Start").`,
      ]),
  },
  'transition with setField and cascade hooks': {
    kinds: ['cards.transition'],
    write: (ws, k) => ws.cards.transition(k.A, 'Start'),
  },
  'remove of a subtree with inbound links': {
    kinds: ['cards.addLink', 'cards.remove'],
    write: async (ws, k) => {
      await ws.cards.addLink(k.A, k.D, LINK, 'why');
      await ws.cards.addLink('jira:X-1', k.D, LINK);
      await ws.cards.remove(k.C);
    },
  },
  'every MutationInput kind, including cascades': {
    kinds: ['changes.apply'],
    write: async (ws) => {
      await ws.changes.apply({
        kind: 'create',
        target: resourceName('test/fieldTypes/extra'),
        params: { dataType: 'shortText' },
      });
      await ws.changes.apply({
        kind: 'edit',
        target: resourceName(PAGE),
        updateKey: { key: 'customFields' },
        operation: { name: 'add', target: { name: 'test/fieldTypes/extra' } },
      });
      await ws.changes.apply({
        kind: 'edit',
        target: resourceName(NOTE),
        updateKey: { key: 'displayName' },
        operation: { name: 'change', target: 'note', to: 'Note' },
      });
      // A state renamed in the workflow is renamed in every card in it.
      await ws.changes.apply({
        kind: 'edit',
        target: resourceName('test/workflows/flow'),
        updateKey: { key: 'states' },
        operation: {
          name: 'change',
          target: { name: 'Open', category: 'initial' },
          to: { name: 'Opened', category: 'initial' },
        },
      });
      // An edit of the name is a rename, which renames the field in every
      // card that holds it; no card type has it, as no card type may.
      await ws.changes.apply({
        kind: 'edit',
        target: resourceName(OTHER),
        updateKey: { key: 'name' },
        operation: {
          name: 'change',
          target: OTHER,
          to: 'test/fieldTypes/memo',
        } as ChangeOperation<string>,
      });
      await ws.changes.apply({
        kind: 'rename',
        target: resourceName(LINK),
        newIdentifier: 'related',
      });
      // Deleting a field type takes it out of the card types that have it.
      await ws.changes.apply({
        kind: 'delete',
        target: resourceName(NOTE),
      });
      await ws.resources.remove('extra', 'fieldType');
    },
  },
  'binary attachments': {
    kinds: [
      'cards.addAttachment',
      'cards.renameAttachment',
      'cards.removeAttachment',
    ],
    write: async (ws, k) => {
      await ws.cards.addAttachment(k.A, 'dir/all.bin', bytes);
      await ws.cards.addAttachment(k.A, 'gone.bin', bytes.subarray(250));
      await ws.cards.renameAttachment(k.A, 'all.bin', 'renamed.bin');
      await ws.cards.removeAttachment(k.A, 'gone.bin');
    },
  },
  'editField unset': {
    kinds: ['cards.editField'],
    write: async (ws, k) => {
      await ws.cards.editField(k.A, NOTE, 'noted');
      await ws.cards.editField(k.B, NOTE, 'noted');
      await ws.cards.editField(k.A, NOTE, undefined);
      await ws.cards.editField(k.B, NOTE, null);
    },
  },
  rebalanceAll: {
    kinds: ['cards.create', 'cards.rankFirst', 'cards.rebalanceAll'],
    write: async (ws, k) => {
      const [card] = await ws.cards.create(SINGLE, k.C);
      await ws.cards.rankFirst(card.key);
      await ws.cards.rebalanceAll();
    },
  },
  'clean.run': {
    kinds: ['clean.run'],
    write: (ws) => ws.clean.run(false),
  },
  settings: {
    kinds: [
      'settings.setName',
      'settings.setDescription',
      'settings.setCategory',
    ],
    write: async (ws) => {
      await ws.settings.setName('Renamed');
      await ws.settings.setDescription('About the project');
      await ws.settings.setCategory('Kind');
    },
  },
  'cards, labels, links and ranks by two actors': {
    kinds: [
      'cards.addLink',
      'cards.move',
      'cards.rankAfter',
      'cards.rankFirst',
      'cards.rebalance',
      'cards.edit',
      'cards.addLabel',
      'cards.removeLabel',
      'cards.removeLink',
      'cards.addToTemplate',
    ],
    write: async (ws, k, other) => {
      await ws.cards.move(k.D, k.A);
      await other.cards.rank(k.A, k.C);
      await ws.cards.rankAt(k.C, 0);
      await other.cards.rebalance(k.A);
      await ws.cards.edit(k.D, 'Moved and edited\n');
      await other.cards.addLabel(k.D, 'moved');
      await ws.cards.removeLabel(k.A, '');
      await other.cards.removeLink(k.A, k.B, LINK);
      // Links kept on the card they point to, one of them removed again.
      await ws.cards.addLink(k.B, k.C, LINK, 'kept', 'inbound');
      await other.cards.addLink(k.B, k.D, LINK, 'gone', 'inbound');
      await ws.cards.removeLink(k.B, k.D, LINK, 'gone', 'inbound');
      await ws.cards.addToTemplate(PAGE, SINGLE, undefined, 2);
    },
  },
  'an atomic write of several ops': {
    kinds: ['cards.edit', 'cards.editField', 'cards.transition'],
    write: (ws, k) =>
      ws.atomic(async () => {
        await ws.cards.edit(k.C, 'Saved from the form\n');
        await ws.cards.editField(k.C, NOTE, 'from the form');
        await ws.cards.transition(k.C, 'Start');
      }, 'Save C'),
  },
};

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// What git keeps of a commit besides its tree: author, author date with its
// offset, and the whole message with its trailers.
async function commitsOf(path: string, base: string, head: string) {
  const output = await simpleGit(path).raw([
    'log',
    '--reverse',
    '--date=raw',
    '--format=%an%x1f%ae%x1f%ad%x1f%B%x1e',
    `${base}..${head}`,
  ]);
  return output
    .split('\x1e')
    .map((record) => record.trim())
    .filter((record) => record !== '')
    .map((record) => {
      const [name, email, date, message] = record.split('\x1f');
      return { name, email, date, message };
    });
}

async function treeOf(path: string, commit: string): Promise<string> {
  return (await simpleGit(path).revparse([`${commit}^{tree}`])).trim();
}

// The tree of every commit from base to head, oldest first, so that what a
// later commit undoes is compared too.
async function treesOf(path: string, base: string, head: string) {
  const output = await simpleGit(path).raw([
    'log',
    '--reverse',
    '--format=%T',
    `${base}..${head}`,
  ]);
  return output.split('\n').filter((line) => line !== '');
}

// Runs fn with the process in the time zone tz.
async function inTimeZone<T>(tz: string, fn: () => Promise<T>): Promise<T> {
  const previous = process.env.TZ;
  process.env.TZ = tz;
  try {
    return await fn();
  } finally {
    if (previous === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = previous;
    }
  }
}

// The step and op ids of the steps of a branch, in order.
async function stepIdsOf(
  opened: ChangeSetCheckout,
  path: string,
  base: string,
) {
  const history = new GitHistory(path);
  const ids = [];
  for (const commit of await history.commits(
    base,
    await history.headCommit(),
  )) {
    const step = await opened.journal.step(commit);
    expect(step, commit).toBeDefined();
    ids.push({ step: step!.id, ops: step!.ops.map((op) => op.id) });
  }
  return ids;
}

interface Recorded {
  path: string;
  base: string;
  head: string;
  tree: string;
  commits: Awaited<ReturnType<typeof commitsOf>>;
  ids: { step: string; ops: string[] }[];
  kinds: Set<string>;
}

// Builds the project, makes the case's writes on a changeset at RECORD_TZ,
// and closes the changeset's checkout.
function record(name: string): Promise<Recorded> {
  return inTimeZone(RECORD_TZ, () => recordHere(name));
}

async function recordHere(name: string): Promise<Recorded> {
  const project = await buildProject(spec);
  cleanups.push(project.cleanup);
  const base = (await simpleGit(project.path).revparse(['HEAD'])).trim();
  const opened = await openChangeSetCheckout(project.path, {
    actor: writer,
    identity: writerIdentity,
  });
  try {
    const [A, B, C, D] = project.keys;
    const [tplNew, kid] = project.templateKeys[TPL];
    const other = Workspace.over(opened.checkout, editor, editorIdentity);
    await cases[name].write(opened.ws, { A, B, C, D, tplNew, kid }, other);
    const head = (await simpleGit(project.path).revparse(['HEAD'])).trim();
    const ids = await stepIdsOf(opened, project.path, base);
    const kinds = new Set<string>();
    for (const commit of await new GitHistory(project.path).commits(
      base,
      head,
    )) {
      for (const op of (await opened.journal.step(commit))!.ops) {
        kinds.add(op.kind);
      }
    }
    return {
      path: project.path,
      base,
      head,
      tree: await treeOf(project.path, head),
      commits: await commitsOf(project.path, base, head),
      ids,
      kinds,
    };
  } finally {
    await opened.checkout.dispose();
  }
}

// Rebuilds from base onto onto in a process whose time zone and locale are
// those of REPLAY_ENV, on a checkout opened afresh there.
async function rebuildInChild(
  path: string,
  base: string,
  onto: string,
): Promise<{ timeZone: string; locale: string; result: UpdateResult }> {
  const { stdout } = await run(
    process.execPath,
    [
      '--import',
      tsxLoader!,
      join(packageDir, 'test', 'helpers', 'rebuild-in-child.ts'),
      JSON.stringify([{ path, base, onto }]),
    ],
    { cwd: packageDir, env: { ...process.env, ...REPLAY_ENV } },
  );
  const line = stdout.split('\n').find((text) => text.startsWith('RESULT'));
  const { timeZone, locale, results } = JSON.parse(
    line!.slice('RESULT'.length),
  );
  return { timeZone, locale, result: results[0] };
}

// Rebuilds in this process, on a checkout opened afresh, with the time zone
// of REPLAY_ENV and every localeCompare collating as in Danish.
async function rebuildHere(path: string, base: string, onto: string) {
  const collator = new Intl.Collator('da');
  vi.spyOn(String.prototype, 'localeCompare').mockImplementation(function (
    this: string,
    that: string,
  ) {
    return collator.compare(this, that);
  });
  try {
    return await inTimeZone(REPLAY_ENV.TZ, async () => {
      const opened = await openChangeSetCheckout(path, { actor: writer });
      try {
        return await rebuild(opened.checkout, {
          base,
          onto,
          mode: 'update',
          actor: writer,
        });
      } finally {
        await opened.checkout.dispose();
      }
    });
  } finally {
    vi.restoreAllMocks();
  }
}

// Makes a commit on the project's main branch that no case touches: a new
// card at the root. The changeset's worktree is on its own branch.
async function commitUnrelated(
  path: string,
): Promise<{ commit: string; key: string }> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'unrelated-')));
  const worktree = join(dir, 'main');
  await new GitRepository(path).addWorktree(worktree, 'main');
  try {
    const ws = await openTestWorkspace(worktree, {
      actor: editor,
      identity: editorIdentity,
      autocommit: true,
    });
    try {
      const [card] = await ws.cards.create(SINGLE);
      await ws.cards.edit(card.key, 'Made in the project\n');
      const commit = (await simpleGit(worktree).revparse(['HEAD'])).trim();
      return { commit, key: card.key };
    } finally {
      await checkoutOf(ws).dispose();
    }
  } finally {
    await new GitRepository(path).removeWorktree(worktree, true);
    await rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}

// A file as the second pass compares it: a card's metadata without its
// rank, anything else as it is.
async function comparable(path: string, commit: string, file: string) {
  const content = await new GitHistory(path).readFileBytes(commit, file);
  if (
    content === null ||
    !file.endsWith('/index.json') ||
    !file.startsWith('cardRoot/')
  ) {
    return content?.toString('base64') ?? null;
  }
  const metadata = JSON.parse(content.toString('utf-8'));
  delete metadata.rank;
  return metadata;
}

describe('replay equivalence', { timeout: 120_000 }, () => {
  it('has a case for every op kind', () => {
    // Every kind but the one a rebuild makes itself.
    const covered = new Set(Object.values(cases).flatMap(({ kinds }) => kinds));
    expect([...covered].sort()).toEqual(
      OP_KINDS.filter((kind) => kind !== 'system.migrate').sort(),
    );
  });

  it.each(Object.keys(cases))(
    'makes %s again byte for byte, elsewhere and onto an unrelated commit',
    async (name) => {
      const original = await record(name);
      expect([...original.kinds].sort()).toEqual(
        [...new Set(cases[name].kinds)].sort(),
      );
      expect(original.head).not.toBe(original.base);

      // First pass: onto the same base, in another time zone and locale, on
      // a checkout loaded afresh.
      let result: UpdateResult;
      if (tsxLoader !== undefined) {
        const child = await rebuildInChild(
          original.path,
          original.base,
          original.base,
        );
        result = child.result;
        if (process.platform !== 'win32') {
          expect(child.timeZone).toBe(REPLAY_ENV.TZ);
          expect(child.locale).toMatch(/^da\b/);
        }
      } else {
        result = await rebuildHere(original.path, original.base, original.base);
      }
      expect(result).toMatchObject({
        status: 'updated',
        replayed: original.ids.reduce((sum, { ops }) => sum + ops.length, 0),
        skipped: [],
        notices: [],
      });
      const history = new GitHistory(original.path);
      const rebuilt = await history.headCommit();
      expect(await new GitRepository(original.path).currentBranch()).toBe(
        'cyberismo/changesets/cs000001',
      );
      expect(await treeOf(original.path, rebuilt)).toBe(original.tree);
      expect(await treesOf(original.path, original.base, rebuilt)).toEqual(
        await treesOf(original.path, original.base, original.head),
      );
      expect(await commitsOf(original.path, original.base, rebuilt)).toEqual(
        original.commits,
      );

      const opened = await openChangeSetCheckout(original.path, {
        actor: writer,
      });
      cleanups.push(() => opened.checkout.dispose());
      expect(await stepIdsOf(opened, original.path, original.base)).toEqual(
        original.ids,
      );
      // The step files of the replaced commits are gone.
      expect(await opened.journal.commits()).toEqual(
        (await history.commits(original.base, rebuilt)).sort(),
      );
      expect(await opened.checkout.git.hasUncommittedChanges()).toBe(false);
      await opened.checkout.dispose();

      // Second pass: onto a project commit that touches none of it. The
      // cards and files the changeset touched are as in the first pass,
      // but for their ranks.
      const unrelated = await commitUnrelated(original.path);
      const reopened = await openChangeSetCheckout(original.path, {
        actor: writer,
      });
      cleanups.push(() => reopened.checkout.dispose());
      const second = await rebuild(reopened.checkout, {
        base: original.base,
        onto: unrelated.commit,
        mode: 'update',
        actor: writer,
      });
      expect(second).toMatchObject({
        status: 'updated',
        base: unrelated.commit,
      });
      const moved = await history.headCommit();
      expect(await history.isAncestor(unrelated.commit, moved)).toBe(true);
      expect(
        await stepIdsOf(reopened, original.path, unrelated.commit),
      ).toEqual(original.ids);
      expect(await commitsOf(original.path, unrelated.commit, moved)).toEqual(
        original.commits,
      );
      const touched = await history.changedFiles(original.base, original.head);
      expect(touched.length).toBeGreaterThan(0);
      for (const file of touched) {
        for (const path of [file.path, file.from].filter(
          (p) => p !== undefined,
        )) {
          expect(await comparable(original.path, moved, path), path).toEqual(
            await comparable(original.path, original.head, path),
          );
        }
      }
      expect(reopened.checkout.keyRegistry.has(unrelated.key)).toBe(true);
    },
  );
});
