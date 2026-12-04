// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { simpleGit } from 'simple-git';

import type {
  ChangeOperation,
  OpKind,
  RecordedOp,
  Step,
} from '@cyberismo/model';
import { renameProject } from '../../../src/api/directory/rename-project.js';
import type { Workspace } from '../../../src/api/workspace.js';
import { OPS } from '../../../src/domain/changesets/index.js';
import { GitHistory } from '../../../src/infra/git/git-history.js';
import { GitManager } from '../../../src/infra/git/git-manager.js';
import { runWithCommitContext } from '../../../src/infra/tx/commit-context.js';
import {
  ChangeSetBlockedError,
  ChangeSetBusyError,
  ChangeSetUnrecordedError,
} from '../../../src/shared/exceptions/index.js';
import { localTimeZone } from '../../../src/shared/utils/clock.js';
import { resourceName } from '../../../src/shared/utils/resource-utils.js';
import { Fetch } from '../../../src/state/checkout/hub-store.js';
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

const LINK = 'test/linkTypes/relates';
const PAGE = 'test/cardTypes/page';
const TPL = 'test/templates/tpl';
const SINGLE = 'test/templates/single';
const NOTE = 'test/fieldTypes/note';
const OTHER = 'test/fieldTypes/other';

// Cards A (one label, linked to B), B (two labels, a dormant field), C with
// a child D; a template of two cards and one of one.
const base: ProjectSpec = {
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
    {
      title: 'B',
      labels: ['x', 'y'],
      fields: { [OTHER]: 'dormant' },
    },
    { title: 'C', children: [{ title: 'D' }] },
  ],
  templates: [
    { name: 'tpl', cards: [{ title: 'new', children: [{ title: 'kid' }] }] },
    { name: 'single', cards: [{ title: 'one' }] },
  ],
};

const actor = { kind: 'user', id: 'writer', name: 'Writer' } as const;
const author = { name: 'Writer', email: 'writer@example.com' };

const exists = (key: string) => `card:${key}:exists`;
const state = (key: string) => `card:${key}:state`;

interface Keys {
  A: string;
  B: string;
  C: string;
  D: string;
  /** The child card of the template 'tpl'. */
  kid: string;
}

interface Opened extends ChangeSetCheckout {
  path: string;
  k: Keys;
  head(): Promise<string>;
  steps(): Promise<Step[]>;
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// Builds the project in a repository and opens it as a changeset.
async function open(spec: ProjectSpec = {}): Promise<Opened> {
  const project = await buildProject({ ...base, ...spec });
  cleanups.push(project.cleanup);
  const opened = await openChangeSetCheckout(project.path, {
    actor,
    identity: author,
  });
  cleanups.push(() => opened.checkout.dispose());
  const [A, B, C, D] = project.keys;
  const [, kid] = project.templateKeys[TPL];
  const history = new GitHistory(project.path);
  return {
    ...opened,
    path: project.path,
    k: { A, B, C, D, kid },
    head: () => history.headCommit(),
    steps: async () => {
      const steps: Step[] = [];
      for (const sha of await opened.journal.commits()) {
        steps.push((await opened.journal.step(sha))!);
      }
      return steps;
    },
  };
}

// Runs a write and gives the one op of the one step it left.
async function onlyOp(
  opened: Opened,
  write: (ws: Workspace) => Promise<unknown>,
): Promise<RecordedOp> {
  const before = new Set(await opened.journal.commits());
  await write(opened.ws);
  const head = await opened.head();
  const added = (await opened.journal.commits()).filter(
    (sha) => !before.has(sha),
  );
  expect(added).toEqual([head]);
  const step = (await opened.journal.step(head))!;
  expect(step.ops).toHaveLength(1);
  return step.ops[0];
}

// Every op kind but the one a rebuild makes is in the table below.
const KINDS: Record<Exclude<OpKind, 'system.migrate'>, true> = {
  'cards.move': true,
  'cards.rankAfter': true,
  'cards.rankFirst': true,
  'cards.rebalance': true,
  'cards.rebalanceAll': true,
  'cards.edit': true,
  'cards.editField': true,
  'cards.transition': true,
  'cards.runAction': true,
  'cards.remove': true,
  'cards.addLabel': true,
  'cards.removeLabel': true,
  'cards.addLink': true,
  'cards.removeLink': true,
  'cards.addAttachment': true,
  'cards.removeAttachment': true,
  'cards.renameAttachment': true,
  'cards.create': true,
  'cards.importCsv': true,
  'cards.addToTemplate': true,
  'changes.apply': true,
  'settings.setName': true,
  'settings.setDescription': true,
  'settings.setCategory': true,
  'clean.run': true,
};

interface Case {
  /** Writes made first, which the case does not look at. */
  before?: (ws: Workspace, k: Keys) => Promise<unknown>;
  write: (ws: Workspace, k: Keys) => Promise<unknown>;
  op: (k: Keys) => Partial<RecordedOp>;
}

const attachment = Buffer.from([0, 1, 2, 255, 13, 10]);

const cases: Record<string, Case> = {
  'move under a card': {
    write: (ws, k) => ws.cards.move(k.D, k.A),
    op: (k) => ({
      kind: 'cards.move',
      args: [k.D, k.A],
      cards: [k.D],
      reads: [exists(k.D), state(k.D), `card:${k.D}:parent`, exists(k.A)],
      writes: [`card:${k.D}:parent`],
    }),
  },
  'move to the root': {
    write: (ws, k) => ws.cards.move(k.D, 'root'),
    op: (k) => ({
      kind: 'cards.move',
      args: [k.D, 'root'],
      reads: [exists(k.D), state(k.D), `card:${k.D}:parent`],
    }),
  },
  'move to the root of its template': {
    write: (ws, k) => ws.cards.move(k.kid, 'root'),
    op: (k) => ({
      kind: 'cards.move',
      args: [k.kid, 'root'],
      reads: [
        exists(k.kid),
        state(k.kid),
        `card:${k.kid}:parent`,
        `template:${TPL}:cards`,
      ],
      writes: [`card:${k.kid}:parent`],
    }),
  },
  'move to a template root by its short name': {
    write: (ws, k) => ws.cards.move(k.kid, 'root:tpl'),
    op: (k) => ({
      kind: 'cards.move',
      args: [k.kid, 'root:tpl'],
      reads: [
        exists(k.kid),
        state(k.kid),
        `card:${k.kid}:parent`,
        `template:${TPL}:cards`,
      ],
    }),
  },
  rank: {
    write: (ws, k) => ws.cards.rank(k.A, k.C),
    op: (k) => ({
      kind: 'cards.rankAfter',
      args: [k.A, k.C],
      cards: [k.A],
      reads: [
        exists(k.A),
        state(k.A),
        `card:${k.A}:parent`,
        exists(k.C),
        `card:${k.C}:parent`,
      ],
      writes: [],
    }),
  },
  rankFirst: {
    write: (ws, k) => ws.cards.rankFirst(k.C),
    op: (k) => ({
      kind: 'cards.rankFirst',
      args: [k.C],
      reads: [exists(k.C), state(k.C), `card:${k.C}:parent`],
      writes: [],
    }),
  },
  'rankAt a position': {
    write: (ws, k) => ws.cards.rankAt(k.C, 1),
    op: (k) => ({ kind: 'cards.rankAfter', args: [k.C, k.A] }),
  },
  'rankAt the first position': {
    write: (ws, k) => ws.cards.rankAt(k.C, 0),
    op: (k) => ({ kind: 'cards.rankFirst', args: [k.C] }),
  },
  rebalance: {
    // A second child ranked before D leaves the ranks to rebalance.
    before: async (ws, k) => {
      const [card] = await ws.cards.create(SINGLE, k.C);
      await ws.cards.rankFirst(card.key);
    },
    write: (ws, k) => ws.cards.rebalance(k.C),
    op: (k) => ({
      kind: 'cards.rebalance',
      args: [k.C],
      cards: [],
      reads: [exists(k.C)],
      writes: [],
    }),
  },
  rebalanceAll: {
    write: (ws) => ws.cards.rebalanceAll(),
    op: () => ({
      kind: 'cards.rebalanceAll',
      args: [],
      cards: [],
      reads: [],
      writes: [],
    }),
  },
  edit: {
    write: (ws, k) => ws.cards.edit(k.A, 'New content \n'),
    op: (k) => ({
      kind: 'cards.edit',
      args: [k.A, 'New content \n'],
      cards: [k.A],
      reads: [exists(k.A), state(k.A), `card:${k.A}:content`],
      writes: [`card:${k.A}:content`],
    }),
  },
  editField: {
    write: (ws, k) => ws.cards.editField(k.A, NOTE, 'noted'),
    op: (k) => ({
      kind: 'cards.editField',
      args: [k.A, NOTE, 'noted'],
      reads: [
        exists(k.A),
        state(k.A),
        `card:${k.A}:field:${NOTE}`,
        `resource:${PAGE}`,
      ],
      writes: [`card:${k.A}:field:${NOTE}`],
    }),
  },
  'editField unset': {
    before: (ws, k) => ws.cards.editField(k.A, NOTE, 'noted'),
    write: (ws, k) => ws.cards.editField(k.A, NOTE, undefined),
    op: (k) => ({
      kind: 'cards.editField',
      args: [k.A, NOTE, { $unset: true }],
    }),
  },
  'editField to null': {
    before: (ws, k) => ws.cards.editField(k.A, NOTE, 'noted'),
    write: (ws, k) => ws.cards.editField(k.A, NOTE, null),
    op: (k) => ({ kind: 'cards.editField', args: [k.A, NOTE, null] }),
  },
  transition: {
    write: (ws, k) => ws.cards.transition(k.A, 'Start'),
    op: (k) => ({
      kind: 'cards.transition',
      args: [k.A, 'Start'],
      reads: [exists(k.A), state(k.A)],
      writes: [state(k.A)],
      observed: { updated: [k.A], removed: [] },
    }),
  },
  remove: {
    write: (ws, k) => ws.cards.remove(k.C),
    op: (k) => ({
      kind: 'cards.remove',
      args: [k.C],
      cards: [k.C],
      reads: [exists(k.C), state(k.C), `card:${k.C}:subtree`],
      writes: [exists(k.C), exists(k.D)],
    }),
  },
  addLabel: {
    write: (ws, k) => ws.cards.addLabel(k.A, 'two'),
    op: (k) => ({
      kind: 'cards.addLabel',
      args: [k.A, 'two'],
      reads: [exists(k.A), state(k.A), `card:${k.A}:label:two`],
      writes: [`card:${k.A}:label:two`],
    }),
  },
  'removeLabel of the only label': {
    write: (ws, k) => ws.cards.removeLabel(k.A, ''),
    op: (k) => ({
      kind: 'cards.removeLabel',
      args: [k.A, 'one'],
      writes: [`card:${k.A}:label:one`],
    }),
  },
  removeLabel: {
    write: (ws, k) => ws.cards.removeLabel(k.B, 'y'),
    op: (k) => ({ kind: 'cards.removeLabel', args: [k.B, 'y'] }),
  },
  addLink: {
    write: (ws, k) => ws.cards.addLink(k.A, k.C, LINK, 'why'),
    op: (k) => ({
      kind: 'cards.addLink',
      args: [k.A, k.C, LINK, 'why', null],
      cards: [k.A],
      reads: [
        exists(k.A),
        state(k.A),
        `link:${k.A}|${LINK}|${k.C}|why`,
        exists(k.C),
      ],
      writes: [`link:${k.A}|${LINK}|${k.C}|why`],
      observed: { updated: [k.A, k.C].toSorted(), removed: [] },
    }),
  },
  'addLink to an external item': {
    write: (ws, k) => ws.cards.addLink(k.A, 'jira:X-1', LINK),
    op: (k) => ({
      kind: 'cards.addLink',
      args: [k.A, 'jira:X-1', LINK, null, null],
      cards: [k.A],
      writes: [`link:${k.A}|${LINK}|jira:X-1|`],
    }),
  },
  removeLink: {
    write: (ws, k) => ws.cards.removeLink(k.A, k.B, LINK),
    op: (k) => ({
      kind: 'cards.removeLink',
      args: [k.A, k.B, LINK, null, null],
      cards: [k.A],
      reads: [
        exists(k.A),
        state(k.A),
        `link:${k.A}|${LINK}|${k.B}|`,
        exists(k.B),
      ],
      writes: [`link:${k.A}|${LINK}|${k.B}|`],
    }),
  },
  'removeLink of an inbound external link': {
    before: (ws, k) => ws.cards.addLink('jira:X-2', k.A, LINK),
    write: (ws, k) => ws.cards.removeLink('jira:X-2', k.A),
    op: (k) => ({
      kind: 'cards.removeLink',
      args: ['jira:X-2', k.A, null, null, 'inbound'],
      cards: [k.A],
      writes: [`link:jira:X-2|${LINK}|${k.A}|`],
    }),
  },
  addAttachment: {
    write: (ws, k) => ws.cards.addAttachment(k.A, 'dir/data.bin', attachment),
    op: (k) => ({
      kind: 'cards.addAttachment',
      args: [k.A, 'data.bin', { $blob: expect.any(String) }],
      writes: [`card:${k.A}:attachment:data.bin`],
    }),
  },
  removeAttachment: {
    before: (ws, k) => ws.cards.addAttachment(k.A, 'data.bin', attachment),
    write: (ws, k) => ws.cards.removeAttachment(k.A, 'data.bin'),
    op: (k) => ({
      kind: 'cards.removeAttachment',
      args: [k.A, 'data.bin'],
      writes: [`card:${k.A}:attachment:data.bin`],
    }),
  },
  renameAttachment: {
    before: (ws, k) => ws.cards.addAttachment(k.A, 'data.bin', attachment),
    write: (ws, k) => ws.cards.renameAttachment(k.A, 'data.bin', 'b.bin'),
    op: (k) => ({
      kind: 'cards.renameAttachment',
      args: [k.A, 'data.bin', 'b.bin'],
      writes: [
        `card:${k.A}:attachment:data.bin`,
        `card:${k.A}:attachment:b.bin`,
      ],
    }),
  },
  create: {
    write: (ws, k) => ws.cards.create(TPL, k.A),
    op: (k) => ({
      kind: 'cards.create',
      args: [TPL, k.A],
      cards: [],
      reads: [exists(k.A), `template:${TPL}:cards`],
    }),
  },
  importCsv: {
    write: (ws, k) =>
      ws.cards.importCsv(
        `title,template,description,labels\nOne,${SINGLE},text,l1\nTwo,${SINGLE},,\n`,
        k.A,
      ),
    op: (k) => ({
      kind: 'cards.importCsv',
      args: [
        `title,template,description,labels\nOne,${SINGLE},text,l1\nTwo,${SINGLE},,\n`,
        k.A,
      ],
      reads: [exists(k.A), `template:${SINGLE}:cards`],
    }),
  },
  addToTemplate: {
    write: (ws) => ws.cards.addToTemplate(PAGE, SINGLE),
    op: () => ({
      kind: 'cards.addToTemplate',
      args: [PAGE, SINGLE, null, 1],
      reads: [`resource:${SINGLE}`],
    }),
  },
  runAction: {
    write: (ws, k) =>
      ws.cards.runAction(k.A, [`create(C, "${SINGLE}") :- actionCard(C).`]),
    op: (k) => ({
      kind: 'cards.runAction',
      args: [k.A, [`create(C, "${SINGLE}") :- actionCard(C).`]],
      cards: [k.A],
    }),
  },
  'changes.apply create': {
    write: (ws) =>
      ws.resources.create('extra', 'fieldTypes', { dataType: 'shortText' }),
    op: () => ({
      kind: 'changes.apply',
      args: [
        {
          kind: 'create',
          target: { prefix: 'test', type: 'fieldTypes', identifier: 'extra' },
          params: { dataType: 'shortText' },
        },
      ],
      cards: [],
      reads: ['resource:test/fieldTypes/extra'],
      writes: ['resource:test/fieldTypes/extra'],
    }),
  },
  'changes.apply edit': {
    write: (ws) =>
      ws.changes.apply({
        kind: 'edit',
        target: resourceName(NOTE),
        updateKey: { key: 'displayName' },
        operation: { name: 'change', target: 'note', to: 'Note' },
      }),
    op: () => ({
      kind: 'changes.apply',
      reads: [`resource:${NOTE}`, `resource:${NOTE}:{"key":"displayName"}`],
      writes: [`resource:${NOTE}:{"key":"displayName"}`],
    }),
  },
  'changes.apply edit of the name': {
    write: (ws) =>
      ws.changes.apply({
        kind: 'edit',
        target: resourceName(OTHER),
        updateKey: { key: 'name' },
        operation: {
          name: 'change',
          target: OTHER,
          to: 'test/fieldTypes/memo',
        } as ChangeOperation<string>,
      }),
    op: () => ({
      kind: 'changes.apply',
      args: [
        {
          kind: 'rename',
          target: { prefix: 'test', type: 'fieldTypes', identifier: 'other' },
          newIdentifier: 'memo',
        },
      ],
      reads: [`resource:${OTHER}`, 'resource:test/fieldTypes/memo'],
      writes: [`resource:${OTHER}`, 'resource:test/fieldTypes/memo'],
    }),
  },
  'Resources.remove': {
    write: (ws) => ws.resources.remove('other', 'fieldType'),
    op: () => ({
      kind: 'changes.apply',
      args: [
        {
          kind: 'delete',
          target: { prefix: 'test', type: 'fieldTypes', identifier: 'other' },
        },
      ],
      writes: ['resource:test/fieldTypes/other'],
    }),
  },
  setName: {
    write: (ws) => ws.settings.setName('Renamed'),
    op: () => ({
      kind: 'settings.setName',
      args: ['Renamed'],
      reads: ['settings:name'],
      writes: ['settings:name'],
    }),
  },
  setDescription: {
    write: (ws) => ws.settings.setDescription('About'),
    op: () => ({
      kind: 'settings.setDescription',
      args: ['About'],
      writes: ['settings:description'],
    }),
  },
  setCategory: {
    write: (ws) => ws.settings.setCategory('Kind'),
    op: () => ({
      kind: 'settings.setCategory',
      args: ['Kind'],
      writes: ['settings:category'],
    }),
  },
  'clean.run': {
    write: (ws) => ws.clean.run(false),
    op: () => ({ kind: 'clean.run', args: [null], reads: [], writes: [] }),
  },
};

describe('recording writes on a changeset', { timeout: 30_000 }, () => {
  it('has a case for every op kind', () => {
    const covered = new Set<string>();
    for (const [name, { op }] of Object.entries(cases)) {
      const kind = op({ A: 'a', B: 'b', C: 'c', D: 'd', kid: 'e' }).kind;
      expect(kind, name).toBeDefined();
      covered.add(kind!);
    }
    expect([...covered].sort()).toEqual(Object.keys(KINDS).sort());
  });

  it.each(Object.keys(cases))(
    'records %s as one op with resolved args and slots',
    async (name) => {
      const { before, write, op } = cases[name];
      const opened = await open();
      if (before) await before(opened.ws, opened.k);
      const recorded = await onlyOp(opened, (ws) => write(ws, opened.k));
      expect(recorded).toMatchObject({ v: 1, id: expect.any(String) });
      // Slots are sets: their order is not part of the op.
      const { reads, writes, ...rest } = op(opened.k);
      expect(recorded).toMatchObject(rest);
      if (reads) expect(recorded.reads.toSorted()).toEqual(reads.toSorted());
      if (writes) {
        expect(recorded.writes.toSorted()).toEqual(writes.toSorted());
      }
      // Every slot an op sets is one it reads, but for the keys it made.
      const made = new Set(recorded.creates.map(exists));
      for (const slot of recorded.writes) {
        if (!made.has(slot) && recorded.kind !== 'cards.remove') {
          expect(recorded.reads, slot).toContain(slot);
        }
      }
    },
  );

  it('stores the bytes of an attachment as a blob', async () => {
    const opened = await open();
    const op = await onlyOp(opened, (ws) =>
      ws.cards.addAttachment(opened.k.A, 'data.bin', attachment),
    );
    const { $blob } = op.args[2] as { $blob: string };
    expect(await new GitHistory(opened.path).readBlob($blob)).toEqual(
      attachment,
    );
  });

  it('records the keys a create made, with their key tape', async () => {
    const opened = await open();
    const op = await onlyOp(opened, (ws) => ws.cards.create(TPL, opened.k.A));
    expect(op.creates).toHaveLength(2);
    expect(op.keyTape).toEqual([
      { hints: expect.any(Array), keys: expect.any(Array) },
    ]);
    expect(op.keyTape[0].keys.toSorted()).toEqual(op.creates.toSorted());
    expect(op.writes).toEqual(op.creates.map(exists));
    expect(op.observed.updated).toEqual(expect.arrayContaining(op.creates));
  });

  it('records what an action created, for the review', async () => {
    const opened = await open();
    const op = await onlyOp(opened, (ws) =>
      ws.cards.runAction(opened.k.A, [
        `create(C, "${SINGLE}") :- actionCard(C).`,
      ]),
    );
    expect(op.creates).toHaveLength(1);
    expect(op.result).toEqual({
      created: [{ key: op.creates[0], title: 'one' }],
    });
    expect(op.writes).toContain(exists(op.creates[0]));
  });

  it('records one step with an op per call of an atomic write', async () => {
    const opened = await open();
    const { k } = opened;
    await opened.ws.atomic(async () => {
      await opened.ws.cards.edit(k.A, 'Edited');
      await opened.ws.cards.addLabel(k.A, 'two');
      await opened.ws.cards.transition(k.A, 'Start');
    }, 'Edit A');
    const steps = await opened.steps();
    expect(steps).toHaveLength(1);
    const [step] = steps;
    expect(step).toMatchObject({
      v: 1,
      commit: await opened.head(),
      actor,
      identity: author,
      message: 'Edit A',
    });
    expect(step.ops.map((op) => op.kind)).toEqual([
      'cards.edit',
      'cards.addLabel',
      'cards.transition',
    ]);
    // Each op sees only what it changed.
    for (const op of step.ops) {
      expect(op.observed).toEqual({ updated: [k.A], removed: [] });
    }
    const commit = await simpleGit(opened.path).raw([
      'log',
      '-1',
      '--format=%P%n%aI',
    ]);
    const [parent, authorDate] = commit.trim().split('\n');
    expect(step.parent).toBe(parent);
    // Git keeps whole seconds.
    expect(new Date(authorDate).getTime()).toBe(
      Math.floor(new Date(step.at).getTime() / 1000) * 1000,
    );
  });

  // Pacific/Kiritimati is UTC+14 and Pacific/Pago_Pago UTC-11, so at this
  // time one of them is on another date than any zone the test runs in.
  it.each([
    ['Pacific/Kiritimati', '2026-01-16'],
    ['Pacific/Pago_Pago', '2026-01-14'],
  ])(
    'records the time zone %s of a write made again and gives @today its date',
    async (timeZone, date) => {
      const opened = await open();
      const at = new Date('2026-01-15T10:30:00Z');

      await runWithCommitContext({ at, timeZone }, () =>
        opened.ws.cards.runAction(opened.k.A, [
          'setField(C, "title", @today()) :- actionCard(C).',
        ]),
      );

      const step = await opened.journal.step(await opened.head());
      expect(step).toMatchObject({ at: at.toISOString(), timeZone });
      expect((await opened.ws.cards.details(opened.k.A)).metadata?.title).toBe(
        date,
      );
    },
  );

  it('records the time zone of the process for a write made the first time', async () => {
    const opened = await open();
    await opened.ws.cards.edit(opened.k.A, 'Edited');

    const step = await opened.journal.step(await opened.head());
    expect(step?.timeZone).toBe(localTimeZone());
  });

  it('records nothing for what hooks and action effects do', async () => {
    const run = (
      from: string,
      transition: string,
      to: string,
      effect: string,
    ) =>
      `onTransitionExecuteTransition(X, "${transition}", Y, "${effect}") :- field(X, "title", "${from}"), field(Y, "title", "${to}").`;
    const opened = await open({
      calculations: { hooks: run('A', 'Start', 'C', 'Close') },
    });
    const { k } = opened;

    const transition = await onlyOp(opened, (ws) =>
      ws.cards.transition(k.A, 'Start'),
    );
    expect(transition.writes).toEqual([state(k.A)]);
    expect(transition.observed.updated).toEqual([k.A, k.C].toSorted());

    const action = await onlyOp(opened, (ws) =>
      ws.cards.runAction(k.B, [`transition(${k.D}, "Close").`]),
    );
    expect(action.kind).toBe('cards.runAction');
    expect(action.observed.updated).toEqual([k.D]);
    expect(action.reads).toContain(state(k.D));
    expect(action.writes).toEqual([state(k.D)]);
  });

  it('leaves no step and no commit for a write that changes nothing', async () => {
    const opened = await open();
    const head = await opened.head();
    // D is under C already.
    await opened.ws.cards.move(opened.k.D, opened.k.C);
    expect(await opened.head()).toBe(head);
    expect(await opened.journal.commits()).toEqual([]);
    expect(await opened.journal.pending()).toBeUndefined();
  });

  it('leaves no step and no pending file for a failed write', async () => {
    const opened = await open();
    const { k } = opened;
    const head = await opened.head();
    await expect(
      opened.ws.atomic(async () => {
        await opened.ws.cards.edit(k.A, 'Edited');
        await opened.ws.cards.transition(k.A, 'Nope');
      }, 'Fail'),
    ).rejects.toThrow();
    expect(await opened.head()).toBe(head);
    expect(await opened.journal.commits()).toEqual([]);
    expect(await opened.journal.pending()).toBeUndefined();
    expect((await opened.ws.cards.details(k.A)).content).not.toBe('Edited');
  });

  it('leaves no step and no pending file when the commit fails', async () => {
    const opened = await open();
    const { k } = opened;
    const head = await opened.head();
    const prepare = vi.spyOn(opened.journal, 'prepare');
    vi.spyOn(GitManager.prototype, 'commit').mockRejectedValueOnce(
      new Error('Commit failed'),
    );
    await expect(opened.ws.cards.edit(k.A, 'Edited')).rejects.toThrow(
      'Commit failed',
    );
    expect(prepare).toHaveBeenCalledOnce();
    expect(await opened.head()).toBe(head);
    expect(await opened.journal.commits()).toEqual([]);
    expect(await opened.journal.pending()).toBeUndefined();
    expect((await opened.ws.cards.details(k.A)).content).not.toBe('Edited');
  });

  it('fails a write that changes files without recording an op', async () => {
    const opened = await open();
    const head = await opened.head();
    const file = join(
      opened.checkout.cardTree.pathOf(opened.k.A),
      'index.adoc',
    );
    const before = await readFile(file, 'utf-8');

    await expect(
      opened.checkout.lock.write({ actor }, () =>
        writeFile(file, 'Not recorded'),
      ),
    ).rejects.toThrow('without recording what it did');

    expect(await opened.head()).toBe(head);
    expect(await readFile(file, 'utf-8')).toBe(before);
    expect(await opened.journal.commits()).toEqual([]);
    expect(await opened.journal.pending()).toBeUndefined();
    // A write without an op that changes nothing is let through
    await opened.checkout.lock.write({ actor }, async () => {});
    expect(await opened.head()).toBe(head);
  });

  it('refuses a write over a hand edit and keeps the edit', async () => {
    const opened = await open();
    const { k } = opened;
    const file = join(opened.checkout.cardTree.pathOf(k.A), 'index.adoc');
    await writeFile(file, 'Edited by hand');
    const rollback = vi.spyOn(GitManager.prototype, 'rollback');

    const refused = opened.ws.cards.edit(k.B, 'Written');
    await expect(refused).rejects.toBeInstanceOf(ChangeSetUnrecordedError);
    await expect(refused).rejects.toMatchObject({
      code: 'changeset-unrecorded',
      details: { id: 'cs000001', dirty: true },
    });
    expect(rollback).not.toHaveBeenCalled();
    expect(await readFile(file, 'utf-8')).toBe('Edited by hand');
    expect(await opened.journal.commits()).toEqual([]);
  });

  it('refuses a write while the changeset is held, but for its holder', async () => {
    const opened = await open();
    const token = Symbol('update');
    opened.binding.gate = { token, doing: 'update' };
    await expect(
      opened.ws.cards.edit(opened.k.A, 'Written'),
    ).rejects.toBeInstanceOf(ChangeSetBusyError);

    await opened.checkout.lock.write({ actor, pass: token }, () =>
      opened.ws.cards.edit(opened.k.A, 'Written'),
    );
    expect((await opened.steps()).map((step) => step.ops[0].kind)).toEqual([
      'cards.edit',
    ]);
  });

  it('adopts a step whose commit landed before its file', async () => {
    const opened = await open();
    const { k } = opened;
    const head = await opened.head();
    vi.spyOn(opened.journal, 'commit').mockRejectedValueOnce(
      new Error('Crashed'),
    );
    await expect(opened.ws.cards.edit(k.A, 'Edited')).rejects.toThrow(
      'Crashed',
    );
    const landed = await opened.head();
    expect(landed).not.toBe(head);
    expect(await opened.journal.commits()).toEqual([]);
    expect(await opened.journal.pending()).toMatchObject({ parent: head });
    await opened.checkout.dispose();

    const reopened = await openChangeSetCheckout(opened.path, { actor });
    cleanups.push(() => reopened.checkout.dispose());
    expect(await reopened.journal.commits()).toEqual([landed]);
    expect(await reopened.journal.step(landed)).toMatchObject({
      commit: landed,
      parent: head,
      ops: [{ kind: 'cards.edit', args: [k.A, 'Edited'] }],
    });
    expect(await reopened.journal.pending()).toBeUndefined();
  });

  it('files a step whose file failed before the next write saves its own', async () => {
    const opened = await open();
    const { k } = opened;
    vi.spyOn(opened.journal, 'commit').mockRejectedValueOnce(
      new Error('Disk full'),
    );
    await expect(opened.ws.cards.edit(k.A, 'Edited')).rejects.toThrow(
      'Disk full',
    );
    const landed = await opened.head();

    await opened.ws.cards.edit(k.B, 'Edited too');
    const head = await opened.head();
    expect(await opened.journal.commits()).toEqual([landed, head].toSorted());
    expect(await opened.journal.step(landed)).toMatchObject({
      commit: landed,
      ops: [{ kind: 'cards.edit', args: [k.A, 'Edited'] }],
    });
    expect(await opened.journal.step(head)).toMatchObject({
      commit: head,
      parent: landed,
      ops: [{ kind: 'cards.edit', args: [k.B, 'Edited too'] }],
    });
    expect(await opened.journal.pending()).toBeUndefined();
  });

  it('keeps a pending step whose commit has not landed until a write replaces it', async () => {
    const opened = await open();
    const { k } = opened;
    await opened.journal.prepare({
      v: 1,
      id: 'step',
      parent: await opened.head(),
      actor,
      at: new Date().toISOString(),
      timeZone: 'UTC',
      message: 'Lost',
      schemaVersion: 8,
      ops: [],
    });
    await opened.checkout.dispose();

    // Another process may be making its commit
    const reopened = await openChangeSetCheckout(opened.path, { actor });
    cleanups.push(() => reopened.checkout.dispose());
    expect(await reopened.journal.commits()).toEqual([]);
    expect((await reopened.journal.pending())?.id).toBe('step');

    await reopened.ws.cards.edit(k.A, 'Edited');
    const head = await opened.head();
    expect(await reopened.journal.commits()).toEqual([head]);
    expect((await reopened.journal.step(head))?.id).not.toBe('step');
    expect(await reopened.journal.pending()).toBeUndefined();
  });

  const blocked: Record<string, (ws: Workspace) => Promise<unknown>> = {
    'Modules.install': (ws) => ws.modules.install('file:/nowhere'),
    'Modules.update': (ws) => ws.modules.update({}),
    'Modules.remove': (ws) => ws.modules.remove('mod'),
    'Modules.fetchHubs': (ws) => ws.modules.fetchHubs(),
    'Hubs.add': (ws) => ws.settings.hubs.add('https://hub.example.com'),
    'Hubs.remove': (ws) => ws.settings.hubs.remove('https://hub.example.com'),
    'Settings.setGitRemoteUrl': (ws) =>
      ws.settings.setGitRemoteUrl('https://git.example.com/x.git'),
    'Versions.bump': (ws) => ws.versions.bump('minor'),
    'Versions.publish': (ws) => ws.versions.publish(false),
    'PrefixRename.rename': (ws) => renameProject(ws, 'other'),
    'Fetch.pruneUnconfiguredHubs': (ws) =>
      new Fetch(checkoutOf(ws)).pruneUnconfiguredHubs(),
  };

  it.each(Object.keys(blocked))(
    'refuses %s with changeset-blocked before it starts',
    async (name) => {
      const opened = await open();
      const head = await opened.head();
      const write = vi.spyOn(opened.checkout.lock, 'write');
      const read = vi.spyOn(opened.checkout.lock, 'read');
      const refused = blocked[name](opened.ws);
      await expect(refused).rejects.toBeInstanceOf(ChangeSetBlockedError);
      await expect(refused).rejects.toMatchObject({
        code: 'changeset-blocked',
      });
      expect(write).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      expect(await opened.head()).toBe(head);
      expect(await opened.checkout.git.hasUncommittedChanges()).toBe(false);
    },
  );

  it('records nothing on a checkout without a changeset', async () => {
    const project = await buildProject(base);
    cleanups.push(project.cleanup);
    const ws = await openTestWorkspace(project.path, {
      actor,
      autocommit: true,
    });
    const checkout = checkoutOf(ws);
    cleanups.push(() => checkout.dispose());
    const ops: number[] = [];
    checkout.lock.onAfterWrite(async (tx) => {
      ops.push(tx.ops.length);
    });
    const plan = vi.spyOn(OPS.cards.edit, 'plan');

    await ws.cards.edit(project.keys[0], 'Edited');
    expect(plan).not.toHaveBeenCalled();
    expect(ops).toEqual([0]);
    expect(checkout.changeSet).toBeUndefined();
  });
});
