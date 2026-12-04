// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  JsonValue,
  MetadataContent,
  MutationInput,
  OpArg,
  RecordedOp,
} from '@cyberismo/model';
import type { GitHistory } from '../../infra/git/git-history.js';
import type { Workspace } from '../workspace.js';

// An argument of an op that has not the form its kind gives it: the op was
// changed by hand, or by a newer tool.
function malformed(op: RecordedOp, index: number): Error {
  return new Error(`Op '${op.id}' (${op.kind}) has a bad argument ${index}`);
}

function text(op: RecordedOp, index: number): string {
  const arg = op.args[index];
  if (typeof arg !== 'string') {
    throw malformed(op, index);
  }
  return arg;
}

// A text that the call took as optional: null stood for unset.
function optionalText(op: RecordedOp, index: number): string | undefined {
  const arg = op.args[index];
  return arg === null || arg === undefined ? undefined : text(op, index);
}

function texts(op: RecordedOp, index: number): string[] {
  const arg = op.args[index];
  if (!Array.isArray(arg) || arg.some((item) => typeof item !== 'string')) {
    throw malformed(op, index);
  }
  return arg as string[];
}

function count(op: RecordedOp, index: number): number {
  const arg = op.args[index];
  if (typeof arg !== 'number') {
    throw malformed(op, index);
  }
  return arg;
}

function direction(
  op: RecordedOp,
  index: number,
): 'outbound' | 'inbound' | undefined {
  const arg = optionalText(op, index);
  if (arg !== undefined && arg !== 'outbound' && arg !== 'inbound') {
    throw malformed(op, index);
  }
  return arg;
}

// Whether an argument is a recorded unset value.
function isUnset(arg: OpArg | undefined): boolean {
  return (
    typeof arg === 'object' &&
    arg !== null &&
    !Array.isArray(arg) &&
    Object.keys(arg).length === 1 &&
    (arg as { $unset?: JsonValue }).$unset === true
  );
}

// The bytes of a recorded attachment.
async function blob(
  op: RecordedOp,
  index: number,
  history: GitHistory,
): Promise<Buffer> {
  const arg = op.args[index];
  const oid =
    typeof arg === 'object' && arg !== null && '$blob' in arg
      ? arg.$blob
      : undefined;
  if (typeof oid !== 'string') {
    throw malformed(op, index);
  }
  return history.readBlob(oid);
}

/**
 * Makes an op again: calls the public write method that recorded it, with
 * its recorded arguments brought back to what the method takes. The method
 * runs its guards, hooks, actions, validation and cascades against the
 * project as it is now. Run it inside the write of the op's step.
 * @param ws Handle over the changeset's checkout, as the op's actor.
 * @param op The op.
 * @param history Git history of the checkout, which holds the bytes of
 *   recorded attachments.
 * @returns what the method returned.
 * @throws what the method throws; an Error for an op of a kind that is
 *   never made again, or with arguments of the wrong form.
 */
export async function dispatch(
  ws: Workspace,
  op: RecordedOp,
  history: GitHistory,
): Promise<unknown> {
  const { cards } = ws;
  switch (op.kind) {
    case 'cards.move':
      return cards.move(text(op, 0), text(op, 1));
    case 'cards.rankAfter':
      return cards.rank(text(op, 0), text(op, 1));
    case 'cards.rankFirst':
      return cards.rankFirst(text(op, 0));
    case 'cards.rebalance':
      return cards.rebalance(text(op, 0));
    case 'cards.rebalanceAll':
      return cards.rebalanceAll();
    case 'cards.edit':
      return cards.edit(text(op, 0), text(op, 1));
    case 'cards.editField': {
      const value = op.args[2];
      return cards.editField(
        text(op, 0),
        text(op, 1),
        isUnset(value)
          ? undefined
          : (value as Exclude<MetadataContent, bigint>),
      );
    }
    case 'cards.transition':
      return cards.transition(text(op, 0), text(op, 1));
    case 'cards.runAction':
      return cards.runAction(text(op, 0), texts(op, 1));
    case 'cards.remove':
      return cards.remove(text(op, 0));
    case 'cards.addLabel':
      return cards.addLabel(text(op, 0), text(op, 1));
    case 'cards.removeLabel':
      return cards.removeLabel(text(op, 0), text(op, 1));
    case 'cards.addLink':
      return cards.addLink(
        text(op, 0),
        text(op, 1),
        text(op, 2),
        optionalText(op, 3),
        direction(op, 4),
      );
    case 'cards.removeLink':
      return cards.removeLink(
        text(op, 0),
        text(op, 1),
        optionalText(op, 2),
        optionalText(op, 3),
        direction(op, 4),
      );
    case 'cards.addAttachment':
      return cards.addAttachment(
        text(op, 0),
        text(op, 1),
        await blob(op, 2, history),
      );
    case 'cards.removeAttachment':
      return cards.removeAttachment(text(op, 0), optionalText(op, 1));
    case 'cards.renameAttachment':
      return cards.renameAttachment(text(op, 0), text(op, 1), text(op, 2));
    case 'cards.create':
      return cards.create(text(op, 0), optionalText(op, 1));
    case 'cards.importCsv':
      return cards.importCsv(text(op, 0), optionalText(op, 1));
    case 'cards.addToTemplate':
      return cards.addToTemplate(
        text(op, 0),
        text(op, 1),
        optionalText(op, 2),
        count(op, 3),
      );
    case 'changes.apply':
      return ws.changes.apply(op.args[0] as unknown as MutationInput);
    case 'settings.setName':
      return ws.settings.setName(text(op, 0));
    case 'settings.setDescription':
      return ws.settings.setDescription(text(op, 0));
    case 'settings.setCategory':
      return ws.settings.setCategory(text(op, 0));
    case 'clean.run':
      return ws.clean.run(false, optionalText(op, 0));
    case 'system.migrate':
      throw new Error('A migration is made by a rebuild, never made again');
    default: {
      const kind: never = op.kind;
      throw new Error(`Unknown op kind '${kind}'`);
    }
  }
}
