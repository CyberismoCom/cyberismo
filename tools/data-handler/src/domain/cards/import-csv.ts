// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { parseCsv } from '../../shared/utils/csv.js';
import { Validate } from '../validation/validate.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import {
  addLabel,
  updateCardContent,
  updateCardMetadataKey,
} from './update.js';
import type { Card, Warning } from '@cyberismo/model';
import { errorFunction } from '../../shared/utils/error-utils.js';
import { findCard } from './read.js';

/** The cards a CSV import created, and the rows and labels it left out. */
export interface CsvImportResult {
  cards: string[];
  warnings: Warning[];
}

/**
 * Creates a card per row of a CSV text from the row's template.
 * @param createCard Creates the cards of a template.
 */
export async function importCsv(
  checkout: Checkout,
  csvContent: string,
  parentCardKey: string | undefined,
  createCard: (template: string, parentCardKey?: string) => Promise<Card[]>,
): Promise<CsvImportResult> {
  const csv = parseCsv(csvContent);

  const isValid = Validate.getInstance().validateJson(csv, 'csvSchema');
  if (isValid.length !== 0) {
    throw new Error(isValid);
  }

  const importedCards: string[] = [];
  const warnings: Warning[] = [];

  for (const row of csv) {
    const { title, template, description, labels, ...customFields } = row;
    const templateResource = checkout.resources.byType(template, 'templates');
    const templateCards = templateResource.cardTree.cards();
    if (templateCards.length !== 1) {
      warnings.push({
        code: 'csv-row-skipped',
        message: `Template '${template}' for card '${title}' does not have exactly one card. Skipped the row.`,
        details: { template, title },
      });
      continue;
    }

    // Create card
    const cards = await createCard(template, parentCardKey);

    if (cards.length !== 1) {
      throw new Error('Card not created');
    }
    const cardKey = cards[0].key;
    const card = findCard(checkout, cardKey);
    if (!card.metadata?.cardType) {
      throw new Error(`Card type not found for card ${cardKey}`);
    }
    const cardType = checkout.resources
      .byType(card.metadata?.cardType, 'cardTypes')
      .show();

    if (description) {
      await updateCardContent(checkout, cardKey, description);
    }

    if (labels) {
      for (const label of labels.split(' ').filter(Boolean)) {
        try {
          await addLabel(checkout, cardKey, label);
        } catch (error) {
          warnings.push({
            code: 'label-not-added',
            message: `Could not add label '${label}' to card ${cardKey}: ${errorFunction(error)}`,
            details: { cardKey, label },
          });
        }
      }
    }

    await updateCardMetadataKey(checkout, cardKey, 'title', title);
    for (const [key, value] of Object.entries(customFields)) {
      if (cardType.customFields.find((field) => field.name === key)) {
        await updateCardMetadataKey(checkout, cardKey, key, value);
      }
    }
    importedCards.push(cardKey);
  }
  return { cards: importedCards, warnings };
}
