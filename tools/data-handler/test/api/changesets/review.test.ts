// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChangeSetLifecycleEvent, UpdateResult } from '@cyberismo/model';
import { GitHistory } from '../../../src/infra/git/git-history.js';
import {
  AttachmentNotFoundError,
  CardRevertError,
  CardUnchangedError,
  ChangeSetClosedError,
  RevertPlanStaleError,
  ReviewStaleError,
} from '../../../src/shared/exceptions/index.js';
import type { ProjectSpec } from '../../helpers/project-builder.js';
import {
  ann,
  annsAgent,
  demo as demoOf,
  git,
  identity,
  removeTempDirs,
} from './setup.js';

const OWNER = 'demo/fieldTypes/owner';
const RELATES = 'demo/linkTypes/relates';
const SINGLE = 'demo/templates/single';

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
  linkTypes: [{ name: 'relates', enableLinkDescription: true }],
  cards: [
    { title: 'A', content: 'one\ntwo\nthree\n' },
    { title: 'B' },
    { title: 'C', children: [{ title: 'D' }] },
  ],
  templates: [{ name: 'single', cards: [{ title: 'one' }] }],
  calculations: {
    rules: [
      // Starting B closes C while C is open
      `onTransitionExecuteTransition(X, "Start", Y, "Close") :- field(X, "title", "B"), field(Y, "title", "C"), field(Y, "workflowState", "Open").`,
      // D cannot close while A is open
      `transitionDenied(C, "Close", "D waits for A") :- field(C, "title", "D"), field(X, "title", "A"), field(X, "workflowState", "Open").`,
    ].join('\n'),
  },
};

afterEach(async () => {
  vi.restoreAllMocks();
  await removeTempDirs();
});

const demo = () => demoOf(PROJECT);

// The tree of a card's folder at a commit: equal trees, equal cards.
async function treeOf(cwd: string, commit: string, folder: string) {
  return (await git(cwd, 'rev-parse', `${commit}:${folder}`)).trim();
}

// The change of one card in a list of changes.
function cardOf<T extends { key: string }>(cards: T[], key: string): T {
  const card = cards.find((each) => each.key === key);
  expect(card).toBeDefined();
  return card!;
}

function updated(result: UpdateResult) {
  expect(result.status).toBe('updated');
  return result as Extract<UpdateResult, { status: 'updated' }>;
}

describe('change list', { timeout: 120_000 }, () => {
  it('lists the ops of each card, with their actor, and via for what they set off', async () => {
    const { directory, cs, id, keys, changeSets, steps } = await demo();
    // Ann herself, beside her agent
    const asAnn = await directory.open('demo', ann, identity, { target: id });
    await asAnn.cards.edit(keys.A, 'Mine\n');
    await cs.cards.editField(keys.A, OWNER, 'Ann');
    await cs.cards.transition(keys.B, 'Start');
    await cs.cards.remove(keys.C);
    const [edit, field, start, remove] = await steps();

    const list = await changeSets.changes(id);

    const a = list.cards.find((card) => card.key === keys.A)!;
    expect(a).toMatchObject({
      kind: 'modified',
      title: 'A',
      contentChanged: true,
      fields: [{ name: OWNER, before: null, after: 'Ann' }],
      review: 'not-reviewed',
      reviewed: false,
      stateChangedInProject: false,
    });
    expect(a.ops).toEqual([
      expect.objectContaining({
        op: edit.ops[0].id,
        step: edit.id,
        commit: edit.commit,
        kind: 'cards.edit',
        card: { key: keys.A, title: 'A' },
        summary: 'Edit content',
        actor: ann,
        at: edit.at,
      }),
      expect.objectContaining({
        op: field.ops[0].id,
        kind: 'cards.editField',
        summary: 'Set owner to Ann',
        actor: annsAgent,
      }),
    ]);
    expect(a.ops[0].via).toBeUndefined();
    // Starting B closed C, through a hook, before C was deleted
    const c = list.cards.find((card) => card.key === keys.C)!;
    expect(c.ops).toEqual([
      expect.objectContaining({
        op: start.ops[0].id,
        summary: 'Transition Start',
        via: { op: start.ops[0].id, kind: 'cards.transition', card: keys.B },
      }),
      expect.objectContaining({ op: remove.ops[0].id, kind: 'cards.remove' }),
    ]);
    expect(c.ops[1].via).toBeUndefined();
    // D went with C: through C's removal
    const d = list.cards.find((card) => card.key === keys.D)!;
    expect(d).toMatchObject({ kind: 'deleted', title: 'D' });
    expect(d.ops).toEqual([
      expect.objectContaining({
        op: remove.ops[0].id,
        kind: 'cards.remove',
        via: { op: remove.ops[0].id, kind: 'cards.remove', card: keys.C },
      }),
    ]);
    expect(list).toMatchObject({
      base: (await changeSets.get(id)).base,
      head: remove.commit,
      behind: false,
      updating: false,
      steps: 4,
      resources: [],
      settingsChanged: false,
      reviewed: 0,
      counts: {
        cards: 4,
        modified: 2,
        deleted: 2,
        reviewed: 0,
        notReviewed: 4,
      },
    });
    expect(list.cards.map((card) => card.path)).toEqual(
      [...list.cards.map((card) => card.path)].sort(),
    );
  });

  it('flags a card the project transitioned after the base', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await cs.cards.edit(keys.B, 'Mine\n');
    // D goes with C: no op is made on D itself
    await cs.cards.remove(keys.C);
    await inProject(async (ws) => {
      await ws.cards.transition(keys.A, 'Start');
      await ws.cards.transition(keys.D, 'Start');
    });

    const list = await changeSets.changes(id);

    expect(list.behind).toBe(true);
    expect(cardOf(list.cards, keys.A).stateChangedInProject).toBe(true);
    expect(cardOf(list.cards, keys.B).stateChangedInProject).toBe(false);
    expect(cardOf(list.cards, keys.C).stateChangedInProject).toBe(false);
    expect(cardOf(list.cards, keys.D).stateChangedInProject).toBe(false);
    expect(list.counts.stateChangedInProject).toBe(1);
  });

  it('reads the changes of a closed changeset from its archive', async () => {
    const { cs, id, keys, changeSets } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await changeSets.discard(id);

    const list = await changeSets.changes(id);

    expect(list.cards.map((card) => card.key)).toEqual([keys.A]);
    expect((await changeSets.get(id)).reviewProgress).toEqual({
      reviewed: 0,
      cards: 1,
    });
    await expect(changeSets.markReviewed(id, keys.A, true)).rejects.toThrow(
      ChangeSetClosedError,
    );
  });
});

describe('card diff', { timeout: 120_000 }, () => {
  it('shows a card before and after its changes', async () => {
    const { cs, id, keys, changeSets, steps } = await demo();
    await cs.cards.edit(keys.A, 'one\nTWO\nthree\nfour\n');
    await cs.cards.editField(keys.A, OWNER, 'Ann');
    await cs.cards.addLabel(keys.A, 'later');
    await cs.cards.addLink(keys.A, keys.B, RELATES, 'see');
    await cs.cards.addAttachment(keys.A, 'data.bin', Buffer.from([0, 255]));
    const ops = (await steps()).map((step) => step.ops[0].id);

    const diff = await changeSets.cardDiff(id, keys.A);

    expect(diff.before).toMatchObject({
      metadata: { title: 'A', workflowState: 'Open' },
      content: 'one\ntwo\nthree\n',
    });
    expect(diff.before!.metadata[OWNER]).toBeUndefined();
    expect(diff.after).toMatchObject({
      metadata: { title: 'A', [OWNER]: 'Ann', labels: ['later'] },
      content: 'one\nTWO\nthree\nfour\n',
    });
    expect(diff.content).toEqual([
      { kind: 'same', text: 'one', before: 1, after: 1 },
      { kind: 'removed', text: 'two', before: 2 },
      { kind: 'added', text: 'TWO', after: 2 },
      { kind: 'same', text: 'three', before: 3, after: 3 },
      { kind: 'added', text: 'four', after: 4 },
    ]);
    expect(diff.attachments).toEqual([
      { name: 'data.bin', after: expect.stringMatching(/^[0-9a-f]{40}$/) },
    ]);
    expect(
      Buffer.compare(
        await new GitHistory(cs.path).readBlob(diff.attachments[0].after!),
        Buffer.from([0, 255]),
      ),
    ).toBe(0);
    expect(diff.change).toMatchObject({
      key: keys.A,
      kind: 'modified',
      contentChanged: true,
      fields: [
        { name: OWNER, before: null, after: 'Ann' },
        { name: 'labels', before: [], after: ['later'] },
      ],
      links: {
        added: [{ linkType: RELATES, cardKey: keys.B, linkDescription: 'see' }],
        removed: [],
      },
      attachments: { added: ['data.bin'], removed: [], changed: [] },
    });
    expect(diff.history.map((entry) => entry.kind)).toEqual(
      ops.map(() => 'op'),
    );
    expect(
      diff.history.map((entry) => entry.kind === 'op' && entry.op.op),
    ).toEqual(ops);
    expect(diff.change.fields.map((field) => field.name)).not.toContain(
      'lastUpdated',
    );
    // A card the changeset does not change has no diff
    await expect(changeSets.cardDiff(id, keys.D)).rejects.toThrow(
      CardUnchangedError,
    );
  });

  it('gives the bytes of an attachment of a card diff, and nothing else', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await inProject((ws) =>
      ws.cards.addAttachment(keys.A, 'a.bin', Buffer.from([1, 2])),
    );
    updated(await changeSets.update(id));
    await cs.cards.removeAttachment(keys.A, 'a.bin');
    await cs.cards.addAttachment(keys.A, 'b.bin', Buffer.from([3, 4, 0xff]));

    const [was, is] = (await changeSets.cardDiff(id, keys.A)).attachments;

    expect(was).toEqual({ name: 'a.bin', before: expect.any(String) });
    expect(is).toEqual({ name: 'b.bin', after: expect.any(String) });
    expect(await changeSets.attachment(id, keys.A, was.before!)).toEqual({
      fileBuffer: Buffer.from([1, 2]),
      fileName: 'a.bin',
      mimeType: 'application/octet-stream',
    });
    expect(await changeSets.attachment(id, keys.A, is.after!)).toEqual({
      fileBuffer: Buffer.from([3, 4, 0xff]),
      fileName: 'b.bin',
      mimeType: 'application/octet-stream',
    });
    // Another object of the repository, or another card
    const content = (
      await git(cs.path, 'rev-parse', `HEAD:cardRoot/${keys.A}/index.adoc`)
    ).trim();
    await expect(
      changeSets.attachment(id, keys.A, content),
    ).rejects.toBeInstanceOf(AttachmentNotFoundError);
    await expect(
      changeSets.attachment(id, keys.A, content),
    ).rejects.toMatchObject({
      message: `No attachment with object id ${content} in the changes of card ${keys.A}`,
      details: { cardKey: keys.A, oid: content },
    });
    await expect(
      changeSets.attachment(id, keys.A, 'not an id'),
    ).rejects.toBeInstanceOf(AttachmentNotFoundError);
    await expect(
      changeSets.attachment(id, keys.B, is.after!),
    ).rejects.toBeInstanceOf(CardUnchangedError);
  });

  it('shows a moved, a deleted and a created card', async () => {
    const { cs, id, keys, changeSets } = await demo();
    await cs.cards.move(keys.A, keys.C);
    await cs.cards.remove(keys.B);
    const [created] = await cs.cards.create(SINGLE, keys.C);

    // The moved card is read at its old folder at the base
    const moved = await changeSets.cardDiff(id, keys.A);
    expect(moved.change).toMatchObject({
      kind: 'moved',
      previousPath: `cardRoot/${keys.A}`,
    });
    expect(moved.before).toMatchObject({
      metadata: { title: 'A' },
      content: 'one\ntwo\nthree\n',
    });
    expect(moved.after!.content).toBe('one\ntwo\nthree\n');
    expect(moved.content.map((line) => line.kind)).toEqual([
      'same',
      'same',
      'same',
    ]);

    const deleted = await changeSets.cardDiff(id, keys.B);
    expect(deleted.change.kind).toBe('deleted');
    expect(deleted.before).toMatchObject({ metadata: { title: 'B' } });
    expect(deleted.after).toBeNull();
    expect(deleted.content.every((line) => line.kind === 'removed')).toBe(true);

    const made = await changeSets.cardDiff(id, created.key);
    expect(made.change.kind).toBe('created');
    expect(made.before).toBeNull();
    expect(made.after).toMatchObject({ metadata: { title: 'one' } });
    expect(made.content.every((line) => line.kind === 'added')).toBe(true);
  });
});

describe('review marks', { timeout: 120_000 }, () => {
  it('counts a card as reviewed only as it was when reviewed', async () => {
    const { cs, id, keys, changeSets, bobs, steps } = await demo();
    const events: ChangeSetLifecycleEvent[] = [];
    changeSets.subscribe((event) => events.push(event));
    await cs.cards.edit(keys.A, 'First\n');
    await cs.cards.edit(keys.B, 'Other\n');

    await changeSets.markReviewed(id, keys.A, true);

    expect(events.map((event) => event.action)).toEqual(['reviewed']);
    const marked = (await changeSets.changes(id)).cards;
    expect(cardOf(marked, keys.A)).toMatchObject({
      review: 'reviewed',
      reviewed: true,
    });
    expect(cardOf(marked, keys.B)).toMatchObject({
      review: 'not-reviewed',
      reviewed: false,
    });
    expect((await changeSets.get(id)).reviewProgress).toEqual({
      reviewed: 1,
      cards: 2,
    });

    // A changes again: the mark lapses, and its history tells by what
    await cs.cards.edit(keys.A, 'Second\n');
    const second = (await steps())[2].ops[0].id;
    const list = await changeSets.changes(id);
    expect(cardOf(list.cards, keys.A)).toMatchObject({
      review: 'changed-after-review',
      reviewed: false,
    });
    expect(list.counts).toMatchObject({
      reviewed: 0,
      changedAfterReview: 1,
      notReviewed: 1,
    });
    expect((await changeSets.get(id)).reviewProgress.reviewed).toBe(0);
    const { history } = await changeSets.cardDiff(id, keys.A);
    expect(history).toMatchObject([
      { kind: 'op', op: { summary: 'Edit content' } },
      { kind: 'reviewed', by: ann },
      { kind: 'op', op: { op: second } },
      { kind: 'review-lapsed', cause: 'change', op: second },
    ]);

    // Marked again by Bob, then taken back
    const reviewOfA = async () =>
      cardOf((await changeSets.changes(id)).cards, keys.A).review;
    await bobs.markReviewed(id, keys.A, true);
    expect(await reviewOfA()).toBe('reviewed');
    await bobs.markReviewed(id, keys.A, false);
    expect(await reviewOfA()).toBe('not-reviewed');
    expect(
      (await changeSets.cardDiff(id, keys.A)).history.map(
        (entry) => entry.kind,
      ),
    ).toEqual(['op', 'reviewed', 'op', 'reviewed', 'unreviewed']);

    // Only a changed card can be marked
    await expect(changeSets.markReviewed(id, keys.D, true)).rejects.toThrow(
      CardUnchangedError,
    );
  });

  it('refuses to mark a card that changed after the reviewer saw it', async () => {
    const { cs, id, keys, changeSets, store } = await demo();
    await cs.cards.edit(keys.A, 'Seen\n');
    const seen = cardOf((await changeSets.changes(id)).cards, keys.A);
    // Changed by another writer meanwhile
    await cs.cards.edit(keys.A, 'Not seen\n');

    await expect(
      changeSets.markReviewed(id, keys.A, true, {
        fingerprint: seen.fingerprint,
      }),
    ).rejects.toThrow(ReviewStaleError);
    expect(await store.reviewMarks(id)).toEqual({});

    const now = cardOf((await changeSets.changes(id)).cards, keys.A);
    await changeSets.markReviewed(id, keys.A, true, {
      fingerprint: now.fingerprint,
    });
    expect(cardOf((await changeSets.changes(id)).cards, keys.A).review).toBe(
      'reviewed',
    );
  });

  it('keeps a mark over an update that does not change the card', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await cs.cards.editField(keys.B, OWNER, 'Ann');
    await cs.cards.editField(keys.C, OWNER, 'Ann');
    await changeSets.markReviewed(id, keys.A, true);
    await changeSets.markReviewed(id, keys.B, true);
    await changeSets.markReviewed(id, keys.C, true);
    const before = await changeSets.changes(id);
    await inProject(async (ws) => {
      await ws.cards.edit(keys.D, 'Project\n');
      // The project changes on C only what the changeset leaves as it is
      await ws.cards.edit(keys.C, 'Project\n');
      // The project changes what the changeset changes on B
      await ws.cards.editField(keys.B, OWNER, 'Bob');
    });

    updated(
      await changeSets.update(id, {
        decisions: {
          [`changed-in-project:card:${keys.B}:field:${OWNER}`]: 'apply',
        },
      }),
    );

    const after = await changeSets.changes(id);
    expect(after.head).not.toBe(before.head);
    const a = cardOf(after.cards, keys.A);
    expect(a.review).toBe('reviewed');
    expect(a.fingerprint).toBe(cardOf(before.cards, keys.A).fingerprint);
    expect(cardOf(after.cards, keys.C)).toMatchObject({
      review: 'reviewed',
      fingerprint: cardOf(before.cards, keys.C).fingerprint,
    });
    // B's change is another one now: from Bob to Ann
    expect(cardOf(after.cards, keys.B)).toMatchObject({
      review: 'changed-after-review',
      fields: [{ name: OWNER, before: 'Bob', after: 'Ann' }],
    });
    expect(
      (await changeSets.cardDiff(id, keys.B)).history.at(-1),
    ).toMatchObject({ kind: 'review-lapsed', cause: 'update' });
  });
});

describe('revert', { timeout: 120_000 }, () => {
  it('reverts a card to how it was, whatever the change', async () => {
    const { cs, id, keys, changeSets, base, steps, store } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await cs.cards.editField(keys.A, OWNER, 'Ann');
    await cs.cards.transition(keys.A, 'Start');
    await cs.cards.addLabel(keys.A, 'later');
    await cs.cards.addLink(keys.A, keys.B, RELATES);
    await cs.cards.addAttachment(keys.A, 'a.png', Buffer.from([1, 2]));
    await cs.cards.edit(keys.B, 'Kept\n');
    await changeSets.markReviewed(id, keys.A, true);
    const all = (await steps()).map((step) => step.ops[0].id);
    const events: ChangeSetLifecycleEvent[] = [];
    changeSets.subscribe((event) => events.push(event));

    const plan = await changeSets.revertPlan(id, keys.A);
    expect(plan.drop.map((op) => op.op)).toEqual(all.slice(0, 6));
    expect(plan).toMatchObject({ dependents: [], collateral: [] });

    const result = updated(
      await changeSets.revert(id, keys.A, { planId: plan.planId }),
    );

    expect(result).toMatchObject({
      base,
      replayed: 1,
      skipped: all.slice(0, 6).map((op) => ({ op, why: 'reverted' })),
    });
    const head = await new GitHistory(cs.path).headCommit();
    expect(await treeOf(cs.path, head, `cardRoot/${keys.A}`)).toBe(
      await treeOf(cs.path, base, `cardRoot/${keys.A}`),
    );
    expect((await cs.cards.details(keys.A)).metadata).toMatchObject({
      workflowState: 'Open',
    });
    const list = await changeSets.changes(id);
    expect(list.cards.map((card) => card.key)).toEqual([keys.B]);
    expect((await changeSets.get(id)).base).toBe(base);
    expect(events.map((event) => event.action)).toContain('reverted');
    expect(await store.reviewMarks(id)).toEqual({});
    expect(await store.reviewEvents(id)).toMatchObject([
      { card: keys.A, action: 'reviewed' },
      { card: keys.A, action: 'cleared', by: ann },
    ]);
  });

  it('moves a moved card back', async () => {
    const { cs, id, keys, changeSets, base } = await demo();
    await cs.cards.move(keys.B, keys.C);
    expect((await changeSets.changes(id)).cards).toMatchObject([
      {
        key: keys.B,
        kind: 'moved',
        parent: { before: 'root', after: keys.C },
        previousPath: `cardRoot/${keys.B}`,
      },
    ]);
    const { planId } = await changeSets.revertPlan(id, keys.B);

    updated(await changeSets.revert(id, keys.B, { planId }));

    const head = await new GitHistory(cs.path).headCommit();
    expect(await treeOf(cs.path, head, 'cardRoot')).toBe(
      await treeOf(cs.path, base, 'cardRoot'),
    );
    expect((await changeSets.changes(id)).cards).toEqual([]);
  });

  it('shows the cards a revert also undoes', async () => {
    const { cs, id, keys, changeSets, steps } = await demo();
    const [parent] = await cs.cards.create(SINGLE, keys.A);
    const [child] = await cs.cards.create(SINGLE, parent.key);
    await cs.cards.edit(child.key, 'Under the new card\n');
    await cs.cards.edit(keys.B, 'Kept\n');
    const [create, createChild, editChild, editB] = await steps();

    const plan = await changeSets.revertPlan(id, parent.key);

    expect(plan.drop.map((op) => op.op)).toEqual([create.ops[0].id]);
    expect(plan.dependents.map((op) => op.op)).toEqual([
      createChild.ops[0].id,
      editChild.ops[0].id,
    ]);
    expect(plan.collateral).toEqual([child.key]);
    const result = updated(
      await changeSets.revert(id, parent.key, { planId: plan.planId }),
    );
    expect(result.skipped).toEqual([
      { op: create.ops[0].id, why: 'reverted' },
      { op: createChild.ops[0].id, why: 'depends-on', on: create.ops[0].id },
      { op: editChild.ops[0].id, why: 'depends-on', on: create.ops[0].id },
    ]);
    expect(
      (await changeSets.changes(id)).cards.map((card) => card.key),
    ).toEqual([keys.B]);
    const [kept] = await steps();
    expect(kept.ops[0].id).toBe(editB.ops[0].id);
  });

  it('brings back a deleted card and the cards under it', async () => {
    const { cs, id, keys, changeSets, base, store } = await demo();
    await cs.cards.remove(keys.C);
    await changeSets.markReviewed(id, keys.C, true);
    expect((await store.reviewMarks(id))[keys.C].fingerprint).toBe('deleted');

    const plan = await changeSets.revertPlan(id, keys.C);
    expect(plan.collateral).toEqual([keys.D]);
    updated(await changeSets.revert(id, keys.C, { planId: plan.planId }));

    const head = await new GitHistory(cs.path).headCommit();
    expect(await treeOf(cs.path, head, 'cardRoot')).toBe(
      await treeOf(cs.path, base, 'cardRoot'),
    );
    expect((await changeSets.changes(id)).cards).toEqual([]);
    expect(await store.reviewMarks(id)).toEqual({});
  });

  it('tells that a revert of another card lapsed a mark', async () => {
    const { cs, id, keys, changeSets } = await demo();
    // C is edited, then starting B closes C through a hook
    await cs.cards.edit(keys.C, 'Mine\n');
    await cs.cards.transition(keys.B, 'Start');
    await changeSets.markReviewed(id, keys.C, true);
    const plan = await changeSets.revertPlan(id, keys.B);
    expect(plan.collateral).toEqual([keys.C]);

    updated(await changeSets.revert(id, keys.B, { planId: plan.planId }));

    const c = cardOf((await changeSets.changes(id)).cards, keys.C);
    expect(c.review).toBe('changed-after-review');
    expect((await changeSets.cardDiff(id, keys.C)).history.at(-1)).toEqual({
      kind: 'review-lapsed',
      at: expect.any(String),
      cause: 'revert',
    });
  });

  it('refuses to revert a card changed only through another card', async () => {
    const { cs, id, keys, changeSets } = await demo();
    await cs.cards.remove(keys.C);

    await expect(changeSets.revertPlan(id, keys.D)).rejects.toThrow(
      CardRevertError,
    );
    await expect(changeSets.revertPlan(id, keys.D)).rejects.toMatchObject({
      code: 'conflict',
      details: { cardKey: keys.D, via: { card: keys.C } },
    });
    await expect(changeSets.revertPlan(id, keys.B)).rejects.toThrow(
      CardUnchangedError,
    );
  });

  it('stops a revert that a rule refuses now, and skips what it refuses when told', async () => {
    const { cs, id, keys, changeSets, base, steps } = await demo();
    await cs.cards.transition(keys.A, 'Start');
    await cs.cards.transition(keys.D, 'Close');
    const [start, close] = await steps();
    const head = await new GitHistory(cs.path).headCommit();
    const plan = await changeSets.revertPlan(id, keys.A);
    expect(plan.dependents).toEqual([]);

    const result = await changeSets.revert(id, keys.A, {
      planId: plan.planId,
    });

    expect(result.status).toBe('stopped');
    const [question, ...others] = (
      result as Extract<UpdateResult, { status: 'stopped' }>
    ).questions;
    expect(others).toEqual([]);
    expect(question).toMatchObject({
      id: `not-allowed:op:${close.ops[0].id}`,
      reason: 'not-allowed',
      card: keys.D,
      choices: ['skip'],
      canApply: false,
      refusedBy: 'D waits for A',
      details: { transition: { name: 'Close', from: 'Open', to: 'Done' } },
    });
    expect(await new GitHistory(cs.path).headCommit()).toBe(head);

    const done = updated(
      await changeSets.revert(id, keys.A, {
        planId: plan.planId,
        decisions: { [question.id]: 'skip' },
      }),
    );

    expect(done).toMatchObject({
      base,
      replayed: 0,
      skipped: [
        { op: start.ops[0].id, why: 'reverted' },
        { op: close.ops[0].id, why: 'chosen' },
      ],
    });
    expect((await changeSets.changes(id)).cards).toEqual([]);
    expect((await cs.cards.details(keys.D)).metadata?.workflowState).toBe(
      'Open',
    );
  });

  it('keeps the answers of an update that stopped over a revert', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.editField(keys.A, OWNER, 'Ann');
    await cs.cards.edit(keys.B, 'Mine\n');
    await cs.cards.edit(keys.C, 'Reverted\n');
    await inProject(async (ws) => {
      await ws.cards.editField(keys.A, OWNER, 'Bob');
      await ws.cards.edit(keys.B, 'Theirs\n');
    });
    const asked = async (decisions: Record<string, 'apply' | 'skip'> = {}) => {
      const result = await changeSets.update(id, { decisions });
      expect(result.status).toBe('stopped');
      return (
        result as Extract<UpdateResult, { status: 'stopped' }>
      ).questions.map((question) => question.id);
    };
    const [owner, content] = await asked();
    expect(await asked({ [owner]: 'apply' })).toEqual([content]);

    const { planId } = await changeSets.revertPlan(id, keys.C);
    updated(await changeSets.revert(id, keys.C, { planId }));

    // The answer given before the revert holds still
    expect(await asked()).toEqual([content]);
  });

  it('refuses a plan made before a later write', async () => {
    const { cs, id, keys, changeSets } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    const { planId } = await changeSets.revertPlan(id, keys.A);
    await cs.cards.edit(keys.B, 'Later\n');
    const head = await new GitHistory(cs.path).headCommit();

    await expect(changeSets.revert(id, keys.A, { planId })).rejects.toThrow(
      RevertPlanStaleError,
    );
    expect(await new GitHistory(cs.path).headCommit()).toBe(head);
    expect((await changeSets.get(id)).updating).toBe(false);
    // Planned again, it goes
    const again = await changeSets.revertPlan(id, keys.A);
    updated(await changeSets.revert(id, keys.A, { planId: again.planId }));
  });
});
