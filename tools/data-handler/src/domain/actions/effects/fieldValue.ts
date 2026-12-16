// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { isEmptyFieldValue } from '../../../shared/utils/constants.js';
import type { Checkout } from '../../../state/checkout/checkout.js';
import { findCard } from '../../cards/read.js';
import { editCardMetadata } from '../../cards/update.js';
import { quoted } from '../facts.js';
import { customFieldOf, projectCard } from './checks.js';
import { defineEffect, refuse, type Conflict } from './define.js';

interface FieldValueArgs {
  card: string;
  field: string;
  value: string | null;
}

const args = { card: 'card', field: 'text', value: 'value' } as const;

// The values a card has in a list field. Refuses a stored value that is no
// list, as changing it would drop it.
function valuesOf(checkout: Checkout, e: FieldValueArgs): string[] {
  const values = findCard(checkout, e.card).metadata?.[e.field];
  if (isEmptyFieldValue(values)) return [];
  if (!Array.isArray(values)) {
    refuse(
      `the value of list field '${e.field}' of card '${e.card}' is not a list; clear it with setField first`,
    );
  }
  return values as string[];
}

// Checks that the value may be in the card's list: one of the field type's
// values, or any value the card has, as the field type may have changed since.
// Returns the value.
function check(checkout: Checkout, e: FieldValueArgs): string {
  const card = projectCard(checkout, e.card);
  const found = customFieldOf(checkout, card, e.field);
  if (!found) {
    refuse(
      `field '${e.field}' is not a custom field of card type '${card.metadata?.cardType}' (card '${card.key}')`,
    );
  }
  const { customField, fieldType } = found;
  if (fieldType.dataType !== 'list') {
    refuse(`field '${e.field}' is not a list field; use setField`);
  }
  // A stored list hides the calculated one, so changing one value would
  // drop the calculated values.
  if (customField.isCalculated) {
    refuse(`the values of calculated field '${e.field}' cannot be changed`);
  }
  if (e.value !== null && valuesOf(checkout, e).includes(e.value)) {
    return e.value;
  }
  if (e.value === null || e.value === '') {
    refuse(`a value of list field '${e.field}' cannot be empty`);
  }
  const known = fieldType.enumValues ?? [];
  if (
    known.length > 0 &&
    !known.some(({ enumValue }) => enumValue === e.value)
  ) {
    refuse(
      `${quoted(e.value)} is not a value of list field '${e.field}' of card '${card.key}'`,
    );
  }
  return e.value;
}

// A value is either added or removed, and a list that setField clears is
// not changed otherwise. setField's value for the field is JSON, so it is
// never the text 'changed'.
const conflict = (name: string, e: FieldValueArgs): Conflict[] => [
  {
    on: ['fieldValue', e.card, e.field, e.value],
    value: name,
    reason: `the value '${e.value}' of field '${e.field}' of card '${e.card}' is both added and removed`,
  },
  {
    on: ['field', e.card, e.field],
    value: 'changed',
    reason: `field '${e.field}' of card '${e.card}' is both cleared and changed`,
  },
];

/**
 * addFieldValue(Card, Field, Value): adds a value to a list field of a card,
 * after the values it has.
 */
export const addFieldValue = defineEffect({
  name: 'addFieldValue',
  args,
  step: 'fields',
  check,
  conflict: (e) => conflict('addFieldValue', e),
  inPlace: (checkout, e, value) => valuesOf(checkout, e).includes(value),
  async apply(checkout, e, value) {
    const values = [...valuesOf(checkout, e), value];
    await editCardMetadata(checkout, e.card, e.field, values);
  },
});

/**
 * removeFieldValue(Card, Field, Value): removes a value from a list field of
 * a card. A list with no values left is cleared.
 */
export const removeFieldValue = defineEffect({
  name: 'removeFieldValue',
  args,
  step: 'fields',
  check,
  conflict: (e) => conflict('removeFieldValue', e),
  inPlace: (checkout, e, value) => !valuesOf(checkout, e).includes(value),
  async apply(checkout, e, value) {
    const values = valuesOf(checkout, e).filter((other) => other !== value);
    await editCardMetadata(
      checkout,
      e.card,
      e.field,
      values.length > 0 ? values : null,
    );
  },
});
