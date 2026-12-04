// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { CardChange } from '@cyberismo/model';
import { contentLines } from '../../../src/domain/changesets/card-diff.js';
import {
  changeCounts,
  computeChangeList,
  type ChangeListCore,
} from '../../../src/domain/changesets/change-list.js';
import {
  markFingerprint,
  reviewed,
} from '../../../src/domain/changesets/review.js';
import { GitHistory } from '../../../src/infra/git/git-history.js';
import {
  commitAll,
  git,
  removeTempDirs,
  tempDir,
} from '../../api/changesets/setup.js';

afterEach(removeTempDirs);

const ann = { kind: 'user', id: 'ann', name: 'Ann' } as const;

// The metadata of a card.
function metadata(title: string, fields: Record<string, unknown> = {}) {
  return {
    title,
    cardType: 'demo/cardTypes/page',
    workflowState: 'Open',
    rank: '0|a',
    lastUpdated: '2026-01-01T00:00:00.000Z',
    links: [],
    ...fields,
  };
}

/** A repository with a project's files, committed as it changes. */
async function repository() {
  const path = await tempDir('cyberismo-change-list-');
  await git(path, 'init', '--quiet', '--initial-branch=main');
  const history = new GitHistory(path);
  const write = async (file: string, content: string | Buffer) => {
    await mkdir(dirname(join(path, file)), { recursive: true });
    await writeFile(join(path, file), content);
  };
  await write(
    '.cards/local/cardsConfig.json',
    JSON.stringify({ cardKeyPrefix: 'demo', name: 'Demo' }),
  );
  return {
    path,
    history,
    write,
    card: (folder: string, title: string, fields = {}, content = '') =>
      Promise.all([
        write(`${folder}/index.json`, JSON.stringify(metadata(title, fields))),
        write(`${folder}/index.adoc`, content),
      ]),
    remove: (file: string) =>
      rm(join(path, file), { recursive: true, force: true }),
    move: async (from: string, to: string) => {
      await mkdir(dirname(join(path, to)), { recursive: true });
      await rename(join(path, from), join(path, to));
    },
    commit: async (message: string) => {
      await commitAll(path, message);
      return history.headCommit();
    },
    list: (base: string, head: string): Promise<ChangeListCore> =>
      computeChangeList(history, base, head, [], 'demo'),
  };
}

describe('computeChangeList', { timeout: 30_000 }, () => {
  it('leaves out cards where only bookkeeping differs', async () => {
    const repo = await repository();
    await repo.card('cardRoot/demo_1', 'One');
    await repo.card('cardRoot/demo_2', 'Two');
    const base = await repo.commit('Base');
    await repo.card('cardRoot/demo_1', 'One', {
      lastUpdated: '2026-02-02T00:00:00.000Z',
    });
    await repo.card('cardRoot/demo_2', 'Two', { owner: 'Ann' });
    const head = await repo.commit('Head');

    const { cards } = await repo.list(base, head);

    expect(cards.map((card) => card.key)).toEqual(['demo_2']);
    expect(cards[0]).toMatchObject({
      kind: 'modified',
      fields: [{ name: 'owner', before: null, after: 'Ann' }],
      contentChanged: false,
      reordered: false,
    });
  });

  it('lists an attachment renamed within its card', async () => {
    const repo = await repository();
    await repo.card('cardRoot/demo_1', 'One');
    await repo.write('cardRoot/demo_1/a/old.png', Buffer.from([1, 2, 3]));
    const base = await repo.commit('Base');
    await repo.move('cardRoot/demo_1/a/old.png', 'cardRoot/demo_1/a/new.png');
    const head = await repo.commit('Head');

    const { cards } = await repo.list(base, head);

    expect(cards).toMatchObject([
      {
        key: 'demo_1',
        kind: 'modified',
        attachments: { added: ['new.png'], removed: ['old.png'], changed: [] },
      },
    ]);
  });

  it('lists an attachment changed in place', async () => {
    const repo = await repository();
    await repo.card('cardRoot/demo_1', 'One');
    await repo.write('cardRoot/demo_1/a/image.png', Buffer.from([1, 2, 3]));
    const base = await repo.commit('Base');
    await repo.write('cardRoot/demo_1/a/image.png', Buffer.from([4, 5, 6]));
    const head = await repo.commit('Head');

    const { cards } = await repo.list(base, head);

    expect(cards).toMatchObject([
      {
        key: 'demo_1',
        kind: 'modified',
        attachments: { added: [], removed: [], changed: ['image.png'] },
      },
    ]);
  });

  it('lists a deleted card and a similar new card as two changes', async () => {
    const repo = await repository();
    const content = 'A long text that both cards have\n'.repeat(20);
    await repo.card('cardRoot/demo_1', 'Same', {}, content);
    const base = await repo.commit('Base');
    await repo.remove('cardRoot/demo_1');
    await repo.card('cardRoot/demo_2', 'Same', {}, content);
    const head = await repo.commit('Head');
    // Git itself pairs the two as a rename
    expect(await repo.history.changedFiles(base, head)).toContainEqual(
      expect.objectContaining({ status: 'R' }),
    );

    const { cards } = await repo.list(base, head);

    expect(cards.map(({ key, kind }) => ({ key, kind }))).toEqual([
      { key: 'demo_1', kind: 'deleted' },
      { key: 'demo_2', kind: 'created' },
    ]);
  });

  it('lists a card moved between a template and the root', async () => {
    const repo = await repository();
    await repo.write(
      '.cards/local/templates/page.json',
      JSON.stringify({ name: 'demo/templates/page' }),
    );
    await repo.card('.cards/local/templates/page/c/demo_1', 'Moved');
    await repo.card('cardRoot/demo_2', 'Stays');
    const base = await repo.commit('Base');
    await repo.move('.cards/local/templates/page/c/demo_1', 'cardRoot/demo_1');
    const head = await repo.commit('Head');

    const { cards, resources } = await repo.list(base, head);

    expect(cards).toEqual([
      expect.objectContaining({
        key: 'demo_1',
        kind: 'moved',
        path: 'cardRoot/demo_1',
        previousPath: '.cards/local/templates/page/c/demo_1',
        parent: { before: 'demo/templates/page', after: 'root' },
        fields: [],
      }),
    ]);
    expect(cards[0].template).toBeUndefined();
    // The template's cards are listed as cards, not as its files
    expect(resources).toEqual([]);
  });

  it('leaves out a card that moved only with a card above it', async () => {
    const repo = await repository();
    await repo.card('cardRoot/demo_1', 'Moves');
    await repo.card('cardRoot/demo_1/c/demo_2', 'Under it');
    await repo.card('cardRoot/demo_1/c/demo_3', 'Edited', {}, 'Old\n');
    await repo.card('cardRoot/demo_4', 'Holder');
    const base = await repo.commit('Base');
    await repo.write('cardRoot/demo_1/c/demo_3/index.adoc', 'New\n');
    const edited = await repo.commit('Edit');
    await repo.move('cardRoot/demo_1', 'cardRoot/demo_4/c/demo_1');
    const head = await repo.commit('Move');

    const { cards } = await repo.list(base, head);

    expect(cards.map(({ key, kind }) => ({ key, kind }))).toEqual([
      { key: 'demo_1', kind: 'moved' },
      { key: 'demo_3', kind: 'modified' },
    ]);
    // The edited card is the same change wherever it is
    const [before] = (await repo.list(base, edited)).cards;
    expect(cards[1]).toMatchObject({
      path: 'cardRoot/demo_4/c/demo_1/c/demo_3',
      previousPath: 'cardRoot/demo_1/c/demo_3',
      fingerprint: before.fingerprint,
    });
  });

  it('lists changed resources and settings apart from the cards', async () => {
    const repo = await repository();
    await repo.write('.cards/local/fieldTypes/owner.json', '{"a":1}');
    await repo.card('cardRoot/demo_1', 'One');
    const base = await repo.commit('Base');
    await repo.write(
      '.cards/local/cardsConfig.json',
      '{"cardKeyPrefix":"demo","name":"New"}',
    );
    await repo.write('.cards/local/fieldTypes/owner.json', '{"a":2}');
    await repo.write('.cards/local/fieldTypes/note.json', '{"b":1}');
    const head = await repo.commit('Head');

    const list = await repo.list(base, head);

    expect(list.settingsChanged).toBe(true);
    expect(list.resources).toEqual([
      {
        path: '.cards/local/fieldTypes/note.json',
        status: 'A',
        name: 'demo/fieldTypes/note',
      },
      {
        path: '.cards/local/fieldTypes/owner.json',
        status: 'M',
        name: 'demo/fieldTypes/owner',
      },
    ]);
    expect(list.cards).toEqual([]);
  });
});

// Hundreds of card folders in git take longer than the other cases.
describe('computeChangeList at scale', { timeout: 60_000 }, () => {
  it('counts 300 changed cards once, in the order of their paths', async () => {
    const repo = await repository();
    const key = (n: number) => `demo_${String(n).padStart(4, '0')}`;
    for (let n = 0; n < 300; n++) {
      await repo.card(`cardRoot/${key(n)}`, `Card ${n}`, {}, `Text ${n}\n`);
    }
    await repo.card('cardRoot/demo_hold', 'Holder');
    const base = await repo.commit('Base');
    // 0-99 edited, 100-149 moved under the holder, 150-199 deleted, and
    // 100 new cards
    for (let n = 0; n < 100; n++) {
      await repo.write(`cardRoot/${key(n)}/index.adoc`, `Changed ${n}\n`);
    }
    for (let n = 100; n < 150; n++) {
      await repo.move(`cardRoot/${key(n)}`, `cardRoot/demo_hold/c/${key(n)}`);
    }
    for (let n = 150; n < 200; n++) {
      await repo.remove(`cardRoot/${key(n)}`);
    }
    for (let n = 300; n < 400; n++) {
      await repo.card(`cardRoot/${key(n)}`, `Card ${n}`);
    }
    await repo.write('.cards/local/fieldTypes/owner.json', '{}');
    const head = await repo.commit('Head');

    const list = await repo.list(base, head);
    // Every third card is reviewed; every sixth changes after that
    const marks = Object.fromEntries(
      list.cards
        .filter((_, at) => at % 3 === 0)
        .map((card, at) => [
          card.key,
          {
            fingerprint: at % 2 === 0 ? markFingerprint(card) : 'stale',
            at: '2026-01-01T00:00:00.000Z',
            by: ann,
          },
        ]),
    );
    const cards: CardChange[] = list.cards.map((card) =>
      reviewed(card, marks[card.key], false, []),
    );
    const counts = changeCounts(cards, list.resources, list.settingsChanged);

    expect(list.cards).toHaveLength(300);
    const paths = list.cards.map((card) => card.path);
    expect(paths).toEqual([...paths].sort());
    expect(new Set(list.cards.map((card) => card.key)).size).toBe(300);
    const count = (test: (card: CardChange) => boolean) =>
      cards.filter(test).length;
    expect(counts).toEqual({
      cards: 300,
      created: 100,
      modified: 100,
      moved: 50,
      deleted: 50,
      reviewed: 50,
      changedAfterReview: 50,
      notReviewed: 200,
      stateChangedInProject: 0,
      configuration: 1,
    });
    expect(counts.reviewed).toBe(count((card) => card.review === 'reviewed'));
    expect(counts.reviewed).toBe(count((card) => card.reviewed));
    expect(counts.changedAfterReview).toBe(
      count((card) => card.review === 'changed-after-review'),
    );
    expect(
      counts.created + counts.modified + counts.moved + counts.deleted,
    ).toBe(counts.cards);
    expect(
      counts.reviewed + counts.changedAfterReview + counts.notReviewed,
    ).toBe(counts.cards);
    // A card moved under another is listed where it is now
    expect(list.cards.find((card) => card.key === key(100))).toMatchObject({
      kind: 'moved',
      path: `cardRoot/demo_hold/c/${key(100)}`,
      parent: { before: 'root', after: 'demo_hold' },
    });
    // The holder has new children, but is itself unchanged
    expect(list.cards.some((card) => card.key === 'demo_hold')).toBe(false);
  });
});

describe('contentLines', () => {
  it('tells the lines kept, removed and added', async () => {
    const repo = await repository();
    await repo.write('one.txt', 'a\nb\nc\nd\n');
    await repo.write('two.txt', 'a\nB\nc\nd\ne\n');
    await repo.commit('Texts');
    const oid = async (file: string) =>
      (await git(repo.path, 'rev-parse', `HEAD:${file}`)).trim();

    const lines = await contentLines(
      repo.history,
      { oid: await oid('one.txt'), text: 'a\nb\nc\nd\n' },
      { oid: await oid('two.txt'), text: 'a\nB\nc\nd\ne\n' },
    );

    expect(lines).toEqual([
      { kind: 'same', text: 'a', before: 1, after: 1 },
      { kind: 'removed', text: 'b', before: 2 },
      { kind: 'added', text: 'B', after: 2 },
      { kind: 'same', text: 'c', before: 3, after: 3 },
      { kind: 'same', text: 'd', before: 4, after: 4 },
      { kind: 'added', text: 'e', after: 5 },
    ]);
    expect(
      await contentLines(repo.history, undefined, {
        oid: await oid('one.txt'),
        text: 'a\r\nb\r\n',
      }),
    ).toEqual([
      { kind: 'added', text: 'a', after: 1 },
      { kind: 'added', text: 'b', after: 2 },
    ]);
  });
});
