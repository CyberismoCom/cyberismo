// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ActionRequest,
  ActionResult,
  ActorRef,
  AttachmentContent,
  Card,
  CardAttachment,
  CardListContainer,
  CardLocation,
  CardViewResult,
  MetadataContent,
  QueryResult,
  TemplateCardTree,
} from '@cyberismo/model';
import type { Checkout } from '../state/checkout/checkout.js';
import { read, write } from '../infra/tx/rw-lock.js';
import { runAction } from '../domain/actions/index.js';
import { performed, runHooks, type Visited } from '../domain/hooks/index.js';
import type { CommitIdentity } from '../infra/tx/tx-record.js';
import type { ContextOption } from './queries.js';
import { demandOf, requires, type Permits } from './authorization.js';
import { isExternalItemKey } from '../shared/utils/card-utils.js';
import {
  addAttachment,
  removeAttachment,
  renameCardAttachment,
} from '../domain/cards/index.js';
import { removeCard } from '../domain/cards/index.js';
import { importCsv } from '../domain/cards/index.js';
import { addCards, createCard } from '../domain/cards/index.js';
import {
  moveCard,
  rankAfter,
  rankAt,
  rankFirst,
  rebalanceAll,
  rebalanceUnder,
} from '../domain/cards/index.js';
import {
  attachment,
  attachments,
  findCard,
  hasCard,
  labels,
  listCards,
  rootCards,
  templateCardTrees,
  visibleCardTree,
  type CardTreeOptions,
} from '../domain/cards/index.js';
import {
  cardView,
  cardViews,
  performTransition,
} from '../domain/cards/index.js';
import {
  addLabel,
  addLink,
  editCardContent,
  editLink,
  editCardMetadata,
  removeLabel,
  removeLink,
  linkEnds,
  type LinkEnd,
} from '../domain/cards/index.js';

const TEMPLATES: ActionRequest = { action: 'configuration.write' };

// Whether the card `key` is a template card, as far as the card cache knows
// now. A template's cards define every card created from it, so writing one
// changes the project's definition: it needs configuration.write on
// templates instead of cards.write.
function isTemplateCard(checkout: Checkout, key: string | undefined): boolean {
  if (key === undefined) {
    return false;
  }
  const tree = checkout.keyRegistry.ownerOf(key);
  return tree !== undefined && tree.kind !== 'project';
}

// The card a link between `source` and `destination` is stored on: the end
// that is a card, the source when both are; none when neither is.
function linkHolder(source: string, destination: string): string | undefined {
  if (!isExternalItemKey(source)) {
    return source;
  }
  return isExternalItemKey(destination) ? undefined : destination;
}

/**
 * The checks of a call that writes the cards `keysOf` gives from its
 * arguments; only the cards it writes, not those it merely refers to.
 * - `before` resolves the request `requires` checks before the lock:
 *   configuration.write when one of the cards is a template
 *   card, cards.write otherwise. A key no tree holds needs only cards.write
 *   there: another write may be reloading the cards, and a card that does
 *   not exist is the domain's to refuse (CardNotFoundError).
 * - `recheck` goes below `write`: inside the lock, where the cards cannot
 *   change, it checks the same request again, as the cards are now, so a
 *   card that changed between the two checks is refused if its new kind
 *   needs what the permits do not allow.
 */
function writesCards(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  keysOf: (...args: any[]) => (string | undefined)[],
) {
  const needs = (checkout: Checkout, args: unknown[]): ActionRequest =>
    keysOf(...args).some((key) => isTemplateCard(checkout, key))
      ? TEMPLATES
      : { action: 'cards.write' };
  return {
    before(this: { checkout: Checkout }, ...args: unknown[]): ActionRequest {
      return needs(this.checkout, args);
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    recheck<Operation extends (this: object, ...args: any[]) => any>(
      target: Operation,
    ): Operation {
      return function (this: { checkout: Checkout }, ...args: unknown[]) {
        demandOf(this, needs(this.checkout, args));
        return target.apply(this, args);
      } as Operation;
    },
  };
}

// The card its first argument names; for a move or a rank too, as the
// destination and the siblings are in the card's own container.
const card = writesCards((cardKey: string) => [cardKey]);
// The card a link added or removed is stored on.
const linkStore = writesCards((source: string, destination: string) => [
  linkHolder(source, destination),
]);
// The cards a link edit stores the old and the changed link on.
const linkEdit = writesCards(
  (cardKey: string, link?: LinkEnd, changed?: LinkEnd) =>
    [link, changed].map((end) =>
      end ? linkHolder(...linkEnds(cardKey, end)) : cardKey,
    ),
);
// The parent card its second argument names, which cards are created
// under, if any.
const parent = writesCards((_: string, parentCardKey?: string) => [
  parentCardKey,
]);

/**
 * Card operations of one handle. Writes through it are the handle's actor's.
 * Holds no state of its own.
 */
export class Cards {
  /** @internal */
  constructor(
    private readonly checkout: Checkout,
    public readonly actor: ActorRef,
    public readonly identity: CommitIdentity | undefined,
    private readonly permits: Permits,
  ) {}

  /**
   * Moves a card under another card, or to a root, optionally to a position
   * among its new siblings. Moving a card to its own parent only ranks it.
   * @param source Card to move.
   * @param destination New parent card; 'root' for the root of the card's
   *   own container, or 'root:project' / 'root:<template>'.
   * @param index Position among the new siblings; 0 is first. Last when
   *   moved to another parent without one.
   */
  @requires('cards.write', card.before)
  @write()
  @card.recheck
  public async move(
    source: string,
    destination: string,
    index?: number,
  ): Promise<void> {
    const moved = await moveCard(this.checkout, source, destination, index);
    this.checkout.lock.currentTx()!.message ??= moved
      ? `Move card ${source} to ${destination}`
      : `Rank card ${source}`;
  }

  /**
   * Ranks a card right after a sibling.
   * @param cardKey Card to rank.
   * @param afterCardKey Sibling the card goes after.
   */
  @requires('cards.write', card.before)
  @write((cardKey) => `Reorder card ${cardKey}`)
  @card.recheck
  public async rank(cardKey: string, afterCardKey: string): Promise<void> {
    await rankAfter(this.checkout, cardKey, afterCardKey);
  }

  /**
   * Ranks a card first among its siblings.
   * @param cardKey Card to rank.
   */
  @requires('cards.write', card.before)
  @write((cardKey) => `Rank card ${cardKey} first`)
  @card.recheck
  public async rankFirst(cardKey: string): Promise<void> {
    await rankFirst(this.checkout, cardKey);
  }

  /**
   * Ranks a card at a position among its siblings.
   * @param cardKey Card to rank.
   * @param index Position; 0 is first.
   */
  @requires('cards.write', card.before)
  @write((cardKey) => `Reorder card ${cardKey}`)
  @card.recheck
  public async rankAt(cardKey: string, index: number): Promise<void> {
    await rankAt(this.checkout, cardKey, index);
  }

  /**
   * Rebalances the ranks of a card's children.
   * @param parentCardKey Parent card.
   */
  @requires('cards.write', card.before)
  @write((parentCardKey) => `Rebalance children of ${parentCardKey}`)
  @card.recheck
  public async rebalance(parentCardKey: string): Promise<void> {
    await rebalanceUnder(this.checkout, parentCardKey);
  }

  /**
   * Rebalances the ranks of every card in the project and its templates.
   * Rewriting template cards needs configuration.write.
   */
  @requires('configuration.write')
  @write(() => 'Rebalance project')
  public async rebalanceAll(): Promise<void> {
    await rebalanceAll(this.checkout);
  }

  /**
   * Updates card content (index.adoc) with incoming content.
   * @param cardKey The card to update.
   * @param changedContent New content for the card.
   */
  @requires('cards.write', card.before)
  @write((cardKey) => `Edit content of ${cardKey}`)
  @card.recheck
  public async edit(cardKey: string, changedContent: string): Promise<void> {
    await editCardContent(this.checkout, cardKey, changedContent);
  }

  /**
   * Updates card metadata.
   * @param cardKey The card to update.
   * @param changedKey Which metadata property was changed.
   * @param newValue New value for the metadata property.
   */
  @requires('cards.write', card.before)
  @write((cardKey) => `Edit metadata of ${cardKey}`)
  @card.recheck
  public async editField(
    cardKey: string,
    changedKey: string,
    newValue: Exclude<MetadataContent, bigint>,
  ): Promise<void> {
    await editCardMetadata(this.checkout, cardKey, changedKey, newValue);
  }

  /**
   * Transitions a card to a new state, then runs the hooks modules have
   * declared for the transition. The transition is strict; its hooks are
   * lenient.
   * @param cardKey Card to transition.
   * @param transitionName Name of the transition to do.
   */
  @requires('cards.write', card.before)
  @write((cardKey) => `Transition card ${cardKey}`)
  @card.recheck
  public async transition(
    cardKey: string,
    transitionName: string,
  ): Promise<void> {
    await performTransition(this.checkout, cardKey, transitionName);
    await runHooks(this.checkout, {
      kind: 'transition',
      card: cardKey,
      transition: transitionName,
    });
  }

  /**
   * Runs an action's logic programs on a card, in order, as one write: each
   * program is solved, then its effects are checked and applied to cards.
   * Each applied create and transition runs its hooks before the next
   * effect. A hook does not repeat a transition the action already ran, and
   * the action skips a transition a hook already performed; a transition
   * the action repeats itself runs again, with its hooks.
   * @param cardKey Card the action runs on; actionCard/1 in every program.
   * @param programs The action's logic programs, one or more.
   */
  // Its effects change project cards only, whatever card it runs on. The
  // programs are the caller's and see the whole project, and what it
  // creates is returned, so it reads the project too.
  @requires('cards.write')
  @requires('project.read')
  @write((cardKey) => `Run action on ${cardKey}`)
  public async runAction(
    cardKey: string,
    programs: string[],
  ): Promise<ActionResult> {
    const visited: Visited = new Map();
    return runAction(this.checkout, cardKey, programs, {
      afterTrigger: (trigger) => runHooks(this.checkout, trigger, visited),
      performed: (trigger) => performed(visited, trigger),
    });
  }

  /**
   * Removes a card, with its children, from the project or a template.
   * @param cardKey Card to remove.
   */
  @requires('cards.write', card.before)
  @write((cardKey) => `Remove card ${cardKey}`)
  @card.recheck
  public async remove(cardKey: string): Promise<void> {
    await removeCard(this.checkout, cardKey);
  }

  /**
   * Adds a label to a card.
   * @param cardKey Card to label.
   * @param label Label to add.
   */
  @requires('cards.write', card.before)
  @write((cardKey, label) => `Add label ${label} to ${cardKey}`)
  @card.recheck
  public async addLabel(cardKey: string, label: string): Promise<void> {
    await addLabel(this.checkout, cardKey, label);
  }

  /**
   * Removes a label from a card.
   * @param cardKey Card to remove the label from.
   * @param label Label to remove; may be empty if the card has just one.
   */
  @requires('cards.write', card.before)
  @write((cardKey) => `Remove label ${cardKey}`)
  @card.recheck
  public async removeLabel(cardKey: string, label: string): Promise<void> {
    await removeLabel(this.checkout, cardKey, label);
  }

  /**
   * Links two cards, or a card and an external item ("connector:itemKey").
   * @param source Card (or external item) the link starts from.
   * @param destination Card (or external item) the link points to.
   * @param linkType Link type to use.
   * @param linkDescription Optional description of the link.
   * @param direction 'outbound' (card to target) or 'inbound'; outbound by default.
   */
  @requires('cards.write', linkStore.before)
  @write(
    (source, destination, linkType) =>
      `Create ${linkType} link from ${source} to ${destination}`,
  )
  @linkStore.recheck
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
   * Removes a link between two cards, or between a card and an external item.
   * @param source Card (or external item) the link starts from.
   * @param destination Card (or external item) the link points to.
   * @param linkType Link type of the link.
   * @param linkDescription Description of the link, if it has one.
   * @param direction Direction of an external link; auto-detected by default.
   */
  @requires('cards.write', linkStore.before)
  @write((source) => `Remove link ${source}`)
  @linkStore.recheck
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
   * Changes a link of a card: its other end, link type, description or
   * direction.
   * @param cardKey Card whose link is changed.
   * @param link The link as it is.
   * @param changed The link as it is to be.
   */
  @requires('cards.write', linkEdit.before)
  @write((cardKey) => `Edit link of ${cardKey}`)
  @linkEdit.recheck
  public async editLink(
    cardKey: string,
    link: LinkEnd,
    changed: LinkEnd,
  ): Promise<void> {
    await editLink(this.checkout, cardKey, link, changed);
  }

  /**
   * Adds an attachment to a card.
   * @param cardKey Card to attach to.
   * @param attachment Attachment name; its base name names the file.
   * @param buffer Attachment data.
   */
  @requires('cards.write', card.before)
  @write((cardKey, attachment) => `Add attachment ${attachment} to ${cardKey}`)
  @card.recheck
  public async addAttachment(
    cardKey: string,
    attachment: string,
    buffer: Buffer,
  ): Promise<void> {
    await addAttachment(this.checkout, cardKey, attachment, buffer);
  }

  /**
   * Adds several attachments to a card, in order.
   * @param cardKey Card to attach to.
   * @param attachments Attachment names, each with its data; the base name
   *   of a name names its file.
   */
  @requires('cards.write', card.before)
  @write((cardKey) => `Add attachments to ${cardKey}`)
  @card.recheck
  public async addAttachments(
    cardKey: string,
    attachments: { name: string; buffer: Buffer }[],
  ): Promise<void> {
    for (const { name, buffer } of attachments) {
      await addAttachment(this.checkout, cardKey, name, buffer);
    }
  }

  /**
   * Removes an attachment from a card.
   * @param cardKey Card to remove the attachment from.
   * @param attachment File name of the attachment.
   */
  @requires('cards.write', card.before)
  @write((cardKey) => `Remove attachment ${cardKey}`)
  @card.recheck
  public async removeAttachment(
    cardKey: string,
    attachment?: string,
  ): Promise<void> {
    await removeAttachment(this.checkout, cardKey, attachment);
  }

  /**
   * Renames a card's attachment file.
   * @param cardKey Card whose attachment is renamed.
   * @param fileName Current attachment file name.
   * @param newFileName New attachment file name.
   */
  @requires('cards.write', card.before)
  @write((cardKey) => `Rename attachment of ${cardKey}`)
  @card.recheck
  public async renameAttachment(
    cardKey: string,
    fileName: string,
    newFileName: string,
  ): Promise<void> {
    await renameCardAttachment(this.checkout, cardKey, fileName, newFileName);
  }

  /**
   * Creates cards in the project from a template, optionally under a parent
   * card. Returns the template's root cards first, in rank order; the rest
   * follow, grouped by parent key and in rank order within a group, as
   * the creation hooks left them.
   */
  @requires('cards.write', parent.before)
  @write((templateName) => `Create card from template ${templateName}`)
  @parent.recheck
  public async create(
    templateName: string,
    parentCardKey?: string,
  ): Promise<Card[]> {
    return this.createWithHooks(templateName, parentCardKey, new Map());
  }

  /**
   * Creates a card per row of a CSV text (title, template, description,
   * labels and custom field columns), optionally under a parent card.
   * Returns the keys of the cards created.
   */
  @requires('cards.write', parent.before)
  @write(() => 'Import cards from CSV')
  @parent.recheck
  public async importCsv(
    csv: string,
    parentCardKey?: string,
  ): Promise<string[]> {
    const visited: Visited = new Map();
    return importCsv(this.checkout, csv, parentCardKey, (template, parent) =>
      this.createWithHooks(template, parent, visited),
    );
  }

  // Creates cards from a template, then runs their creation hooks (lenient)
  // and gives the cards as the hooks left them.
  private async createWithHooks(
    templateName: string,
    parentCardKey: string | undefined,
    visited: Visited,
  ): Promise<Card[]> {
    const created = await createCard(
      this.checkout,
      templateName,
      parentCardKey,
    );
    await runHooks(
      this.checkout,
      { kind: 'creation', cards: created.map((card) => card.key) },
      visited,
    );
    return created.map((card) => findCard(this.checkout, card.key));
  }

  /** Adds cards of a card type to a template, optionally under a card. */
  @requires('configuration.write')
  @write(
    (cardTypeName, templateName) =>
      `Add cards of type ${cardTypeName} to template ${templateName}`,
  )
  public async addToTemplate(
    cardTypeName: string,
    templateName: string,
    card?: string,
    count?: number,
  ): Promise<string[]> {
    return addCards(this.checkout, cardTypeName, templateName, card, count);
  }

  /** Card keys of the project, the templates or both. */
  @requires('project.read')
  @read
  public async list(cardsFrom?: CardLocation): Promise<CardListContainer[]> {
    return listCards(this.checkout, cardsFrom);
  }

  /** One card, with metadata, content, children and attachments. */
  @requires('project.read')
  @read
  public async details(cardKey: string): Promise<Card> {
    if (!cardKey) {
      throw new Error(`Mandatory parameter 'cardKey' missing`);
    }
    return findCard(this.checkout, cardKey);
  }

  /**
   * The project's card tree as a view shows it: hidden cards, with their
   * descendants, are left out, unless `includeHidden` keeps them marked as
   * hidden. From a hidden start card, nothing in its subtree counts as
   * hidden. The tree query runs in `context`, 'localApp' by default.
   * @throws CardNotFoundError if the project does not hold `cardKey`.
   */
  @requires('project.read')
  @read
  public async tree(
    options: CardTreeOptions & ContextOption = {},
  ): Promise<QueryResult<'tree'>[]> {
    const { context = 'localApp', ...tree } = options;
    return visibleCardTree(this.checkout, context, tree);
  }

  /**
   * A project card as a view shows it: what the card query gives, its fields
   * with whether each can be edited now, the transitions it can make, its
   * place in the tree and attachments, and its content, stored and rendered
   * for the app (see Render.card), unless `content` is false.
   * @param options.context 'localApp' by default.
   * @throws CardNotFoundError if the project does not hold the card.
   */
  @requires('project.read')
  @read
  public async view(
    cardKey: string,
    options: { content?: boolean } & ContextOption = {},
  ): Promise<CardViewResult> {
    const { context = 'localApp', content = true } = options;
    return cardView(this.checkout, cardKey, { context, content });
  }

  /**
   * Views of many cards, as cards.view gives them without content, from one
   * card query, by key. Keys the project does not hold are left out.
   * @param options.context 'localApp' by default.
   */
  @requires('project.read')
  @read
  public async views(
    cardKeys: string[],
    options: ContextOption = {},
  ): Promise<Record<string, CardViewResult>> {
    return cardViews(this.checkout, cardKeys, options.context ?? 'localApp');
  }

  /** Whether the project, or one of its templates, holds the card. Takes no lock. */
  @requires('project.read')
  public has(cardKey: string): boolean {
    return hasCard(this.checkout, cardKey);
  }

  /** The project's root cards. */
  @requires('project.read')
  @read
  public async roots(): Promise<Card[]> {
    return rootCards(this.checkout);
  }

  /** The cards of every template, as hierarchies. */
  @requires('project.read')
  @read
  public async templateCards(): Promise<TemplateCardTree[]> {
    return templateCardTrees(this.checkout);
  }

  /** Attachments of every card in the project and its templates. */
  @requires('project.read')
  @read
  public async attachments(): Promise<CardAttachment[]> {
    return attachments(this.checkout);
  }

  /** The file of one attachment, with its mime type. */
  @requires('project.read')
  @read
  public async attachment(
    cardKey: string,
    filename: string,
  ): Promise<AttachmentContent> {
    return attachment(this.checkout, cardKey, filename);
  }

  /** The labels in use, sorted. */
  @requires('project.read')
  @read
  public async labels(): Promise<string[]> {
    return labels(this.checkout);
  }

  /** The logic program generated for a card. */
  @requires('project.read')
  @read
  public async logicProgram(cardKey: string): Promise<string> {
    return this.checkout.calculationEngine.cardLogicProgram(cardKey);
  }
}
