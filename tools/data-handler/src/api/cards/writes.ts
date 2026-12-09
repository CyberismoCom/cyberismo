// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { MetadataContent } from '@cyberismo/model';
import type { Checkout } from '../../state/checkout/checkout.js';
import { write } from '../../infra/tx/rw-lock.js';
import {
  assertInContainer,
  linkEnds,
  linkHolder,
  type CardContainer,
  type LinkEnd,
} from '../../domain/cards/index.js';

/**
 * The writes by card key that the project's cards (`ws.cards`) and the
 * templates' cards (`ws.templateCards`) both have; `ws.cardsOf` gives the
 * one that holds a card.
 */
export interface CardWrites {
  move(source: string, destination: string, index?: number): Promise<void>;
  rank(cardKey: string, afterCardKey: string): Promise<void>;
  rankFirst(cardKey: string): Promise<void>;
  rankAt(cardKey: string, index: number): Promise<void>;
  rebalance(parentCardKey: string): Promise<void>;
  edit(cardKey: string, changedContent: string): Promise<void>;
  editField(
    cardKey: string,
    changedKey: string,
    newValue: Exclude<MetadataContent, bigint>,
  ): Promise<void>;
  remove(cardKey: string): Promise<void>;
  addLabel(cardKey: string, label: string): Promise<void>;
  removeLabel(cardKey: string, label: string): Promise<void>;
  addLink(
    source: string,
    destination: string,
    linkType: string,
    linkDescription?: string,
    direction?: 'outbound' | 'inbound',
  ): Promise<void>;
  removeLink(
    source: string,
    destination: string,
    linkType?: string,
    linkDescription?: string,
    direction?: 'outbound' | 'inbound',
  ): Promise<void>;
  editLink(cardKey: string, link: LinkEnd, changed: LinkEnd): Promise<void>;
  addAttachment(
    cardKey: string,
    attachment: string,
    buffer: Buffer,
  ): Promise<void>;
  addAttachments(
    cardKey: string,
    attachments: { name: string; buffer: Buffer }[],
  ): Promise<void>;
  removeAttachment(cardKey: string, attachment?: string): Promise<void>;
  renameAttachment(
    cardKey: string,
    fileName: string,
    newFileName: string,
  ): Promise<void>;
}

// The cards a write names, from the arguments it is called with.
type Keys = (string | undefined)[];

// A facade's checkout is private; the decorators reach it as `write` does.
const checkoutOf = (facade: object) =>
  (facade as { checkout: Checkout }).checkout;

/**
 * The `writes` decorator of the card facade for `container`: `write` with a
 * check inside the lock, where the cards cannot change, that every card
 * `keysOf` gives from the call's arguments is in the container. A card that
 * is not is refused with CardNotFoundError, so a facade writes only its own
 * container's cards, whatever its action allows. `keysOf` takes the leading
 * arguments of the operation it decorates, typed as they are.
 */
export function cardWrites(container: CardContainer) {
  return function writes<Head extends unknown[]>(
    keysOf: (...args: Head) => Keys,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    message?: (...args: any[]) => string,
  ) {
    return function <This extends object, Rest extends unknown[], Return>(
      target: (this: This, ...args: [...Head, ...Rest]) => Promise<Return>,
    ) {
      const checked = function (this: This, ...args: [...Head, ...Rest]) {
        // The arguments after `keysOf`'s are not its to read.
        for (const key of keysOf(...(args as unknown as Head))) {
          assertInContainer(checkoutOf(this), key, container);
        }
        return target.apply(this, args);
      };
      type Args = [...Head, ...Rest];
      return message
        ? write<This, Args, Return>(message)(checked)
        : write<This, Args, Return>()(checked);
    };
  };
}

/** No card: a write over a whole container. */
export const noCard = (): Keys => [];

/** The card its first argument names; a move or a rank stays in its container. */
export const theCard = (cardKey: string): Keys => [cardKey];

/**
 * The parent card its second argument names, if any. An empty key is the
 * root, as no key is.
 */
export const theParent = (_: string, parentCardKey?: string): Keys => [
  parentCardKey || undefined,
];

/**
 * The template card its third argument names, that cards are added under.
 * An empty key is the template's root, as no key is.
 */
export const theTemplateParent = (
  _: string,
  __: string,
  card?: string,
): Keys => [card || undefined];

/** The card a link added or removed is stored on. */
export const theLinkHolder = (source: string, destination: string): Keys => [
  linkHolder(source, destination),
];

/** The cards a link edit stores the old and the changed link on. */
export const theLinkHolders = (
  cardKey: string,
  link: LinkEnd,
  changed: LinkEnd,
): Keys => [link, changed].map((end) => linkHolder(...linkEnds(cardKey, end)));
