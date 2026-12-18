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
import { resourceOf } from '../../shared/utils/resource-utils.js';
import { fieldsOf, visibleFields, type VisibleField } from './documents.js';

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
 * of `asked` (of every card type when unset), by category; a name sits
 * under each category it has. Fields are offered only for exactly one card
 * type. An empty `asked` is unset. Labels, and the persons that the
 * card type's person fields show on its cards, come from the cards: from
 * the cards `only` names, when given.
 */
export async function filterOptions(
  checkouts: Checkout[],
  asked?: string[],
  only?: ReadonlySet<string>,
): Promise<SearchFilterOptions> {
  const cardTypes = asked?.length ? asked : undefined;
  const single = cardTypes?.length === 1 ? cardTypes[0] : undefined;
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
      // The fields the one card type shows in this project.
      let shown: VisibleField[] = [];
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
        if (cardType.name !== single) continue;
        shown = visibleFields(checkout, cardType);
        for (const { field, fieldType, label } of shown) {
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
      for (const card of checkout.cardTree.nodes()) {
        if (only && !only.has(card.key)) continue;
        for (const label of card.metadata?.labels ?? []) labels.add(label);
        if (card.metadata?.cardType !== single) continue;
        for (const { name, dataType, value } of fieldsOf(card, shown))
          if (dataType === 'person' && typeof value === 'string')
            persons.get(name)?.add(value);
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
    ...(single !== undefined && { fields: [...fields.values()] }),
  };
}
