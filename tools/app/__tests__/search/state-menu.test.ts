// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { WorkflowCategory } from '@cyberismo/model';
import { categoriesToNames, stateMenu } from '@/pages/search/state-menu';

const option = (name: string) => ({ value: name, label: name });
const states = [
  { category: WorkflowCategory.initial, options: [option('Draft')] },
  {
    category: WorkflowCategory.active,
    options: [option('Doing'), option('Review')],
  },
  { category: WorkflowCategory.closed, options: [option('Done')] },
  { category: WorkflowCategory.none, options: [option('Parked')] },
];

describe('state menu', () => {
  it('offers categories only with several projects', () => {
    expect(stateMenu(states, false).anyOf).toEqual([]);
    expect(stateMenu(states, true).anyOf).toEqual([
      WorkflowCategory.initial,
      WorkflowCategory.active,
      WorkflowCategory.closed,
    ]);
  });

  it('lists names under their category, states without one last', () => {
    expect(stateMenu(states, false).groups).toEqual([
      { category: WorkflowCategory.initial, names: ['Draft'] },
      { category: WorkflowCategory.active, names: ['Doing', 'Review'] },
      { category: WorkflowCategory.closed, names: ['Done'] },
      { category: WorkflowCategory.none, names: ['Parked'] },
    ]);
  });

  it('leaves out an empty category', () => {
    const groups = stateMenu(states.slice(0, 1), false).groups;
    expect(groups.map((g) => g.category)).toEqual([WorkflowCategory.initial]);
  });

  it('converts a category to its names when narrowing to one project', () => {
    expect(categoriesToNames(['@active', 'Doing', 'Draft'], states)).toEqual([
      'Doing',
      'Review',
      'Draft',
    ]);
  });

  it('keeps a category whose names are in another category too', () => {
    const shared = [
      { category: WorkflowCategory.active, options: [option('Doing')] },
      {
        category: WorkflowCategory.closed,
        options: [option('Doing'), option('Done')],
      },
    ];
    expect(categoriesToNames(['@active', '@closed'], shared)).toEqual([
      '@active',
      '@closed',
    ]);
  });

  it('keeps a category with no states in scope, so it still matches nothing', () => {
    expect(
      categoriesToNames(['@active', 'Draft'], [states[0], states[2]]),
    ).toEqual(['@active', 'Draft']);
  });
});
