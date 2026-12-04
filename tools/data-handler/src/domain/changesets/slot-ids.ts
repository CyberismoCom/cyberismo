// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { JsonValue, SlotId } from '@cyberismo/model';

/** The part of a card that a card slot names. */
export type CardPart =
  | 'exists'
  | 'state'
  | 'parent'
  | 'content'
  | 'subtree'
  | `field:${string}`
  | `label:${string}`
  | `attachment:${string}`;

/** Slot of one part of a card: `card:<key>:<part>`. */
export function cardSlot(cardKey: string, part: CardPart): SlotId {
  return `card:${cardKey}:${part}`;
}

/**
 * Slot of one link: `link:<source>|<linkType>|<destination>|<description>`.
 * The link is named in its own direction; an external item at either end
 * is `connector:itemKey`, and the link is stored on the card at the other.
 */
export function linkSlot(
  source: string,
  linkType: string,
  destination: string,
  description: string = '',
): SlotId {
  return `link:${source}|${linkType}|${destination}|${description}`;
}

/** Slot of a template's set of cards: `template:<name>:cards`. */
export function templateCardsSlot(templateName: string): SlotId {
  return `template:${templateName}:cards`;
}

/**
 * Slot of a resource, `resource:<name>`, or of one of its keys,
 * `resource:<name>:<updateKey as canonical JSON>`.
 */
export function resourceSlot(name: string, updateKey?: JsonValue): SlotId {
  return updateKey === undefined
    ? `resource:${name}`
    : `resource:${name}:${canonicalJson(updateKey)}`;
}

/** Slot of a project setting: `settings:<key>`. */
export function settingsSlot(key: string): SlotId {
  return `settings:${key}`;
}

/**
 * JSON with the keys of every object sorted, so equal values give equal
 * text.
 */
export function canonicalJson(value: JsonValue): string {
  return JSON.stringify(value, (_key, item: JsonValue) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
}
