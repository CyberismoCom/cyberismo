// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cp, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Card, KeyTapeEntry } from '@cyberismo/model';
import type { Workspace } from '../../../src/api/workspace.js';
import { DuplicateCardKeyError } from '../../../src/shared/exceptions/index.js';
import {
  CardKeyRegistry,
  KeyTape,
} from '../../../src/state/cards/card-keys.js';
import { checkoutOf } from '../../../src/state/checkout/internal.js';
import { openTestWorkspace } from '../../helpers/open-test-workspace.js';

const fixture = join(
  import.meta.dirname,
  '../../test-data/valid/decision-records',
);
const SIMPLE_PAGE = 'decision/templates/simplepage';
const SIMPLE_PAGE_TYPE = 'decision/cardTypes/simplepage';

// Template card key of each created card, by card key.
function byTemplateCard(cards: Card[]): Record<string, string> {
  return Object.fromEntries(
    cards.map((card) => [card.metadata?.templateCardKey ?? '', card.key]),
  );
}

describe('key tape', () => {
  const keys = () => new CardKeyRegistry(() => 'test');

  it('records every allocation in call order', async () => {
    const registry = keys();
    const { result, tape, unused, fresh } = await KeyTape.scope(
      { record: true },
      async () => [
        registry.allocate(2, ['tpl_1', 'tpl_2']),
        registry.allocate(1),
      ],
    );
    expect(tape).toEqual([
      { hints: ['tpl_1', 'tpl_2'], keys: result[0] },
      { hints: null, keys: result[1] },
    ]);
    expect(unused).toEqual([]);
    expect(fresh).toEqual([]);
  });

  it('records nothing outside a scope', async () => {
    const registry = keys();
    const { tape } = await KeyTape.scope({ record: true }, async () => []);
    registry.allocate(2);
    expect(tape).toEqual([]);
  });

  it('gives each hint its recorded key, whatever the order', async () => {
    const play: KeyTapeEntry[] = [
      {
        hints: ['tpl_1', 'tpl_2', 'tpl_3'],
        keys: ['test_a', 'test_b', 'test_c'],
      },
    ];
    const { result, unused, fresh } = await KeyTape.scope({ play }, async () =>
      keys().allocate(3, ['tpl_3', 'tpl_1', 'tpl_2']),
    );
    expect(result).toEqual(['test_c', 'test_a', 'test_b']);
    expect(unused).toEqual([]);
    expect(fresh).toEqual([]);
  });

  it('takes each recorded allocation once, in order', async () => {
    const play: KeyTapeEntry[] = [
      { hints: ['tpl_1'], keys: ['test_a'] },
      { hints: null, keys: ['test_b'] },
      { hints: ['tpl_1'], keys: ['test_c'] },
    ];
    const registry = keys();
    const { result } = await KeyTape.scope({ play }, async () => [
      registry.allocate(1, ['tpl_1']),
      registry.allocate(1, ['tpl_1']),
      registry.allocate(1),
    ]);
    expect(result).toEqual([['test_a'], ['test_c'], ['test_b']]);
  });

  it('prefers the same hints to shared ones', async () => {
    const play: KeyTapeEntry[] = [
      { hints: ['tpl_1', 'tpl_2'], keys: ['test_a', 'test_b'] },
      { hints: ['tpl_1'], keys: ['test_c'] },
    ];
    const { result } = await KeyTape.scope({ play }, async () =>
      keys().allocate(1, ['tpl_1']),
    );
    expect(result).toEqual(['test_c']);
  });

  it('plays an allocation without hints by position', async () => {
    const play: KeyTapeEntry[] = [{ hints: null, keys: ['test_a'] }];
    const { result, fresh, tape } = await KeyTape.scope({ play }, async () =>
      keys().allocate(2),
    );
    expect(result[0]).toBe('test_a');
    expect(fresh).toEqual([result[1]]);
    expect(tape).toEqual([{ hints: null, keys: result }]);
  });

  it('lists the keys of template cards removed since as unused', async () => {
    const play: KeyTapeEntry[] = [
      { hints: ['tpl_1', 'tpl_2'], keys: ['test_a', 'test_b'] },
    ];
    const { result, unused } = await KeyTape.scope({ play }, async () =>
      keys().allocate(1, ['tpl_2']),
    );
    expect(result).toEqual(['test_b']);
    expect(unused).toEqual([{ hints: ['tpl_1'], keys: ['test_a'] }]);
  });

  it.each([
    {
      name: 'twice in one allocation',
      play: [{ hints: ['tpl_1', 'tpl_2'], keys: ['test_a', 'test_a'] }],
      before: [],
      hints: ['tpl_1', 'tpl_2'],
    },
    {
      name: 'already handed out',
      play: [
        { hints: ['tpl_1'], keys: ['test_a'] },
        { hints: ['tpl_2'], keys: ['test_a'] },
      ],
      before: [['tpl_1']],
      hints: ['tpl_2'],
    },
  ])('refuses a played key $name', async ({ play, before, hints }) => {
    const registry = keys();
    const replay = KeyTape.scope({ play }, async () => {
      for (const earlier of before) {
        registry.allocate(earlier.length, earlier);
      }
      return registry.allocate(hints.length, hints);
    });
    await expect(replay).rejects.toThrow(DuplicateCardKeyError);
    await expect(replay).rejects.toMatchObject({ cardKeys: ['test_a'] });
  });

  it('allocates nothing when it refuses a played key', async () => {
    const registry = keys();
    const play: KeyTapeEntry[] = [
      { hints: ['tpl_1', 'tpl_2'], keys: ['test_a', 'test_a'] },
      { hints: ['tpl_3'], keys: ['test_a'] },
    ];
    const { result } = await KeyTape.scope({ play }, async () => {
      expect(() => registry.allocate(2, ['tpl_1', 'tpl_2'])).toThrow(
        DuplicateCardKeyError,
      );
      return registry.allocate(1, ['tpl_3']);
    });
    expect(result).toEqual(['test_a']);
  });

  it('plays a key again once the handed out keys are forgotten', async () => {
    const registry = keys();
    const play: KeyTapeEntry[] = [{ hints: ['tpl_1'], keys: ['test_a'] }];
    await KeyTape.scope({ play }, async () => registry.allocate(1, ['tpl_1']));
    registry.forgetAllocated();
    const { result } = await KeyTape.scope({ play }, async () =>
      registry.allocate(1, ['tpl_1']),
    );
    expect(result).toEqual(['test_a']);
  });
});

// Keys of the cards an op creates, recorded on one copy of a project and
// played on another, as a replay does.
describe('key tape on a project', { timeout: 30_000 }, () => {
  let base: string;
  let recorded: Workspace;
  let replayed: Workspace;

  // Opens a fresh copy of the base project.
  async function copy(name: string): Promise<Workspace> {
    const dir = join(base, name);
    await cp(join(base, 'base'), dir, { recursive: true });
    return openTestWorkspace(dir);
  }

  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), 'card-keys-test-')));
    await cp(fixture, join(base, 'base'), { recursive: true });
  });

  afterEach(async () => {
    for (const ws of [recorded, replayed]) {
      if (ws) await checkoutOf(ws).dispose();
    }
    await rm(base, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  });

  it('replays the keys of a create by template card key', async () => {
    recorded = await copy('recorded');
    replayed = await copy('replayed');
    const original = await KeyTape.scope({ record: true }, () =>
      recorded.cards.create(SIMPLE_PAGE),
    );
    expect(original.tape).toHaveLength(1);
    expect(original.tape[0].hints).toHaveLength(3);

    // The same pairs in another order: the keys follow the hints.
    const [entry] = original.tape;
    const play = [
      { hints: [...entry.hints!].reverse(), keys: [...entry.keys].reverse() },
    ];
    const replay = await KeyTape.scope({ play }, () =>
      replayed.cards.create(SIMPLE_PAGE),
    );
    expect(byTemplateCard(replay.result)).toEqual(
      byTemplateCard(original.result),
    );
    expect(replay.unused).toEqual([]);
    expect(replay.fresh).toEqual([]);
  });

  it('gives a fresh key to a template card added since', async () => {
    recorded = await copy('recorded');
    replayed = await copy('replayed');
    const original = await KeyTape.scope({ record: true }, () =>
      recorded.cards.create(SIMPLE_PAGE),
    );
    const [added] = await replayed.cards.addToTemplate(
      SIMPLE_PAGE_TYPE,
      SIMPLE_PAGE,
    );

    const replay = await KeyTape.scope({ play: original.tape }, () =>
      replayed.cards.create(SIMPLE_PAGE),
    );
    const { [added]: addedCopy, ...replayedKeys } = byTemplateCard(
      replay.result,
    );
    expect(replayedKeys).toEqual(byTemplateCard(original.result));
    expect(replay.fresh).toEqual([addedCopy]);
    expect(replay.unused).toEqual([]);
  });

  it("leaves a skipped CSV row's keys unused without shifting later rows", async () => {
    // A second one-card template, the same in both copies.
    const setup = await openTestWorkspace(join(base, 'base'));
    await setup.cards.addToTemplate(
      SIMPLE_PAGE_TYPE,
      'decision/templates/empty',
    );
    await checkoutOf(setup).dispose();
    recorded = await copy('recorded');
    replayed = await copy('replayed');

    const csv = [
      'title,template,description,labels',
      'First,decision/templates/decision,,',
      'Second,decision/templates/empty,,',
      'Third,decision/templates/decision,,',
    ].join('\n');
    const original = await KeyTape.scope({ record: true }, () =>
      recorded.cards.importCsv(csv),
    );
    expect(original.result).toHaveLength(3);

    // The second template no longer has one card, so its row is skipped.
    await replayed.cards.addToTemplate(
      SIMPLE_PAGE_TYPE,
      'decision/templates/empty',
    );
    const replay = await KeyTape.scope({ play: original.tape }, () =>
      replayed.cards.importCsv(csv),
    );
    const [first, second, third] = original.result;
    expect(replay.result).toEqual([first, third]);
    expect(replay.unused).toEqual([original.tape[1]]);
    expect(replay.unused[0].keys).toEqual([second]);
    expect(replay.fresh).toEqual([]);
  });

  it('refuses a planned key that is already owned', async () => {
    recorded = await copy('recorded');
    const play: KeyTapeEntry[] = [
      { hints: ['decision_1'], keys: ['decision_5'] },
    ];
    const replay = KeyTape.scope({ play }, () =>
      recorded.cards.create('decision/templates/decision'),
    );
    await expect(replay).rejects.toThrow(DuplicateCardKeyError);
    await expect(replay).rejects.toMatchObject({ cardKeys: ['decision_5'] });
  });

  it('forgets the keys of a failed write when it reloads', async () => {
    recorded = await copy('recorded');
    const checkout = checkoutOf(recorded);
    const play: KeyTapeEntry[] = [{ hints: ['tpl_1'], keys: ['decision_x'] }];
    const allocate = () =>
      KeyTape.scope({ play }, async () =>
        checkout.allocateCardKeys(1, ['tpl_1']),
      );
    await allocate();
    await expect(allocate()).rejects.toThrow(DuplicateCardKeyError);
    await checkout.reload();
    expect((await allocate()).result).toEqual(['decision_x']);
  });
});
