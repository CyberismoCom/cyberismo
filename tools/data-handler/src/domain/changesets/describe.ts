// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  JsonValue,
  OpArg,
  OpSummary,
  RecordedOp,
  Step,
} from '@cyberismo/model';

// The text of an argument, for the user.
function show(arg: OpArg | undefined): string {
  if (arg === null || arg === undefined) {
    return '';
  }
  if (typeof arg === 'string') {
    return arg;
  }
  if (typeof arg === 'object' && !Array.isArray(arg) && '$blob' in arg) {
    return 'a file';
  }
  return JSON.stringify(arg as JsonValue);
}

// Whether an argument is a recorded unset value.
function isUnset(arg: OpArg | undefined): boolean {
  return (
    typeof arg === 'object' &&
    arg !== null &&
    !Array.isArray(arg) &&
    (arg as { $unset?: JsonValue }).$unset === true
  );
}

/** The last part of a resource name, which the user knows it by. */
export function shortName(name: string): string {
  return name.split('/').pop() ?? name;
}

// What a resource change does.
function changeText(input: OpArg | undefined): string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return 'Change a resource';
  }
  const change = input as {
    kind?: string;
    target?: { prefix?: string; type?: string; identifier?: string };
    newIdentifier?: string;
    updateKey?: { key?: string; subKey?: string };
  };
  const name = change.target?.identifier ?? 'a resource';
  switch (change.kind) {
    case 'create':
      return `Create ${name}`;
    case 'delete':
      return `Delete ${name}`;
    case 'rename':
      return `Rename ${name} to ${change.newIdentifier ?? ''}`;
    case 'edit': {
      const key = change.updateKey?.subKey ?? change.updateKey?.key ?? '';
      return `Change ${key} of ${name}`;
    }
    default:
      return `Change ${name}`;
  }
}

/**
 * What an op does, in words for the user, such as "Set owner to Ann" or
 * "Transition Start". Holds no paths.
 * @param op The op.
 * @param titleOf Title of a card, where known.
 */
export function describeOp(
  op: RecordedOp,
  titleOf: (cardKey: string) => string | undefined = () => undefined,
): string {
  const [a, b, c, d] = op.args;
  const card = (key: OpArg | undefined) => {
    const text = show(key);
    const title = titleOf(text);
    return title ? `${title} (${text})` : text;
  };
  switch (op.kind) {
    case 'cards.move':
      return `Move under ${b === 'root' ? 'the root' : card(b)}`;
    case 'cards.rankAfter':
      return `Rank after ${card(b)}`;
    case 'cards.rankFirst':
      return 'Rank first';
    case 'cards.rebalance':
      return `Rebalance the children of ${card(a)}`;
    case 'cards.rebalanceAll':
      return 'Rebalance every card';
    case 'cards.edit':
      return 'Edit content';
    case 'cards.editField':
      return isUnset(c)
        ? `Clear ${shortName(show(b))}`
        : `Set ${shortName(show(b))} to ${show(c)}`;
    case 'cards.transition':
      return `Transition ${show(b)}`;
    case 'cards.runAction':
      return 'Run an action';
    case 'cards.remove':
      return 'Delete the card';
    case 'cards.addLabel':
      return `Add label ${show(b)}`;
    case 'cards.removeLabel':
      return `Remove label ${show(b)}`;
    case 'cards.addLink':
      return `Link to ${card(b)} as ${shortName(show(c))}`;
    case 'cards.removeLink':
      return `Remove the link to ${card(b)}`;
    case 'cards.addAttachment':
      return `Add attachment ${show(b)}`;
    case 'cards.removeAttachment':
      return b ? `Remove attachment ${show(b)}` : 'Remove attachments';
    case 'cards.renameAttachment':
      return `Rename attachment ${show(b)} to ${show(c)}`;
    case 'cards.create':
      return `Create a card from ${shortName(show(a))}${b ? ` under ${card(b)}` : ''}`;
    case 'cards.importCsv':
      return 'Import cards from CSV';
    case 'cards.addToTemplate':
      return `Add ${show(d) || '1'} card(s) to ${shortName(show(b))}`;
    case 'changes.apply':
      return changeText(a);
    case 'settings.setName':
      return `Set the project name to ${show(a)}`;
    case 'settings.setDescription':
      return 'Set the project description';
    case 'settings.setCategory':
      return `Set the project category to ${show(a)}`;
    case 'clean.run':
      return 'Remove unused resources';
    case 'system.migrate':
      return `Migrate to schema ${show(b)}`;
    default: {
      const kind: never = op.kind;
      return kind;
    }
  }
}

/**
 * An op as the review and the questions show it.
 * @param step The op's step.
 * @param op The op.
 * @param titleOf Title of a card, where known.
 */
export function opSummary(
  step: Step,
  op: RecordedOp,
  titleOf: (cardKey: string) => string | undefined = () => undefined,
): OpSummary {
  const key = op.cards[0] ?? op.creates[0];
  const title = key === undefined ? undefined : titleOf(key);
  return {
    op: op.id,
    step: step.id,
    commit: step.commit,
    kind: op.kind,
    ...(key !== undefined && { card: { key, title: title ?? key } }),
    summary: describeOp(op, titleOf),
    actor: step.actor,
    at: step.at,
  };
}
