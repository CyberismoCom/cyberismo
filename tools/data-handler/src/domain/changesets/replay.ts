// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Notice, RecordedOp, StopReason } from '@cyberismo/model';
import {
  LogicInvalidError,
  LogicNonTotalError,
} from '../../infra/logic/logic-backend.js';
import {
  ActionFailedError,
  AttachmentNotFoundError,
  CardNotFoundError,
  ContainerMismatchError,
  CycleError,
  DHValidationError,
  DuplicateCardKeyError,
  PermissionDeniedError,
  ReadOnlyContainerError,
  ResourceNotFoundError,
} from '../../shared/exceptions/index.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import type { Missing } from './classify.js';

// Errors a replayed op may fail with that a user can answer by skipping
// the op: the rules, the cards or the keys are not what they were. A logic
// backend that cannot answer, or fails inside, refuses nothing: the rebuild
// fails, so that no op is skipped for it.
const REASONS: [abstract new (...args: never[]) => Error, StopReason][] = [
  [PermissionDeniedError, 'not-allowed'],
  [DHValidationError, 'not-allowed'],
  [ContainerMismatchError, 'not-allowed'],
  [CycleError, 'not-allowed'],
  [ReadOnlyContainerError, 'not-allowed'],
  [LogicInvalidError, 'not-allowed'],
  [LogicNonTotalError, 'not-allowed'],
  [CardNotFoundError, 'missing'],
  [ResourceNotFoundError, 'missing'],
  [AttachmentNotFoundError, 'missing'],
  [DuplicateCardKeyError, 'key-taken'],
];

/**
 * Why an op that a rebuild made again failed, as a question can say it.
 * An action that failed fails for what its cause is.
 * @param error What the op threw.
 * @returns the reason; undefined for a failure that no question covers,
 *   which ends the rebuild.
 */
export function failureReason(error: unknown): StopReason | undefined {
  if (error instanceof ActionFailedError) {
    return failureReason(error.cause);
  }
  return REASONS.find(([type]) => error instanceof type)?.[1];
}

/**
 * What an op that a rebuild made again did not find, from what it threw:
 * a card, an attachment of a card, or a resource.
 * @param error What the op threw.
 * @returns undefined when the error names nothing missing.
 */
export function missingOf(error: unknown): Missing | undefined {
  if (error instanceof ActionFailedError) {
    return missingOf(error.cause);
  }
  if (error instanceof AttachmentNotFoundError) {
    return { card: error.cardKey, attachment: error.fileName };
  }
  if (error instanceof CardNotFoundError) {
    const cardKey = error.details?.cardKey;
    return typeof cardKey === 'string' ? { card: cardKey } : undefined;
  }
  if (error instanceof ResourceNotFoundError) {
    return { resource: error.resourceName };
  }
  return undefined;
}

/**
 * A message without the checkout's folder, which differs between a
 * changeset and its project, and must not be shown.
 * @param message The message.
 * @param basePath Folder of the checkout.
 */
export function withoutPath(message: string, basePath: string): string {
  return message.split(basePath).join('.');
}

/**
 * What the user reads of a failure: the error's message, which domain
 * errors write for the user, without the checkout's folder.
 * @param error What an op threw.
 * @param basePath Folder of the checkout, which the message must not show.
 */
export function failureText(error: unknown, basePath: string): string {
  const cause = error instanceof ActionFailedError ? error.cause : error;
  const message = cause instanceof Error ? cause.message : String(cause);
  return withoutPath(message, basePath);
}

/**
 * The transition a transition op makes, as the checkout has the card and
 * its workflow now: for the question of a refused transition.
 * @returns undefined for another op, or when the card or the transition is
 *   gone.
 */
export function transitionOf(
  checkout: Checkout,
  op: RecordedOp,
): { name: string; from: string; to: string } | undefined {
  if (op.kind !== 'cards.transition') {
    return undefined;
  }
  const [cardKey, name] = op.args;
  if (typeof cardKey !== 'string' || typeof name !== 'string') {
    return undefined;
  }
  try {
    const metadata = checkout.keyRegistry
      .ownerOf(cardKey)
      ?.card(cardKey).metadata;
    if (!metadata) {
      return undefined;
    }
    const cardType = checkout.resources
      .byType(metadata.cardType, 'cardTypes')
      .show();
    const workflow = checkout.resources
      .byType(cardType.workflow, 'workflows')
      .show();
    const to = workflow.transitions.find((each) => each.name === name)?.toState;
    return to === undefined
      ? undefined
      : { name, from: metadata.workflowState, to };
  } catch {
    return undefined;
  }
}

// The items of one list and not the other, each once, sorted.
function difference(a: string[], b: string[]): string[] {
  const inA = new Set(a);
  const inB = new Set(b);
  return [
    ...new Set([
      ...a.filter((item) => !inB.has(item)),
      ...b.filter((item) => !inA.has(item)),
    ]),
  ].sort();
}

/**
 * What an op did differently when it was made again: its hooks or cascades
 * changed other cards, or its key tape did not fit the templates.
 * @param original The op as recorded before.
 * @param replayed The op as the replay recorded it.
 * @param keys The keys the replay made new, and the recorded keys it did
 *   not use.
 */
export function replayNotices(
  original: RecordedOp,
  replayed: RecordedOp,
  keys: { fresh: string[]; unused: string[] },
): Notice[] {
  const notices: Notice[] = [];
  const diverged = [
    ...difference(original.observed.updated, replayed.observed.updated),
    ...difference(original.observed.removed, replayed.observed.removed),
  ];
  if (diverged.length > 0) {
    notices.push({
      kind: 'hooks-diverged',
      opId: original.id,
      cards: [...new Set(diverged)].sort(),
    });
  }
  if (keys.fresh.length > 0) {
    notices.push({ kind: 'fresh-key', opId: original.id, cards: keys.fresh });
  }
  if (keys.unused.length > 0) {
    notices.push({ kind: 'unused-key', opId: original.id, cards: keys.unused });
  }
  return notices;
}
