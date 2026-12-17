// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The State menu. With one project in scope it lists state names under
// category headings and sends names only. With several, "Any initial",
// "Any active" and "Any closed" sit above the names and send categories:
// names differ between workflows, and a category also covers states that
// are not listed.

import { WorkflowCategory, type SearchFilterOptions } from '@cyberismo/model';
import { categoryOf } from './url';

type StateOptions = SearchFilterOptions['states'];

const ORDER = [
  WorkflowCategory.initial,
  WorkflowCategory.active,
  WorkflowCategory.closed,
  WorkflowCategory.none,
];

export interface StateMenu {
  /** The "Any …" entries; only with several projects in scope. */
  anyOf: WorkflowCategory[];
  /** State names under their category's heading. */
  groups: { category: WorkflowCategory; names: string[] }[];
}

export function stateMenu(states: StateOptions, several: boolean): StateMenu {
  return {
    // States without a category have no "Any" entry.
    anyOf: several ? ORDER.filter((c) => c !== WorkflowCategory.none) : [],
    groups: ORDER.flatMap((category) => {
      const names = (
        states.find((group) => group.category === category)?.options ?? []
      ).map((option) => option.value);
      return names.length ? [{ category, names }] : [];
    }),
  };
}

/**
 * The state values with each category replaced by the names the options put
 * in it, so a search narrowed to one project finds the same cards. A
 * category stays when it has no states in scope, as it still matches no
 * card, and when one of its names is in another category too, as the name
 * would also match cards in that other category.
 */
export function categoriesToNames(
  values: string[],
  states: StateOptions,
): string[] {
  const names = values.flatMap((value) => {
    const category = categoryOf(value);
    if (!category) return [value];
    const names = (
      states.find((group) => group.category === category)?.options ?? []
    ).map((option) => option.value);
    const elsewhere = states.some(
      (group) =>
        group.category !== category &&
        group.options.some((option) => names.includes(option.value)),
    );
    return names.length && !elsewhere ? names : [value];
  });
  return [...new Set(names)];
}

/** Whether the values hold a category. */
export const hasCategory = (values: string[]) =>
  values.some((value) => categoryOf(value) !== undefined);
