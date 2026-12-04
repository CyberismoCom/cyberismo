// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import type { RecordedOp } from '@cyberismo/model';
import {
  failureReason,
  missingOf,
  replayNotices,
} from '../../../src/domain/changesets/index.js';
import {
  LogicInternalError,
  LogicInvalidError,
  LogicNonTotalError,
  LogicUnavailableError,
} from '../../../src/infra/logic/logic-backend.js';
import {
  ActionFailedError,
  AttachmentNotFoundError,
  CardNotFoundError,
  DHValidationError,
  ResourceNotFoundError,
} from '../../../src/shared/exceptions/index.js';

// An op that changed A and B, and removed C.
const original: RecordedOp = {
  v: 1,
  id: 'op1',
  kind: 'cards.transition',
  args: ['A', 'Start'],
  cards: ['A'],
  reads: [],
  writes: [],
  creates: [],
  keyTape: [],
  observed: { updated: ['A', 'B'], removed: ['C'] },
};

const none = { fresh: [], unused: [] };

describe('replayNotices', () => {
  it.each([
    ['the same cards', { updated: ['B', 'A'], removed: ['C'] }, []],
    [
      'another card updated',
      { updated: ['A', 'D'], removed: ['C'] },
      ['B', 'D'],
    ],
    ['a card removed no more', { updated: ['A', 'B'], removed: [] }, ['C']],
    [
      'a card updated, not removed',
      { updated: ['A', 'B', 'C'], removed: [] },
      ['C'],
    ],
  ])('compares what the hooks changed: %s', (_, observed, cards) => {
    const notices = replayNotices(original, { ...original, observed }, none);
    expect(notices).toEqual(
      cards.length > 0 ? [{ kind: 'hooks-diverged', opId: 'op1', cards }] : [],
    );
  });

  it('tells which keys the replay made new and which it did not use', () => {
    expect(
      replayNotices(original, original, { fresh: ['N_2'], unused: ['N_1'] }),
    ).toEqual([
      { kind: 'fresh-key', opId: 'op1', cards: ['N_2'] },
      { kind: 'unused-key', opId: 'op1', cards: ['N_1'] },
    ]);
  });
});

describe('failureReason', () => {
  it.each([
    [
      'a refusal of the rules',
      new LogicNonTotalError('no answer'),
      'not-allowed',
    ],
    ['an invalid program', new LogicInvalidError('invalid'), 'not-allowed'],
    [
      'a workflow refusal',
      new DHValidationError('no transition from Done'),
      'not-allowed',
    ],
    ['a missing card', new CardNotFoundError('A'), 'missing'],
    [
      'an action, by its cause',
      new ActionFailedError('failed', 1, undefined, new CardNotFoundError('A')),
      'missing',
    ],
    [
      'a backend that cannot answer',
      new LogicUnavailableError('closed'),
      undefined,
    ],
    [
      'a backend that failed inside',
      new LogicInternalError('broke'),
      undefined,
    ],
    ['any other error', new Error('broke'), undefined],
  ])('classes %s', (_, error, reason) => {
    expect(failureReason(error)).toBe(reason);
  });
});

describe('missingOf', () => {
  it.each([
    ['a card', new CardNotFoundError('A'), { card: 'A' }],
    [
      'an attachment',
      new AttachmentNotFoundError('A', 'image.png'),
      { card: 'A', attachment: 'image.png' },
    ],
    [
      'a resource',
      new ResourceNotFoundError('demo/cardTypes/page'),
      { resource: 'demo/cardTypes/page' },
    ],
    [
      'what the cause of an action did not find',
      new ActionFailedError('failed', 1, undefined, new CardNotFoundError('A')),
      { card: 'A' },
    ],
    [
      'no card for a card error that names none',
      new CardNotFoundError(undefined as unknown as string),
      undefined,
    ],
    ['nothing for another error', new DHValidationError('invalid'), undefined],
  ])('tells %s', (_, error, missing) => {
    expect(missingOf(error)).toEqual(missing);
  });
});
