// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from 'node:crypto';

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

/** The key of a settings slot; undefined for another slot. */
export function parseSettingsSlot(slot: SlotId): string | undefined {
  return slot.startsWith('settings:')
    ? slot.slice('settings:'.length)
    : undefined;
}

/** The parts of a card slot: its card, and which part of the card. */
export function parseCardSlot(
  slot: SlotId,
): { key: string; part: CardPart } | undefined {
  if (!slot.startsWith('card:')) {
    return undefined;
  }
  const at = slot.indexOf(':', 'card:'.length);
  return at < 0
    ? undefined
    : {
        key: slot.slice('card:'.length, at),
        part: slot.slice(at + 1) as CardPart,
      };
}

/** The ends, type and description of a link slot. */
export function parseLinkSlot(slot: SlotId):
  | {
      source: string;
      linkType: string;
      destination: string;
      description: string;
    }
  | undefined {
  if (!slot.startsWith('link:')) {
    return undefined;
  }
  const [source, linkType, destination, ...rest] = slot
    .slice('link:'.length)
    .split('|');
  return destination === undefined
    ? undefined
    : { source, linkType, destination, description: rest.join('|') };
}

/** The template of a slot of a template's set of cards. */
export function parseTemplateSlot(slot: SlotId): string | undefined {
  return slot.startsWith('template:') && slot.endsWith(':cards')
    ? slot.slice('template:'.length, -':cards'.length)
    : undefined;
}

/** The resource of a resource slot, and the key of it, if one is named. */
export function parseResourceSlot(
  slot: SlotId,
): { name: string; key?: { key: string; subKey?: string } } | undefined {
  if (!slot.startsWith('resource:')) {
    return undefined;
  }
  const rest = slot.slice('resource:'.length);
  const at = rest.indexOf(':');
  if (at < 0) {
    return { name: rest };
  }
  return { name: rest.slice(0, at), key: JSON.parse(rest.slice(at + 1)) };
}

/**
 * JSON with the keys of every object sorted, so equal values give equal
 * text.
 */
export function canonicalJson(value: unknown): string {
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

/** The SHA-1 of a text, in hex. */
export function sha1(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}
