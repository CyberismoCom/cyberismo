// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  Card,
  CardMetadata,
  CustomField,
  ExternalLink,
  MetadataContent,
} from '@cyberismo/model';
import { Validate } from '../validation/validate.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import { assertAllowed } from './guard.js';
import { isExternalItemKey } from '../../shared/utils/card-utils.js';
import {
  isEmptyFieldValue,
  isPredefinedField,
} from '../../shared/utils/constants.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import { findCard } from './read.js';
import { DHValidationError } from '../../shared/exceptions/index.js';

const logger = getChildLogger({ module: 'edit' });

async function saveCardContent(checkout: Checkout, card: Card): Promise<void> {
  return checkout.treeOf(card.key).writeContent(card);
}

async function saveCardMetadata(checkout: Checkout, card: Card): Promise<void> {
  return checkout.treeOf(card.key).writeMetadata(card);
}

// Validates that card's data is valid.
async function validateCard(checkout: Checkout, card: Card): Promise<string> {
  const validator = Validate.getInstance();
  const invalidCustomData = await validator.validateCustomFields(
    checkout,
    card,
    checkout.allModulePrefixes(),
  );
  const invalidWorkFlow = await validator.validateWorkflowState(checkout, card);

  const invalidLabels = validator.validateCardLabels(card);
  if (
    invalidCustomData.length === 0 &&
    invalidWorkFlow.length === 0 &&
    invalidLabels.length === 0
  ) {
    return '';
  }
  const errors: string[] = [];
  if (invalidCustomData.length > 0) {
    errors.push(invalidCustomData);
  }
  if (invalidWorkFlow.length > 0) {
    errors.push(invalidWorkFlow);
  }
  if (invalidLabels.length > 0) {
    errors.push(invalidLabels);
  }
  return errors.join('\n');
}

/**
 * Update a card's content.
 * @param cardKey card key to update.
 * @param content changed content
 */
export async function updateCardContent(
  checkout: Checkout,
  cardKey: string,
  content: string,
) {
  const card = findCard(checkout, cardKey);
  card.content = content;

  // Both files, deliberately: a content edit is expected to bump
  // 'lastUpdated', and only the metadata write stamps it.
  await saveCardContent(checkout, card);
  await saveCardMetadata(checkout, card);
  await checkout.handleCardChanged(card);
}

/**
 * Updates card metadata's single key.
 * @param cardKey card that is updated.
 * @param changedKey changed metadata key
 * @param newValue changed value for the key
 */
export async function updateCardMetadataKey(
  checkout: Checkout,
  cardKey: string,
  changedKey: string,
  newValue: MetadataContent,
) {
  const card = findCard(checkout, cardKey);
  if (!card.metadata) {
    return;
  }

  // Clearing a custom field removes the key entirely: absent, null and an empty
  // string all mean "no value". Predefined fields keep their stored
  // representation.
  const removeKey =
    isEmptyFieldValue(newValue) && !isPredefinedField(changedKey);
  if (removeKey) {
    if (!(changedKey in card.metadata)) {
      return;
    }
  } else if (card.metadata[changedKey] === newValue) {
    return;
  }

  const cardAsRecord: Record<string, MetadataContent> = card.metadata;
  if (removeKey) {
    delete cardAsRecord[changedKey];
  } else {
    // A predefined field is never removed, so undefined must land as null:
    // an undefined value would be dropped from both the file and the cache.
    cardAsRecord[changedKey] = newValue ?? null;
  }

  const invalidCard =
    checkout.treeOf(cardKey).kind === 'project'
      ? await validateCard(checkout, card)
      : '';
  if (invalidCard.length !== 0) {
    throw new DHValidationError(invalidCard);
  }

  // A metadata write cannot relocate a card, so the card's own facts are all
  // there is to follow up here; moving a card is moveCard's job.
  await saveCardMetadata(checkout, card);
  await checkout.handleCardChanged(card);
}

/**
 * Updates a card's metadata.
 * @param card affected card
 * @param changedMetadata changed content for the card
 */
export async function updateCardMetadata(
  checkout: Checkout,
  card: Card,
  changedMetadata: CardMetadata,
) {
  card.metadata = changedMetadata;
  await saveCardMetadata(checkout, card);
  await checkout.handleCardChanged(card);
}

/**
 * Updates card content (index.adoc) with incoming content.
 * @param cardKey The card to update.
 * @param changedContent New content for the card.
 */
export async function editCardContent(
  checkout: Checkout,
  cardKey: string,
  changedContent: string,
) {
  // A template card has no workflow state, so there is nothing to guard.
  if (checkout.treeOf(cardKey).kind !== 'project') {
    return updateCardContent(checkout, cardKey, changedContent);
  }
  if (findCard(checkout, cardKey)) {
    await assertAllowed(checkout, 'editContent', cardKey);
    await updateCardContent(checkout, cardKey, changedContent);
  }
}

/**
 * Updates card metadata.
 * @param cardKey The card to update
 * @param changedKey Which metadata property was changed
 * @param newValue New value for the metadata property
 */
export async function editCardMetadata(
  checkout: Checkout,
  cardKey: string,
  changedKey: string,
  newValue: MetadataContent,
) {
  if (!changedKey) {
    throw new DHValidationError(`Changed key cannot be empty`);
  }

  const card = findCard(checkout, cardKey);
  assertFieldIsEditable(checkout, card, changedKey, newValue);

  // A template card has no workflow state, so there is nothing to guard.
  if (checkout.treeOf(cardKey).kind !== 'project') {
    return updateCardMetadataKey(checkout, cardKey, changedKey, newValue);
  }

  // check for editing rights
  await assertAllowed(checkout, 'editField', cardKey, changedKey);
  await updateCardMetadataKey(checkout, cardKey, changedKey, newValue);
}

/**
 * Rejects edits to calculated custom fields unless the card type enables
 * override for that field. Applies to project and template cards alike, so
 * that the CLI, MCP and the API agree with what the editors allow.
 * @param card Card being edited.
 * @param fieldName Metadata key being changed.
 * @param newValue Value being written.
 */
function assertFieldIsEditable(
  checkout: Checkout,
  card: Card,
  fieldName: string,
  newValue: MetadataContent,
) {
  // Clearing is always allowed: removing a stored value can only move the
  // card towards validity, and it is the only way out when a card type
  // change has turned an existing value into a validation error.
  if (isEmptyFieldValue(newValue)) {
    return;
  }
  if (!card.metadata?.cardType) {
    return;
  }
  let customField: CustomField | undefined;
  try {
    const cardType = checkout.resources
      .byType(card.metadata.cardType, 'cardTypes')
      .show();
    customField = cardType.customFields.find((f) => f.name === fieldName);
  } catch (error) {
    // Project validation reports a broken card type separately.
    logger.warn(
      error,
      `Could not resolve card type '${card.metadata.cardType}' of card '${card.key}'; skipping the calculated-field edit guard`,
    );
    return;
  }
  if (customField?.isCalculated && !customField.enableOverride) {
    throw new DHValidationError(
      `Cannot edit calculated field '${fieldName}'; the card type does not enable override for it`,
    );
  }
}

/**
 * Creates  a label in the given card
 * @param cardKey The card to which the label is added to
 * @param label The label being added
 */
export async function addLabel(
  checkout: Checkout,
  cardKey: string,
  label: string,
) {
  if (!Validate.isValidLabelName(label)) {
    throw new DHValidationError(`Not a valid label name'`);
  }

  const card = findCard(checkout, cardKey);
  const labels = structuredClone(card.metadata?.labels) ?? [];

  if (labels.includes(label)) {
    throw new DHValidationError('Label already exists');
  }

  labels.push(label);
  return updateCardMetadataKey(checkout, cardKey, 'labels', labels);
}

// removes label from project
export async function removeLabel(
  checkout: Checkout,
  cardKey: string,
  label: string,
) {
  const card = findCard(checkout, cardKey);
  let labels = card.metadata?.labels ?? [];

  if (!label && labels.length !== 1) {
    throw new DHValidationError(
      `No label given and ${labels.length === 0 ? 'there are no labels' : 'there are multiple labels'}`,
    );
  }

  if (labels.length !== 1 && !labels.includes(label)) {
    throw new DHValidationError(
      `Label '${label}' does not exist in card ${cardKey}`,
    );
  }
  // remove all labels if there is only 1, otherwise remove all given labels
  labels =
    labels.length === 1
      ? []
      : labels.filter((labelItem) => labelItem !== label);
  return updateCardMetadataKey(checkout, cardKey, 'labels', labels);
}

/**
 * The ends of a link, as the link functions route it.
 */
export interface LinkEnds {
  /** The card that stores the link. */
  cardKey: string;
  /** The other end: a card key, or an external item as 'connector:itemKey'. */
  other: string;
  /** Direction of a link to an external item; unset between two cards. */
  direction?: 'outbound' | 'inbound';
}

/**
 * Routes a link between two cards, or between a card and an external item.
 * A card-to-card link is stored on its source. A link to an external item
 * is stored on the card; without a direction, the order of the arguments
 * settles it: a card before the item links outbound, after it inbound.
 * @param source Source of the link: a card key or an external item.
 * @param destination Destination of the link: a card key or an external item.
 * @param direction Direction of a link to an external item, if given.
 */
export function linkEnds(
  source: string,
  destination: string,
  direction?: 'outbound' | 'inbound',
): LinkEnds {
  if (isExternalItemKey(destination)) {
    return {
      cardKey: source,
      other: destination,
      direction: direction ?? 'outbound',
    };
  }
  if (isExternalItemKey(source)) {
    return {
      cardKey: destination,
      other: source,
      direction: direction ?? 'inbound',
    };
  }
  return { cardKey: source, other: destination };
}

/**
 * Which external links of a card a removal takes away: those to the item in
 * the direction, of any link type and description that it is not given.
 * @param externalItem The external item, as 'connector:itemKey'.
 * @param direction Direction of the link.
 * @param linkType Link type, if given.
 * @param linkDescription Link description, if given.
 */
export function externalLinkMatcher(
  externalItem: string,
  direction: 'outbound' | 'inbound',
  linkType?: string,
  linkDescription?: string,
): (link: ExternalLink) => boolean {
  const [connector, ...rest] = externalItem.split(':');
  const externalItemKey = rest.join(':');
  return (link) =>
    link.connector === connector &&
    link.externalItemKey === externalItemKey &&
    link.direction === direction &&
    (!linkType || link.linkType === linkType) &&
    (!linkDescription || link.linkDescription === linkDescription);
}

/**
 * Creates a link between two cards, or between a card and an external item.
 * Target can be external using format "connector:itemKey" (e.g., "jira:PROJECT-1032").
 * @param cardKey The card key making the request
 * @param targetKey The target card key or external item (connector:itemKey)
 * @param linkType The type of link to add
 * @param linkDescription Optional description of the link
 * @param direction Direction of the link: 'outbound' (card→target) or 'inbound' (target→card), defaults to 'outbound'
 */
export async function addLink(
  checkout: Checkout,
  source: string,
  destination: string,
  linkType: string,
  linkDescription?: string,
  direction?: 'outbound' | 'inbound',
) {
  if (source === destination) {
    throw new DHValidationError('Cannot link card to itself');
  }

  const isExternalSource = isExternalItemKey(source);
  const isExternalDestination = isExternalItemKey(destination);

  if (isExternalSource && isExternalDestination) {
    throw new DHValidationError(
      'Cannot create link between two external items. One must be a card.',
    );
  }

  const ends = linkEnds(source, destination, direction);
  if (ends.direction) {
    return createExternalLink(
      checkout,
      ends.cardKey,
      ends.other,
      linkType,
      ends.direction,
      linkDescription,
    );
  }

  // For local card-to-card links, source links to destination
  return createLocalLink(
    checkout,
    source,
    destination,
    linkType,
    linkDescription,
  );
}

/**
 * Creates a link between two cards.
 */
async function createLocalLink(
  checkout: Checkout,
  source: string,
  destination: string,
  linkType: string,
  linkDescription?: string,
) {
  const sourceCard = findCard(checkout, source);
  const destinationCard = findCard(checkout, destination);

  const linkTypeObject = getLinkTypeWithValidation(
    checkout,
    linkType,
    linkDescription,
  );

  validateCardTypeForLink(
    checkout,
    sourceCard.metadata!.cardType,
    linkTypeObject,
    'source',
    linkType,
  );
  validateCardTypeForLink(
    checkout,
    destinationCard.metadata!.cardType,
    linkTypeObject,
    'destination',
    linkType,
  );

  const existingLink = sourceCard.metadata?.links.find(
    (l) =>
      l.linkType === linkType &&
      l.cardKey === destination &&
      l.linkDescription === linkDescription,
  );
  if (existingLink) {
    throw new DHValidationError(
      `Link from card '${source}' to card '${destination}' already exists`,
    );
  }

  const links = sourceCard.metadata?.links || [];
  links.push({
    linkType,
    cardKey: destination,
    linkDescription,
  });

  await updateCardMetadataKey(checkout, source, 'links', links);
}

/**
 * Gets the link type object and validates link description is allowed.
 */
export function getLinkTypeWithValidation(
  checkout: Checkout,
  linkType: string,
  linkDescription?: string,
) {
  const linkTypeObject = checkout.resources
    .byType(linkType, 'linkTypes')
    .show();

  if (!linkTypeObject.enableLinkDescription && linkDescription !== undefined) {
    throw new DHValidationError(
      `Link type '${linkType}' does not allow link description`,
    );
  }

  return linkTypeObject;
}

/**
 * Validates that a card type is allowed as source or destination for a link type.
 */
export function validateCardTypeForLink(
  checkout: Checkout,
  cardType: string,
  linkTypeObject: {
    sourceCardTypes: string[];
    destinationCardTypes: string[];
  },
  role: 'source' | 'destination',
  linkType: string,
): void {
  const allowedTypes =
    role === 'source'
      ? linkTypeObject.sourceCardTypes
      : linkTypeObject.destinationCardTypes;

  if (allowedTypes.length > 0 && !allowedTypes.includes(cardType)) {
    throw new DHValidationError(
      `Card type '${cardType}' cannot be used as ${role} with link type '${linkType}'`,
    );
  }
}

/**
 * Creates a link between a card and an external item.
 * @param cardKey The card key that will store the link
 * @param externalItem The external item in format "connector:itemKey"
 * @param linkType The type of link to add
 * @param direction 'outbound' = card links to external, 'inbound' = external links to card
 * @param linkDescription Optional description of the link
 */
async function createExternalLink(
  checkout: Checkout,
  cardKey: string,
  externalItem: string,
  linkType: string,
  direction: 'outbound' | 'inbound',
  linkDescription?: string,
) {
  // Parse connector:itemKey
  const [connector, ...rest] = externalItem.split(':');
  const externalItemKey = rest.join(':');

  if (!connector || !externalItemKey) {
    throw new DHValidationError(
      `Invalid external item format: '${externalItem}'. Expected 'connector:itemKey'.`,
    );
  }

  const card = findCard(checkout, cardKey);
  const linkTypeObject = getLinkTypeWithValidation(
    checkout,
    linkType,
    linkDescription,
  );

  // Validate card type based on direction
  const role = direction === 'outbound' ? 'source' : 'destination';
  validateCardTypeForLink(
    checkout,
    card.metadata!.cardType,
    linkTypeObject,
    role,
    linkType,
  );

  // Validate connector if restrictions are defined
  if (
    linkTypeObject.destinationConnectors &&
    linkTypeObject.destinationConnectors.length > 0 &&
    !linkTypeObject.destinationConnectors.includes(connector)
  ) {
    throw new DHValidationError(
      `Link type '${linkType}' does not support links to connector '${connector}'`,
    );
  }

  // Check for duplicate external link
  const existingLink = card.metadata?.externalLinks?.find(
    (l) =>
      l.linkType === linkType &&
      l.connector === connector &&
      l.externalItemKey === externalItemKey &&
      l.direction === direction &&
      l.linkDescription === linkDescription,
  );
  if (existingLink) {
    throw new DHValidationError(
      `External link from card '${cardKey}' to '${connector}:${externalItemKey}' already exists`,
    );
  }

  const externalLinks: ExternalLink[] = card.metadata?.externalLinks || [];
  externalLinks.push({
    linkType,
    connector,
    externalItemKey,
    direction,
    linkDescription,
  });

  await updateCardMetadataKey(
    checkout,
    cardKey,
    'externalLinks',
    externalLinks,
  );
}

// Removes link from project.
// Detects if source or destination is external and routes accordingly.
export async function removeLink(
  checkout: Checkout,
  source: string,
  destination: string,
  linkType?: string,
  linkDescription?: string,
  direction?: 'outbound' | 'inbound',
) {
  const isExternalSource = isExternalItemKey(source);
  const isExternalDestination = isExternalItemKey(destination);

  if (isExternalSource && isExternalDestination) {
    throw new DHValidationError(
      'Cannot remove link between two external items. One must be a card.',
    );
  }

  const ends = linkEnds(source, destination, direction);
  if (ends.direction) {
    return removeExternalLink(
      checkout,
      ends.cardKey,
      ends.other,
      ends.direction,
      linkType,
      linkDescription,
    );
  }

  return removeLocalLink(
    checkout,
    source,
    destination,
    linkType,
    linkDescription,
  );
}

// Removes card-to-card link from project.
async function removeLocalLink(
  checkout: Checkout,
  source: string,
  destination: string,
  linkType?: string,
  linkDescription?: string,
) {
  const sourceCard = findCard(checkout, source);
  const link = sourceCard.metadata?.links.find(
    (l) =>
      l.cardKey === destination &&
      l.linkType === (linkType ?? '') &&
      (l.linkDescription ?? '') === (linkDescription ?? ''),
  );
  if (!link) {
    const described =
      !linkDescription &&
      sourceCard.metadata?.links.some(
        (l) =>
          l.cardKey === destination &&
          l.linkType === (linkType ?? '') &&
          l.linkDescription,
      );
    throw new DHValidationError(
      (linkType
        ? `Link from '${source}' to '${destination}' with link type '${linkType}'`
        : `Link from '${source}' to '${destination}'`) +
        (linkDescription ? ` and description '${linkDescription}'` : '') +
        ' not found' +
        (described
          ? '. A link of this type has a description; pass it to remove the link'
          : ''),
    );
  }

  const newLinks = sourceCard.metadata?.links.filter(
    (l) =>
      l.cardKey !== destination ||
      l.linkType !== (linkType ?? '') ||
      (l.linkDescription ?? '') !== (linkDescription ?? ''),
  );

  await updateCardMetadataKey(checkout, source, 'links', newLinks);
}

// Removes external link from project.
async function removeExternalLink(
  checkout: Checkout,
  cardKey: string,
  externalItem: string,
  direction: 'outbound' | 'inbound',
  linkType?: string,
  linkDescription?: string,
) {
  // Parse connector:itemKey
  const [connector, ...rest] = externalItem.split(':');
  const externalItemKey = rest.join(':');

  if (!connector || !externalItemKey) {
    throw new DHValidationError(
      `Invalid external item format: '${externalItem}'. Expected 'connector:itemKey'.`,
    );
  }

  const card = findCard(checkout, cardKey);

  const matches = externalLinkMatcher(
    externalItem,
    direction,
    linkType,
    linkDescription,
  );

  const extLink = card.metadata?.externalLinks?.find(matches);

  if (!extLink) {
    throw new DHValidationError(
      `External link from '${cardKey}' to '${connector}:${externalItemKey}' ${linkType ? `with link type '${linkType}' ` : ''}not found`,
    );
  }

  const newExternalLinks: ExternalLink[] =
    card.metadata?.externalLinks?.filter((l) => !matches(l)) ?? [];

  await updateCardMetadataKey(
    checkout,
    cardKey,
    'externalLinks',
    newExternalLinks,
  );
}
