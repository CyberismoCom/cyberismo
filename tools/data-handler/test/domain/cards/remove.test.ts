// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { simpleGit } from 'simple-git';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Card } from '@cyberismo/model';
import { GitManager } from '../../../src/infra/git/git-manager.js';
import { CardTree } from '../../../src/state/cards/card-tree.js';

import {
  CardNotFoundError,
  ReadOnlyContainerError,
} from '../../../src/shared/exceptions/index.js';
import {
  expectRefused,
  metadataOf,
  projects,
  rootKeys,
  snapshot,
  readOnlyModule,
} from './fixture.js';

const open = projects();

// P(c1, c2), Q, R, Locked. Q links to c1 and R; R links to P and Q.
const spec = {
  linkTypes: [{ name: 'rel' }],
  cards: [
    { title: 'P', children: [{}, {}] },
    {
      links: [
        { linkType: 'rel', to: 1 },
        { linkType: 'rel', to: 4 },
      ],
    },
    {
      links: [
        { linkType: 'rel', to: 0 },
        { linkType: 'rel', to: 3 },
      ],
    },
    { title: 'Locked' },
  ],
  templates: [{ name: 'tpl', cards: [{ title: 'Locked', children: [{}] }] }],
  modules: [readOnlyModule()],
};

describe('cards.remove', () => {
  it('removes the card and its descendants, on disk and in every read', async () => {
    const { ws, path, keys } = await open(spec);
    const [p, c1, c2, q, r] = keys;

    await ws.cards.remove(p);

    expect(existsSync(join(path, 'cardRoot', p))).toBe(false);
    expect([p, c1, c2].map((key) => ws.cards.has(key))).toEqual([
      false,
      false,
      false,
    ]);
    expect(await rootKeys(ws)).toEqual([q, r, keys[5]]);
  });

  it('strips links to removed cards from the survivors and nothing else', async () => {
    const { ws, path, keys } = await open(spec);
    const [p, , , q, r] = keys;
    const untouched = snapshot(path)[join('cardRoot', keys[5], 'index.json')];

    await ws.cards.remove(p);

    expect((await metadataOf(ws, q)).links.map((link) => link.cardKey)).toEqual(
      [r],
    );
    expect((await metadataOf(ws, r)).links.map((link) => link.cardKey)).toEqual(
      [q],
    );
    expect(snapshot(path)[join('cardRoot', keys[5], 'index.json')]).toBe(
      untouched,
    );
  });

  it('removes a template card with its descendants', async () => {
    const { ws, templateKeys } = await open(spec);
    const [parent, child] = templateKeys['test/templates/tpl'];

    await ws.templateCards.remove(parent);

    expect([parent, child].map((key) => ws.cards.has(key))).toEqual([
      false,
      false,
    ]);
  });

  it('removes a card while cards created in the same session exist', async () => {
    const { ws, keys } = await open(spec);
    const [created] = await ws.cards.create('test/templates/tpl');

    await ws.cards.remove(keys[0]);

    expect(ws.cards.has(created.key)).toBe(true);
    expect(ws.cards.has(keys[0])).toBe(false);
  });

  it.each([
    [
      'a missing card',
      'cards' as const,
      () => 'test_zzzzzzzz',
      CardNotFoundError,
    ],
    [
      'a card of an imported template',
      'templateCards' as const,
      (_k: string[], t: Record<string, string[]>) => t['mod/templates/mt'][0],
      ReadOnlyContainerError,
    ],
  ])('refuses to remove %s', async (_name, facade, pick, error) => {
    const { ws, path, keys, templateKeys } = await open(spec);

    await expectRefused(
      path,
      () => ws[facade].remove(pick(keys, templateKeys)),
      error,
    );
  });
  // Removing a card rewrites the links of every card that points at it, in
  // parallel. When one of those writes fails, the removal must not report the
  // failure, and so start the rollback, while another write is still running:
  // that write would land after the rollback had restored the files.
  describe('when a link update fails under autocommit', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('rolls back every link update, including one still running', async () => {
      // Target, then two cards that link to it.
      const { ws, path, keys } = await open(
        {
          git: true,
          linkTypes: [{ name: 'rel' }],
          cards: [
            {},
            { links: [{ linkType: 'rel', to: 0 }] },
            { links: [{ linkType: 'rel', to: 0 }] },
          ],
        },
        { autocommit: true },
      );
      const [target, failing, slow] = keys;
      const slowMetadataPath = join(path, 'cardRoot', slow, 'index.json');
      const committed = await readFile(slowMetadataPath, 'utf-8');

      // Resolves when the rollback has restored the files.
      let rolledBack!: () => void;
      const rollbackDone = new Promise<void>((resolve) => {
        rolledBack = resolve;
      });
      const rollback = GitManager.prototype.rollback;
      vi.spyOn(GitManager.prototype, 'rollback').mockImplementation(
        async function (this: GitManager) {
          await rollback.call(this);
          rolledBack();
        },
      );

      // One card's link update fails; the other's is held back until the
      // rollback has run, or for long enough that a rollback waiting for it
      // would have started by then if it was going to.
      let slowWrite: Promise<void> | undefined;
      const writeMetadata = CardTree.prototype.writeMetadata;
      vi.spyOn(CardTree.prototype, 'writeMetadata').mockImplementation(
        function (this: CardTree, card: Card) {
          if (card.key === failing) {
            return Promise.reject(new Error('disk full'));
          }
          if (card.key === slow) {
            slowWrite = Promise.race([
              rollbackDone,
              new Promise<void>((resolve) => setTimeout(resolve, 500)),
            ]).then(() => writeMetadata.call(this, card));
            return slowWrite;
          }
          return writeMetadata.call(this, card);
        },
      );

      await expect(ws.cards.remove(target)).rejects.toThrow('disk full');
      await slowWrite;

      expect(await readFile(slowMetadataPath, 'utf-8')).toBe(committed);
      expect((await simpleGit(path).status()).isClean()).toBe(true);
    });
  });
});
