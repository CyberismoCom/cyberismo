// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// What the search filter menus offer, from the configuration of the
// projects in scope. Projects can hold different versions of one module,
// so options are merged by resource name: one entry each. A filter is
// checked against each card's own project, so it never needs to know the
// version.
import {
  WorkflowCategory,
  type FieldOption,
  type Option,
  type SearchFilterOptions,
} from '@cyberismo/model';

import type { Checkout } from '../../state/checkout/checkout.js';
import { resourceOf, visibleFields } from './documents.js';

const CATEGORIES = [
  WorkflowCategory.initial,
  WorkflowCategory.active,
  WorkflowCategory.closed,
  WorkflowCategory.none,
];

const byLabel = (a: Option, b: Option) =>
  a.label.localeCompare(b.label) || a.value.localeCompare(b.value);

/**
 * The filter options of the projects in `checkouts`. Where projects define
 * a resource differently, the first project by prefix names it, and gives
 * a field its data type and enum values. States are those of the workflows
 * of `cardTypes` (of every card type when unset), by category; a name sits
 * under each category it has. Fields are offered only for exactly one card
 * type. Labels and the persons of person fields come from the cards.
 */
export async function filterOptions(
  checkouts: Checkout[],
  cardTypes?: string[],
): Promise<SearchFilterOptions> {
  const types = new Map<string, Option>();
  const states = new Map(
    CATEGORIES.map((category) => [category, new Set<string>()]),
  );
  const labels = new Set<string>();
  const fields = new Map<string, FieldOption>();
  const persons = new Map<string, Set<string>>();
  const ordered = [...checkouts].sort((a, b) =>
    a.projectPrefix.localeCompare(b.projectPrefix),
  );
  for (const checkout of ordered)
    await checkout.lock.read(async () => {
      for (const resource of checkout.resources.cardTypes()) {
        const cardType = resource.show();
        if (!types.has(cardType.name))
          types.set(cardType.name, {
            value: cardType.name,
            label: cardType.displayName || cardType.name,
          });
        if (cardTypes && !cardTypes.includes(cardType.name)) continue;
        const workflow = resourceOf(checkout, cardType.workflow, 'workflows');
        for (const state of workflow?.states ?? [])
          states.get(state.category ?? WorkflowCategory.none)!.add(state.name);
        if (cardTypes?.length !== 1) continue;
        for (const { field, fieldType, label } of visibleFields(
          checkout,
          cardType,
        )) {
          if (fields.has(field.name)) continue;
          const { dataType, enumValues } = fieldType;
          fields.set(field.name, {
            value: field.name,
            label,
            dataType,
            ...((dataType === 'enum' || dataType === 'list') && {
              values: (enumValues ?? []).map((item) => ({
                value: item.enumValue,
                label: item.enumDisplayValue || item.enumValue,
              })),
            }),
          });
          if (dataType === 'person') persons.set(field.name, new Set());
        }
      }
      for (const card of checkout.cardTree.cards()) {
        for (const label of card.metadata?.labels ?? []) labels.add(label);
        for (const [name, found] of persons) {
          const value = card.metadata?.[name];
          if (typeof value === 'string' && value)
            found.add(value.toLowerCase());
        }
      }
    });
  for (const [name, found] of persons)
    fields.get(name)!.values = [...found]
      .sort()
      .map((person) => ({ value: person, label: person }));
  return {
    cardTypes: [...types.values()].sort(byLabel),
    states: CATEGORIES.filter((category) => states.get(category)!.size).map(
      (category) => ({
        category,
        options: [...states.get(category)!].map((name) => ({
          value: name,
          label: name,
        })),
      }),
    ),
    labels: [...labels].map((label) => ({ value: label, label })).sort(byLabel),
    ...(cardTypes?.length === 1 && { fields: [...fields.values()] }),
  };
}
