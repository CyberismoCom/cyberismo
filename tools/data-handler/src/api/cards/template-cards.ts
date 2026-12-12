// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ActorRef,
  MetadataContent,
  TemplateCardTree,
} from '@cyberismo/model';
import type { Checkout } from '../../state/checkout/checkout.js';
import type { CommitIdentity } from '../../infra/tx/tx-record.js';
import { read } from '../../infra/tx/rw-lock.js';
import { requires, type Permits } from '../authorization.js';
import {
  cardWrites,
  noCard,
  theCard,
  theLinkHolder,
  theLinkHolders,
  theTemplateParent,
  type CardWrites,
} from './writes.js';
import {
  addAttachment,
  addAttachments,
  addCards,
  addLabel,
  addLink,
  editCardContent,
  editCardMetadata,
  editLink,
  moveCard,
  rankAfter,
  rankAt,
  rankFirst,
  rebalanceTemplates,
  rebalanceUnder,
  removeAttachment,
  removeCard,
  removeLabel,
  removeLink,
  renameCardAttachment,
  templateCardTrees,
  type LinkEnd,
} from '../../domain/cards/index.js';

const writes = cardWrites('templates');

/**
 * The cards of the project's templates, as one handle's actor. A template's
 * cards define every card created from it, so each write needs
 * configuration.write; a card that is not a template card is refused with
 * CardNotFoundError. Cards of module templates cannot be written. The
 * templates' card trees are read through `trees`; a single template card is
 * read like any card, through `ws.cards`. Holds no state of its own.
 */
export class TemplateCards implements CardWrites {
  /** @internal */
  constructor(
    private readonly checkout: Checkout,
    public readonly actor: ActorRef,
    public readonly identity: CommitIdentity | undefined,
    private readonly permits: Permits,
  ) {}

  /**
   * Adds cards of a card type to a template, optionally under one of its
   * cards. Returns the keys of the cards added.
   * @param cardTypeName Card type of the cards.
   * @param templateName Template to add them to.
   * @param card Template card to add them under; the template's root when
   *   not given.
   * @param count How many cards to add; one by default.
   */
  @requires('configuration.write')
  @writes(
    theTemplateParent,
    (cardTypeName, templateName) =>
      `Add cards of type ${cardTypeName} to template ${templateName}`,
  )
  public async add(
    cardTypeName: string,
    templateName: string,
    card?: string,
    count?: number,
  ): Promise<string[]> {
    return addCards(this.checkout, cardTypeName, templateName, card, count);
  }

  /**
   * Moves a template card under another card of a template, or to a
   * template's root, optionally to a position among its new siblings.
   * Moving a card to its own parent only ranks it.
   * @param source Card to move.
   * @param destination New parent card; 'root' for the root of the card's
   *   own template, or 'root:<template>'.
   * @param index Position among the new siblings; 0 is first. Last when
   *   moved to another parent without one.
   */
  @requires('configuration.write')
  @writes(theCard)
  public async move(
    source: string,
    destination: string,
    index?: number,
  ): Promise<void> {
    await moveCard(this.checkout, source, destination, index);
  }

  /**
   * Ranks a template card right after a sibling.
   * @param cardKey Card to rank.
   * @param afterCardKey Sibling the card goes after.
   */
  @requires('configuration.write')
  @writes(theCard, (cardKey) => `Reorder card ${cardKey}`)
  public async rank(cardKey: string, afterCardKey: string): Promise<void> {
    await rankAfter(this.checkout, cardKey, afterCardKey);
  }

  /**
   * Ranks a template card first among its siblings.
   * @param cardKey Card to rank.
   */
  @requires('configuration.write')
  @writes(theCard, (cardKey) => `Rank card ${cardKey} first`)
  public async rankFirst(cardKey: string): Promise<void> {
    await rankFirst(this.checkout, cardKey);
  }

  /**
   * Ranks a template card at a position among its siblings.
   * @param cardKey Card to rank.
   * @param index Position; 0 is first.
   */
  @requires('configuration.write')
  @writes(theCard, (cardKey) => `Reorder card ${cardKey}`)
  public async rankAt(cardKey: string, index: number): Promise<void> {
    await rankAt(this.checkout, cardKey, index);
  }

  /**
   * Rebalances the ranks of a template card's children.
   * @param parentCardKey Parent card.
   */
  @requires('configuration.write')
  @writes(theCard, (parentCardKey) => `Rebalance children of ${parentCardKey}`)
  public async rebalance(parentCardKey: string): Promise<void> {
    await rebalanceUnder(this.checkout, parentCardKey);
  }

  /** Rebalances the ranks of the cards of every template of the project. */
  @requires('configuration.write')
  @writes(noCard, () => 'Rebalance templates')
  public async rebalanceAll(): Promise<void> {
    await rebalanceTemplates(this.checkout);
  }

  /**
   * Updates a template card's content (index.adoc).
   * @param cardKey The card to update.
   * @param changedContent New content for the card.
   */
  @requires('configuration.write')
  @writes(theCard, (cardKey) => `Edit content of ${cardKey}`)
  public async edit(cardKey: string, changedContent: string): Promise<void> {
    await editCardContent(this.checkout, cardKey, changedContent);
  }

  /**
   * Updates a template card's metadata.
   * @param cardKey The card to update.
   * @param changedKey Which metadata property was changed.
   * @param newValue New value for the metadata property.
   */
  @requires('configuration.write')
  @writes(theCard, (cardKey) => `Edit metadata of ${cardKey}`)
  public async editField(
    cardKey: string,
    changedKey: string,
    newValue: Exclude<MetadataContent, bigint>,
  ): Promise<void> {
    await editCardMetadata(this.checkout, cardKey, changedKey, newValue);
  }

  /**
   * Removes a template card, with its children.
   * @param cardKey Card to remove.
   */
  @requires('configuration.write')
  @writes(theCard, (cardKey) => `Remove card ${cardKey}`)
  public async remove(cardKey: string): Promise<void> {
    await removeCard(this.checkout, cardKey);
  }

  /**
   * Adds a label to a template card.
   * @param cardKey Card to label.
   * @param label Label to add.
   */
  @requires('configuration.write')
  @writes(theCard, (cardKey, label) => `Add label ${label} to ${cardKey}`)
  public async addLabel(cardKey: string, label: string): Promise<void> {
    await addLabel(this.checkout, cardKey, label);
  }

  /**
   * Removes a label from a template card.
   * @param cardKey Card to remove the label from.
   * @param label Label to remove; may be empty if the card has just one.
   */
  @requires('configuration.write')
  @writes(theCard, (cardKey) => `Remove label ${cardKey}`)
  public async removeLabel(cardKey: string, label: string): Promise<void> {
    await removeLabel(this.checkout, cardKey, label);
  }

  /**
   * Links a template card to a card or an external item, or an external
   * item to a template card; the link is stored on the template card.
   * @param source Card (or external item) the link starts from.
   * @param destination Card (or external item) the link points to.
   * @param linkType Link type to use.
   * @param linkDescription Optional description of the link.
   * @param direction 'outbound' (card to target) or 'inbound'; outbound by default.
   */
  @requires('configuration.write')
  @writes(
    theLinkHolder,
    (source, destination, linkType) =>
      `Create ${linkType} link from ${source} to ${destination}`,
  )
  public async addLink(
    source: string,
    destination: string,
    linkType: string,
    linkDescription?: string,
    direction?: 'outbound' | 'inbound',
  ): Promise<void> {
    await addLink(
      this.checkout,
      source,
      destination,
      linkType,
      linkDescription,
      direction,
    );
  }

  /**
   * Removes a link stored on a template card.
   * @param source Card (or external item) the link starts from.
   * @param destination Card (or external item) the link points to.
   * @param linkType Link type of the link.
   * @param linkDescription Description of the link, if it has one.
   * @param direction Direction of an external link; auto-detected by default.
   */
  @requires('configuration.write')
  @writes(theLinkHolder, (source) => `Remove link ${source}`)
  public async removeLink(
    source: string,
    destination: string,
    linkType?: string,
    linkDescription?: string,
    direction?: 'outbound' | 'inbound',
  ): Promise<void> {
    await removeLink(
      this.checkout,
      source,
      destination,
      linkType,
      linkDescription,
      direction,
    );
  }

  /**
   * Changes a link of a template card: its other end, link type,
   * description or direction. The link must be stored on a template card
   * both as it is and as it is to be.
   * @param cardKey Card whose link is changed.
   * @param link The link as it is.
   * @param changed The link as it is to be.
   */
  @requires('configuration.write')
  @writes(theLinkHolders, (cardKey) => `Edit link of ${cardKey}`)
  public async editLink(
    cardKey: string,
    link: LinkEnd,
    changed: LinkEnd,
  ): Promise<void> {
    await editLink(this.checkout, cardKey, link, changed);
  }

  /**
   * Adds an attachment to a template card.
   * @param cardKey Card to attach to.
   * @param attachment Attachment name; its base name names the file.
   * @param buffer Attachment data.
   */
  @requires('configuration.write')
  @writes(
    theCard,
    (cardKey, attachment) => `Add attachment ${attachment} to ${cardKey}`,
  )
  public async addAttachment(
    cardKey: string,
    attachment: string,
    buffer: Buffer,
  ): Promise<void> {
    await addAttachment(this.checkout, cardKey, attachment, buffer);
  }

  /**
   * Adds several attachments to a template card, in order.
   * @param cardKey Card to attach to.
   * @param attachments Attachment names, each with its data; the base name
   *   of a name names its file.
   */
  @requires('configuration.write')
  @writes(theCard, (cardKey) => `Add attachments to ${cardKey}`)
  public async addAttachments(
    cardKey: string,
    attachments: { name: string; buffer: Buffer }[],
  ): Promise<void> {
    await addAttachments(this.checkout, cardKey, attachments);
  }

  /**
   * Removes an attachment from a template card.
   * @param cardKey Card to remove the attachment from.
   * @param attachment File name of the attachment.
   */
  @requires('configuration.write')
  @writes(theCard, (cardKey) => `Remove attachment ${cardKey}`)
  public async removeAttachment(
    cardKey: string,
    attachment?: string,
  ): Promise<void> {
    await removeAttachment(this.checkout, cardKey, attachment);
  }

  /**
   * Renames a template card's attachment file.
   * @param cardKey Card whose attachment is renamed.
   * @param fileName Current attachment file name.
   * @param newFileName New attachment file name.
   */
  @requires('configuration.write')
  @writes(theCard, (cardKey) => `Rename attachment of ${cardKey}`)
  public async renameAttachment(
    cardKey: string,
    fileName: string,
    newFileName: string,
  ): Promise<void> {
    await renameCardAttachment(this.checkout, cardKey, fileName, newFileName);
  }

  /** The cards of every template, as hierarchies. */
  @requires('project.read')
  @read
  public async trees(): Promise<TemplateCardTree[]> {
    return templateCardTrees(this.checkout);
  }
}
