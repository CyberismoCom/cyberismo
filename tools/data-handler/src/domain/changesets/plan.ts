// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { basename } from 'node:path';

import type {
  JsonValue,
  MetadataContent,
  MutationInput,
  OpArg,
  OpKind,
  SlotId,
} from '@cyberismo/model';
import { GitRepository } from '../../infra/git/git-repository.js';
import { isExternalItemKey } from '../../shared/utils/card-utils.js';
import { parseCsv } from '../../shared/utils/csv.js';
import { resourceNameToString } from '../../shared/utils/resource-utils.js';
import { ROOT } from '../../shared/utils/constants.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import { rankAtNeighbour } from '../cards/move.js';
import { normalizedMutation } from '../resources/changes/resource-mutations.js';
import {
  cardSlot,
  linkSlot,
  resourceSlot,
  settingsSlot,
  templateCardsSlot,
} from './slot-ids.js';

/** What a public write call is recorded as, worked out before it runs. */
export interface OpPlan {
  kind: OpKind;
  /** The arguments, resolved: replaying them does what the call did. */
  args: OpArg[];
  /** Primary cards: the guardrail and revert apply to these. */
  cards: string[];
  /** Slots whose change in the project is a conflict for the op. */
  reads: SlotId[];
  /** Slots the op sets itself. */
  writes: SlotId[];
}

/** What a recorded call did, as far as its op needs it. */
export interface OpOutcome {
  /** What the call returned. */
  result: unknown;
  /** Cards the call changed, its hooks and cascades included. */
  observed: { updated: string[]; removed: string[] };
  /** Card keys the call created. */
  creates: string[];
}

/** How a public write method is recorded. */
export interface OpSpec<Args extends unknown[]> {
  /**
   * Runs inside the write, before the method. Resolves the arguments and
   * names the slots. It throws only what the method would throw itself.
   */
  plan(checkout: Checkout, args: Args): OpPlan | Promise<OpPlan>;
  /**
   * Slots that only the run shows, and what to keep of the result for the
   * review.
   */
  settle?(outcome: OpOutcome): {
    reads?: SlotId[];
    writes?: SlotId[];
    result?: JsonValue;
  };
}

function spec<Args extends unknown[]>(
  plan: OpSpec<Args>['plan'],
  settle?: OpSpec<Args>['settle'],
): OpSpec<Args> {
  return { plan, settle };
}

/** A value as JSON holds it; undefined becomes null. */
export function toJson(value: unknown): JsonValue {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

// The tree that holds a card, if any does.
function treeOf(checkout: Checkout, cardKey: string) {
  return checkout.keyRegistry.ownerOf(cardKey);
}

// Metadata of a card, if the card exists.
function metadataOf(checkout: Checkout, cardKey: string) {
  return treeOf(checkout, cardKey)?.card(cardKey).metadata;
}

// A card and every card under it, parents first.
function subtreeOf(checkout: Checkout, cardKey: string): string[] {
  const tree = treeOf(checkout, cardKey);
  if (!tree) {
    return [];
  }
  const keys = [cardKey];
  for (let index = 0; index < keys.length; index++) {
    keys.push(...tree.childrenOf(keys[index]));
  }
  return keys;
}

// The slots a move to `destination` is based on, besides the card's parent.
function destinationSlots(
  checkout: Checkout,
  source: string,
  destination: string,
): SlotId[] {
  if (destination === ROOT) {
    // The root of the card's own container.
    const tree = treeOf(checkout, source);
    return tree?.kind === 'template' ? [templateCardsSlot(tree.name)] : [];
  }
  if (destination === 'root:project') {
    return [];
  }
  if (destination.startsWith('root:')) {
    return [templateCardsSlot(destination.slice('root:'.length))];
  }
  return [cardSlot(destination, 'exists')];
}

function rankAfterPlan(cardKey: string, afterCardKey: string): OpPlan {
  return {
    kind: 'cards.rankAfter',
    args: [cardKey, afterCardKey],
    cards: [cardKey],
    reads: [
      cardSlot(cardKey, 'parent'),
      cardSlot(afterCardKey, 'exists'),
      cardSlot(afterCardKey, 'parent'),
    ],
    writes: [],
  };
}

function rankFirstPlan(cardKey: string): OpPlan {
  return {
    kind: 'cards.rankFirst',
    args: [cardKey],
    cards: [cardKey],
    reads: [cardSlot(cardKey, 'parent')],
    writes: [],
  };
}

// An op that reads and sets the same slots of one card.
function cardPlan(
  kind: OpKind,
  args: OpArg[],
  cardKey: string,
  slots: SlotId[],
): OpPlan {
  return { kind, args, cards: [cardKey], reads: slots, writes: slots };
}

// A link between a card and a card or an external item: the card that
// stores it, and its slot.
function linkOf(
  source: string,
  destination: string,
  linkType: string,
  description: string,
  direction: 'outbound' | 'inbound' | undefined,
): { card: string; slot: SlotId; other?: string } {
  if (isExternalItemKey(destination)) {
    return (direction ?? 'outbound') === 'outbound'
      ? {
          card: source,
          slot: linkSlot(source, linkType, destination, description),
        }
      : {
          card: source,
          slot: linkSlot(destination, linkType, source, description),
        };
  }
  if (isExternalItemKey(source)) {
    return (direction ?? 'inbound') === 'outbound'
      ? {
          card: destination,
          slot: linkSlot(destination, linkType, source, description),
        }
      : {
          card: destination,
          slot: linkSlot(source, linkType, destination, description),
        };
  }
  return {
    card: source,
    slot: linkSlot(source, linkType, destination, description),
    other: destination,
  };
}

// The direction of an external link, as the link functions settle it.
function externalDirection(
  source: string,
  destination: string,
  direction: 'outbound' | 'inbound' | undefined,
): 'outbound' | 'inbound' | null {
  if (isExternalItemKey(destination) === isExternalItemKey(source)) {
    return null;
  }
  return direction ?? (isExternalItemKey(destination) ? 'outbound' : 'inbound');
}

// The external links a removal takes away: it matches any link type and
// description that it is not given.
function removedExternalLinks(
  checkout: Checkout,
  cardKey: string,
  externalItem: string,
  direction: 'outbound' | 'inbound',
  linkType: string | undefined,
  description: string | undefined,
): SlotId[] {
  const [connector, ...rest] = externalItem.split(':');
  const externalItemKey = rest.join(':');
  return (metadataOf(checkout, cardKey)?.externalLinks ?? [])
    .filter(
      (link) =>
        link.connector === connector &&
        link.externalItemKey === externalItemKey &&
        link.direction === direction &&
        (!linkType || link.linkType === linkType) &&
        (!description || link.linkDescription === description),
    )
    .map((link) =>
      direction === 'outbound'
        ? linkSlot(cardKey, link.linkType, externalItem, link.linkDescription)
        : linkSlot(externalItem, link.linkType, cardKey, link.linkDescription),
    );
}

// The templates that the rows of a CSV text name, each once. A text that
// does not parse names none; the import refuses it.
function csvTemplates(csv: string): string[] {
  try {
    return [
      ...new Set(
        parseCsv(csv)
          .map((row) => row.template)
          .filter((template) => !!template),
      ),
    ];
  } catch {
    return [];
  }
}

function settingPlan(kind: OpKind, key: string, value: string): OpPlan {
  const slot = settingsSlot(key);
  return { kind, args: [value], cards: [], reads: [slot], writes: [slot] };
}

/**
 * How each public write method of the API is recorded, by API class and
 * method. Every op whose primary card exists when it runs also reads that
 * card's `exists` and `state` slots; the recorder adds them.
 */
export const OPS = {
  cards: {
    move: spec<[source: string, destination: string]>(
      (checkout, [source, destination]) => ({
        kind: 'cards.move',
        args: [source, destination],
        cards: [source],
        reads: [
          cardSlot(source, 'parent'),
          ...destinationSlots(checkout, source, destination),
        ],
        writes: [cardSlot(source, 'parent')],
      }),
    ),
    rankAfter: spec<[cardKey: string, afterCardKey: string]>(
      (_checkout, [cardKey, afterCardKey]) =>
        rankAfterPlan(cardKey, afterCardKey),
    ),
    rankFirst: spec<[cardKey: string]>((_checkout, [cardKey]) =>
      rankFirstPlan(cardKey),
    ),
    // Recorded as the rank it resolves to, so a replay keeps the neighbour
    // and not the position.
    rankAt: spec<[cardKey: string, index: number]>(
      (checkout, [cardKey, index]) => {
        const after = rankAtNeighbour(checkout, cardKey, index);
        return after === undefined
          ? rankFirstPlan(cardKey)
          : rankAfterPlan(cardKey, after);
      },
    ),
    rebalance: spec<[parentCardKey: string]>((_checkout, [parentCardKey]) => ({
      kind: 'cards.rebalance',
      args: [parentCardKey],
      cards: [],
      reads: [cardSlot(parentCardKey, 'exists')],
      writes: [],
    })),
    rebalanceAll: spec<[]>(() => ({
      kind: 'cards.rebalanceAll',
      args: [],
      cards: [],
      reads: [],
      writes: [],
    })),
    edit: spec<[cardKey: string, changedContent: string]>(
      (_checkout, [cardKey, content]) =>
        cardPlan('cards.edit', [cardKey, content], cardKey, [
          cardSlot(cardKey, 'content'),
        ]),
    ),
    // An unset value has no JSON form; it is recorded as { $unset: true }.
    editField: spec<
      [
        cardKey: string,
        changedKey: string,
        newValue: Exclude<MetadataContent, bigint>,
      ]
    >((checkout, [cardKey, field, value]) => {
      const slot = cardSlot(cardKey, `field:${field}`);
      const cardType = metadataOf(checkout, cardKey)?.cardType;
      return {
        kind: 'cards.editField',
        args: [
          cardKey,
          field,
          value === undefined ? { $unset: true } : toJson(value),
        ],
        cards: [cardKey],
        reads: [slot, ...(cardType ? [resourceSlot(cardType)] : [])],
        writes: [slot],
      };
    }),
    transition: spec<[cardKey: string, transitionName: string]>(
      (_checkout, [cardKey, transition]) =>
        cardPlan('cards.transition', [cardKey, transition], cardKey, [
          cardSlot(cardKey, 'state'),
        ]),
    ),
    // The cards whose state the action changed are known only once it ran.
    runAction: spec<[cardKey: string, programs: string[]]>(
      (_checkout, [cardKey, programs]) => ({
        kind: 'cards.runAction',
        args: [cardKey, [...programs]],
        cards: [cardKey],
        reads: [],
        writes: [],
      }),
      ({ observed, creates, result }) => {
        const states = observed.updated
          .filter((cardKey) => !creates.includes(cardKey))
          .map((cardKey) => cardSlot(cardKey, 'state'));
        return { reads: states, writes: states, result: toJson(result) };
      },
    ),
    remove: spec<[cardKey: string]>((checkout, [cardKey]) => ({
      kind: 'cards.remove',
      args: [cardKey],
      cards: [cardKey],
      reads: [cardSlot(cardKey, 'subtree')],
      writes: subtreeOf(checkout, cardKey).map((key) =>
        cardSlot(key, 'exists'),
      ),
    })),
    addLabel: spec<[cardKey: string, label: string]>(
      (_checkout, [cardKey, label]) =>
        cardPlan('cards.addLabel', [cardKey, label], cardKey, [
          cardSlot(cardKey, `label:${label}`),
        ]),
    ),
    // A card with one label loses it, whatever label is named.
    removeLabel: spec<[cardKey: string, label: string]>(
      (checkout, [cardKey, label]) => {
        const labels = metadataOf(checkout, cardKey)?.labels ?? [];
        const removed = labels.length === 1 ? labels[0] : label;
        return cardPlan('cards.removeLabel', [cardKey, removed], cardKey, [
          cardSlot(cardKey, `label:${removed}`),
        ]);
      },
    ),
    addLink: spec<
      [
        source: string,
        destination: string,
        linkType: string,
        linkDescription?: string,
        direction?: 'outbound' | 'inbound',
      ]
    >((_checkout, [source, destination, linkType, description, direction]) => {
      const link = linkOf(
        source,
        destination,
        linkType,
        description ?? '',
        direction,
      );
      return {
        kind: 'cards.addLink',
        args: [
          source,
          destination,
          linkType,
          description ?? null,
          direction ?? null,
        ],
        cards: [link.card],
        reads: [
          link.slot,
          ...(link.other ? [cardSlot(link.other, 'exists')] : []),
        ],
        writes: [link.slot],
      };
    }),
    // The direction of an external link is settled now, from the order of
    // the arguments, as the removal does.
    removeLink: spec<
      [
        source: string,
        destination: string,
        linkType?: string,
        linkDescription?: string,
        direction?: 'outbound' | 'inbound',
      ]
    >((checkout, [source, destination, linkType, description, direction]) => {
      const resolved = externalDirection(source, destination, direction);
      const link = linkOf(
        source,
        destination,
        linkType ?? '',
        description ?? '',
        resolved ?? undefined,
      );
      const external = isExternalItemKey(destination) ? destination : source;
      const removed =
        resolved === null
          ? []
          : removedExternalLinks(
              checkout,
              link.card,
              external,
              resolved,
              linkType,
              description,
            );
      const slots = removed.length > 0 ? removed : [link.slot];
      return {
        kind: 'cards.removeLink',
        args: [
          source,
          destination,
          linkType ?? null,
          description ?? null,
          resolved,
        ],
        cards: [link.card],
        reads: [
          ...slots,
          ...(link.other ? [cardSlot(link.other, 'exists')] : []),
        ],
        writes: slots,
      };
    }),
    // The bytes are kept as a git blob, so that the op stays small.
    addAttachment: spec<[cardKey: string, attachment: string, buffer: Buffer]>(
      async (checkout, [cardKey, attachment, buffer]) => {
        const name = basename(attachment);
        const oid = await new GitRepository(checkout.basePath).writeBlob(
          buffer,
        );
        return cardPlan(
          'cards.addAttachment',
          [cardKey, name, { $blob: oid }],
          cardKey,
          [cardSlot(cardKey, `attachment:${name}`)],
        );
      },
    ),
    removeAttachment: spec<[cardKey: string, attachment?: string]>(
      (_checkout, [cardKey, attachment]) =>
        cardPlan(
          'cards.removeAttachment',
          [cardKey, attachment ?? null],
          cardKey,
          attachment ? [cardSlot(cardKey, `attachment:${attachment}`)] : [],
        ),
    ),
    renameAttachment: spec<
      [cardKey: string, fileName: string, newFileName: string]
    >((_checkout, [cardKey, fileName, newFileName]) =>
      cardPlan(
        'cards.renameAttachment',
        [cardKey, fileName, newFileName],
        cardKey,
        [
          cardSlot(cardKey, `attachment:${fileName}`),
          cardSlot(cardKey, `attachment:${newFileName}`),
        ],
      ),
    ),
    // The cards it creates are known only once it ran; the recorder adds
    // their `exists` slots.
    create: spec<[templateName: string, parentCardKey?: string]>(
      (_checkout, [templateName, parentCardKey]) => ({
        kind: 'cards.create',
        args: [templateName, parentCardKey ?? null],
        cards: [],
        reads: [
          ...(parentCardKey ? [cardSlot(parentCardKey, 'exists')] : []),
          templateCardsSlot(templateName),
        ],
        writes: [],
      }),
    ),
    importCsv: spec<[csv: string, parentCardKey?: string]>(
      (_checkout, [csv, parentCardKey]) => ({
        kind: 'cards.importCsv',
        args: [csv, parentCardKey ?? null],
        cards: [],
        reads: [
          ...(parentCardKey ? [cardSlot(parentCardKey, 'exists')] : []),
          ...csvTemplates(csv).map(templateCardsSlot),
        ],
        writes: [],
      }),
    ),
    addToTemplate: spec<
      [
        cardTypeName: string,
        templateName: string,
        card?: string,
        count?: number,
      ]
    >((_checkout, [cardTypeName, templateName, card, count]) => ({
      kind: 'cards.addToTemplate',
      args: [cardTypeName, templateName, card ?? null, count ?? 1],
      cards: [],
      reads: [
        resourceSlot(templateName),
        ...(card ? [cardSlot(card, 'exists')] : []),
      ],
      writes: [],
    })),
  },
  changes: {
    // An edit of 'name' is recorded as the rename it is.
    apply: spec<[input: MutationInput]>((_checkout, [raw]) => {
      const input = normalizedMutation(raw);
      const name = resourceNameToString(input.target);
      const resource = resourceSlot(name);
      let reads: SlotId[];
      let writes: SlotId[];
      switch (input.kind) {
        case 'edit': {
          const key = resourceSlot(name, toJson(input.updateKey));
          reads = [resource, key];
          writes = [key];
          break;
        }
        case 'rename': {
          const renamed = resourceSlot(
            resourceNameToString({
              ...input.target,
              identifier: input.newIdentifier,
            }),
          );
          reads = [resource, renamed];
          writes = [resource, renamed];
          break;
        }
        default:
          reads = [resource];
          writes = [resource];
      }
      return {
        kind: 'changes.apply',
        args: [toJson(input)],
        cards: [],
        reads,
        writes,
      };
    }),
  },
  settings: {
    setName: spec<[name: string]>((_checkout, [name]) =>
      settingPlan('settings.setName', 'name', name),
    ),
    setDescription: spec<[description: string]>((_checkout, [description]) =>
      settingPlan('settings.setDescription', 'description', description),
    ),
    setCategory: spec<[category: string]>((_checkout, [category]) =>
      settingPlan('settings.setCategory', 'category', category),
    ),
  },
  clean: {
    run: spec<[cardType?: string]>((_checkout, [cardType]) => ({
      kind: 'clean.run',
      args: [cardType ?? null],
      cards: [],
      reads: [],
      writes: [],
    })),
  },
} as const;
