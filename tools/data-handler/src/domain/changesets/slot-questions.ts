// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  CardPlace,
  JsonValue,
  SlotId,
  SlotValue,
  StopDetails,
} from '@cyberismo/model';
import type { GitHistory } from '../../infra/git/git-history.js';
import { isExternalItemKey } from '../../shared/utils/card-utils.js';
import { compareText } from '../../shared/utils/common-utils.js';
import { RESOURCE_TYPE_LABELS } from '../resources/changes/resource-mutations.js';
import { overlappingChanges } from './content-overlap.js';
import { shortName } from './describe.js';
import {
  parseCardSlot,
  parseLinkSlot,
  parseResourceSlot,
  parseSettingsSlot,
  parseTemplateSlot,
} from './slot-ids.js';
import { PRESENT, type SlotReader } from './slots.js';

/** What a question about a slot the project changed is worked out from. */
export interface SlotSides {
  /** The slots at the changeset's base, in the changeset and in the project. */
  base: SlotReader;
  mine: SlotReader;
  project: SlotReader;
  history: GitHistory;
  /** A card for the user, such as `card "Title" (KEY)`. */
  cardText(key: string): string;
}

/** How the project changed a slot after the base. */
type Change = 'added' | 'changed' | 'removed';

// One kind of slot: how to read its id, what the stop dialog shows of it
// and what the question says.
interface Family<Parts> {
  parse(slot: SlotId): Parts | undefined;
  details(
    parts: Parts,
    slot: SlotId,
    sides: SlotSides,
  ): StopDetails | Promise<StopDetails>;
  message(parts: Parts, slot: SlotId, change: Change, sides: SlotSides): string;
  /** Cards, other than those the slot names, whose titles it shows. */
  cards?(parts: Parts, slot: SlotId, sides: SlotSides): string[];
}

// A slot of a family, with its parts read from its id.
interface FamilySlot {
  details(sides: SlotSides): StopDetails | Promise<StopDetails>;
  message(change: Change, sides: SlotSides): string;
  cards(sides: SlotSides): string[];
}

// What reads a slot of a family; undefined for a slot of another family.
type Matcher = (slot: SlotId) => FamilySlot | undefined;

// A family as the table holds it: its parts stay inside.
function family<Parts>(spec: Family<Parts>): Matcher {
  return (slot) => {
    const parts = spec.parse(slot);
    return parts === undefined
      ? undefined
      : {
          details: (sides) => spec.details(parts, slot, sides),
          message: (change, sides) => spec.message(parts, slot, change, sides),
          cards: (sides) => spec.cards?.(parts, slot, sides) ?? [],
        };
  };
}

// The parts of a card slot whose part starts with `part`, with the rest.
function cardPart(part: string) {
  return (slot: SlotId) => {
    const card = parseCardSlot(slot);
    return card?.part.startsWith(part)
      ? { key: card.key, name: card.part.slice(part.length) }
      : undefined;
  };
}

// A slot's value at the base, in the changeset and in the project.
function values<T>(
  slot: SlotId,
  sides: SlotSides,
  as: (value: SlotValue) => T,
): { base: T; mine: T; project: T } {
  return {
    base: as(sides.base.value(slot)),
    mine: as(sides.mine.value(slot)),
    project: as(sides.project.value(slot)),
  };
}

const present = (value: SlotValue) => value === PRESENT;
const json = (value: SlotValue): JsonValue =>
  value === null ? null : (JSON.parse(value) as JsonValue);
const raw = (value: SlotValue) => value;

/** A resource for the user, such as `card type "page"`. */
export function resourceText(name: string): string {
  const [, type = '', identifier = name] = name.split('/');
  return `${RESOURCE_TYPE_LABELS[type] ?? 'resource'} "${identifier}"`;
}

// Where a parent slot value `container:parent` puts a card.
function placeOf(value: SlotValue): CardPlace | null {
  if (value === null) {
    return null;
  }
  const at = value.lastIndexOf(':');
  const container = value.slice(0, at);
  const parent = value.slice(at + 1);
  return {
    ...(parent !== 'root' && { card: parent }),
    ...(container !== 'project' && { template: container }),
  };
}

// A place for the user.
function placeText(place: CardPlace | null, sides: SlotSides): string {
  if (!place) {
    return '';
  }
  const where = place.card
    ? `under ${sides.cardText(place.card)}`
    : 'to the root';
  return place.template ? `${where} of ${resourceText(place.template)}` : where;
}

// The parts of a card's content that both sides changed.
async function contentOverlap(
  history: GitHistory,
  oids: { base: SlotValue; mine: SlotValue; project: SlotValue },
) {
  const { base, mine, project } = oids;
  if (base === null || mine === null || project === null) {
    return undefined;
  }
  const text = async (oid: string) =>
    (await history.readBlob(oid)).toString('utf-8');
  return overlappingChanges(
    {
      base: await text(base),
      mine: await text(mine),
      project: await text(project),
    },
    {
      mine: await history.diffHunks(base, mine),
      project: await history.diffHunks(base, project),
    },
  );
}

// The cards under a card that the project added, changed or removed.
function subtreeChanges(key: string, sides: SlotSides) {
  const before = sides.base.subtree(key);
  const after = sides.project.subtree(key);
  const sorted = (keys: string[]) => keys.sort(compareText);
  return {
    added: sorted([...after.keys()].filter((each) => !before.has(each))),
    changed: sorted(
      [...after]
        .filter(
          ([each, print]) => before.has(each) && before.get(each) !== print,
        )
        .map(([each]) => each),
    ),
    removed: sorted([...before.keys()].filter((each) => !after.has(each))),
  };
}

// The slot families, one entry each: card fields, content, labels,
// attachments, parent and subtree; links; resource keys, whole resources
// and template cards; settings. The existence and the state of a card
// are asked about as missing and transitioned, not here.
const FAMILIES: Matcher[] = [
  family({
    parse: cardPart('field:'),
    details: ({ name }, slot, sides) => ({
      field: { name, ...values(slot, sides, json) },
    }),
    message: ({ key, name }, _slot, change, sides) =>
      `The project also ${change === 'changed' ? 'changed' : change === 'added' ? 'set' : 'cleared'} ${shortName(name)} of ${sides.cardText(key)}`,
  }),
  family({
    parse: cardPart('content'),
    details: async (_parts, slot, sides) => {
      const content = await contentOverlap(
        sides.history,
        values(slot, sides, raw),
      );
      return content ? { content } : {};
    },
    message: ({ key }, _slot, _change, sides) =>
      `The project also changed the content of ${sides.cardText(key)}`,
  }),
  family({
    parse: cardPart('label:'),
    details: ({ name }, slot, sides) => ({
      label: { name, ...values(slot, sides, present) },
    }),
    message: ({ key, name }, _slot, change, sides) =>
      change === 'removed'
        ? `The project removed label "${name}" from ${sides.cardText(key)}`
        : `The project also added label "${name}" to ${sides.cardText(key)}`,
  }),
  family({
    parse: cardPart('attachment:'),
    details: ({ name }, slot, sides) => ({
      attachment: { name, ...values(slot, sides, raw) },
    }),
    message: ({ key, name }, _slot, change, sides) =>
      change === 'added'
        ? `The project also added attachment "${name}" to ${sides.cardText(key)}`
        : change === 'removed'
          ? `The project removed attachment "${name}" from ${sides.cardText(key)}`
          : `The project also changed attachment "${name}" of ${sides.cardText(key)}`,
  }),
  family({
    parse: cardPart('parent'),
    details: (_parts, slot, sides) => ({
      parent: values(slot, sides, placeOf),
    }),
    cards: (_parts, slot, sides) =>
      Object.values(values(slot, sides, placeOf)).flatMap((place) =>
        place?.card ? [place.card] : [],
      ),
    message: ({ key }, slot, _change, sides) => {
      const where = placeText(placeOf(sides.project.value(slot)), sides);
      return `The project also moved ${sides.cardText(key)}${where ? ` ${where}` : ''}`;
    },
  }),
  family({
    parse: cardPart('subtree'),
    details: ({ key }, _slot, sides) => ({
      subtree: subtreeChanges(key, sides),
    }),
    message: ({ key }, _slot, _change, sides) =>
      `The project changed ${sides.cardText(key)} or a card under it`,
  }),
  family({
    parse: parseLinkSlot,
    details: (link, slot, sides) => ({
      link: {
        from: link.source,
        linkType: link.linkType,
        to: link.destination,
        ...(link.description !== '' && { description: link.description }),
        ...values(slot, sides, present),
      },
    }),
    message: (link, _slot, change, sides) => {
      const end = (key: string) =>
        isExternalItemKey(key) ? key : sides.cardText(key);
      const what = `the link "${shortName(link.linkType)}" from ${end(link.source)} to ${end(link.destination)}`;
      return change === 'removed'
        ? `The project removed ${what}`
        : `The project also added ${what}`;
    },
  }),
  family({
    parse: parseTemplateSlot,
    details: (name, slot, sides) => ({
      resource: { name, key: 'cards', ...values(slot, sides, raw) },
    }),
    message: (name) =>
      `The project also changed the cards of ${resourceText(name)}`,
  }),
  family({
    parse: parseResourceSlot,
    details: ({ name, key }, slot, sides) => {
      const text = key && [key.key, key.subKey].filter(Boolean).join('/');
      return {
        resource: {
          name,
          ...(text && { key: text }),
          ...values(slot, sides, key && key.key !== 'content' ? json : raw),
        },
      };
    },
    message: ({ name, key }, _slot, change) => {
      const resource = resourceText(name);
      if (!key) {
        return change === 'changed'
          ? `The project also changed ${resource}`
          : `The project ${change === 'added' ? 'also created' : 'deleted'} ${resource}`;
      }
      return key.key === 'content'
        ? `The project also changed the file "${key.subKey ?? ''}" of ${resource}`
        : `The project also changed ${key.subKey ?? key.key} of ${resource}`;
    },
  }),
  family({
    parse: parseSettingsSlot,
    details: (name, slot, sides) => ({
      setting: { name, ...values(slot, sides, json) },
    }),
    message: (name) => `The project also changed the project's ${name}`,
  }),
];

// A slot read by its family.
function familyOf(slot: SlotId): FamilySlot | undefined {
  for (const match of FAMILIES) {
    const found = match(slot);
    if (found) {
      return found;
    }
  }
  return undefined;
}

// How the project changed a slot: from absent, to absent, or else.
function changeOf(slot: SlotId, sides: SlotSides): Change {
  const before = sides.base.value(slot);
  const after = sides.project.value(slot);
  return before === null ? 'added' : after === null ? 'removed' : 'changed';
}

/**
 * What the stop dialog shows of a slot that both the project and the
 * changeset changed: its values on each side, or the lines of content
 * both changed.
 * @param slot The slot.
 * @param sides The slots at the base, in the changeset and in the project.
 */
export async function slotDetails(
  slot: SlotId,
  sides: SlotSides,
): Promise<StopDetails> {
  const found = familyOf(slot);
  return found ? found.details(sides) : {};
}

/**
 * Reads the titles of the cards that a question about a slot shows besides
 * those the slot names, such as the parent a card was moved under.
 * @param slot The slot.
 * @param sides The slots at the base, in the changeset and in the project.
 */
export async function loadSlotTitles(
  slot: SlotId,
  sides: SlotSides,
): Promise<void> {
  const found = familyOf(slot);
  const cards = found?.cards(sides) ?? [];
  if (cards.length > 0) {
    for (const reader of [sides.base, sides.mine, sides.project]) {
      await reader.load([], cards);
    }
  }
}

/**
 * What a question about a slot that both the project and the changeset
 * changed says, in words for the user. Holds no slot ids and no paths.
 * @param slot The slot.
 * @param sides The slots at the base, in the changeset and in the project.
 */
export function slotMessage(slot: SlotId, sides: SlotSides): string {
  const found = familyOf(slot);
  return found
    ? found.message(changeOf(slot, sides), sides)
    : 'The project also changed something this change builds on';
}
