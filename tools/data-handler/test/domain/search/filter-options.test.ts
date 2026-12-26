// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { filterOptions } from '../../../src/domain/search/filter-options.js';
import { Checkout } from '../../../src/state/checkout/checkout.js';
import {
  buildProject,
  type BuiltProject,
  type ModuleSpec,
} from '../../helpers/project-builder.js';

// One module, at the version each project has installed.
function moduleOf(version: {
  states: { name: string; category: 'initial' | 'active' | 'closed' }[];
  sizeType: string;
  levels: { enumValue: string; enumDisplayValue?: string }[];
  extra?: boolean;
  riskName?: string;
}): ModuleSpec {
  const fields = [
    'size',
    'level',
    'owner',
    ...(version.extra ? ['extra'] : []),
  ];
  return {
    prefix: 'mod',
    workflows: [{ name: 'flow', states: version.states }],
    fieldTypes: [
      { name: 'size', dataType: version.sizeType },
      { name: 'level', dataType: 'enum', enumValues: version.levels },
      { name: 'owner', dataType: 'person' },
      { name: 'secret', dataType: 'shortText' },
      ...(version.extra ? [{ name: 'extra', dataType: 'shortText' }] : []),
    ],
    cardTypes: [
      {
        name: 'risk',
        displayName: version.riskName,
        customFields: [...fields, 'secret'].map((name) => ({ name })),
        alwaysVisibleFields: fields,
      },
    ],
  };
}

const OPEN = { name: 'Open', category: 'initial' } as const;
const DOING = { name: 'Doing', category: 'active' } as const;

const VERSIONS = [
  {
    states: [OPEN, DOING, { name: 'Done', category: 'closed' as const }],
    sizeType: 'integer',
    levels: [
      { enumValue: 'high', enumDisplayValue: 'High' },
      { enumValue: 'low', enumDisplayValue: 'Low' },
    ],
  },
  {
    states: [
      OPEN,
      { name: 'Review', category: 'active' as const },
      { name: 'Done', category: 'closed' as const },
    ],
    sizeType: 'integer',
    levels: [
      { enumValue: 'high', enumDisplayValue: 'High' },
      { enumValue: 'low', enumDisplayValue: 'Low' },
    ],
    extra: true,
  },
  {
    states: [OPEN, DOING, { name: 'Done', category: 'active' as const }],
    sizeType: 'shortText',
    riskName: 'Threat',
    levels: [
      { enumValue: 'high', enumDisplayValue: 'Severe' },
      { enumValue: 'mid' },
    ],
  },
];

const projects: BuiltProject[] = [];
const checkouts: Checkout[] = [];

beforeAll(async () => {
  for (const [i, version] of VERSIONS.entries()) {
    const project = await buildProject({
      prefix: `prj${'abc'[i]}`,
      modules: [moduleOf(version)],
      cards: [
        {
          cardType: 'mod/cardTypes/risk',
          labels: [`label${i}`, 'shared'],
          fields: { 'mod/fieldTypes/owner': `Person${i}@Example.com` },
        },
      ],
    });
    projects.push(project);
    checkouts.push(await Checkout.open(project.path));
  }
});

afterAll(async () => {
  for (const checkout of checkouts) await checkout.dispose();
  for (const project of projects) await project.cleanup();
});

const RISK = 'mod/cardTypes/risk';

describe('filterOptions', () => {
  it('names a resource as the first project by prefix does', async () => {
    const label = async (scope: Checkout[]) =>
      (await filterOptions(scope)).cardTypes.find(
        (option) => option.value === RISK,
      )?.label;
    expect(await label(checkouts)).toBe('risk');
    expect(await label([checkouts[2], checkouts[1]])).toBe('risk');
    expect(await label([checkouts[2]])).toBe('Threat');
  });

  it('offers the union of state names, each under every category it has', async () => {
    const { states } = await filterOptions(checkouts, [RISK]);
    const options = (...names: string[]) =>
      names.map((name) => ({ value: name, label: name }));
    expect(states).toEqual([
      { category: 'initial', options: options('Open') },
      { category: 'active', options: options('Doing', 'Review', 'Done') },
      { category: 'closed', options: options('Done') },
    ]);
  });

  it('gives labels from the cards in scope', async () => {
    const { labels } = await filterOptions(checkouts.slice(0, 2));
    expect(labels.map((option) => option.value)).toEqual([
      'label0',
      'label1',
      'shared',
    ]);
  });

  it('offers fields only for exactly one card type', async () => {
    expect((await filterOptions(checkouts)).fields).toBeUndefined();
    // An empty list is unset.
    expect(await filterOptions(checkouts, [])).toEqual(
      await filterOptions(checkouts),
    );
    expect(
      (await filterOptions(checkouts, [RISK, 'prja/cardTypes/page'])).fields,
    ).toBeUndefined();
  });

  it("gives one entry per field, with the first project's data type, and leaves hidden fields out", async () => {
    const { fields } = await filterOptions(checkouts, [RISK]);
    expect(fields!.map(({ value, dataType }) => [value, dataType])).toEqual([
      ['mod/fieldTypes/size', 'integer'],
      ['mod/fieldTypes/level', 'enum'],
      ['mod/fieldTypes/owner', 'person'],
      // Only in a newer version.
      ['mod/fieldTypes/extra', 'shortText'],
    ]);
  });

  it("gives an enum field the first project's values", async () => {
    const values = async (scope: Checkout[]) =>
      (await filterOptions(scope, [RISK])).fields!.find(
        (field) => field.value === 'mod/fieldTypes/level',
      )!.values;
    expect(await values(checkouts)).toEqual([
      { value: 'high', label: 'High' },
      { value: 'low', label: 'Low' },
    ]);
    expect(await values([checkouts[2]])).toEqual([
      { value: 'high', label: 'Severe' },
      { value: 'mid', label: 'mid' },
    ]);
  });

  it('offers the persons found on the cards in scope, lower-case', async () => {
    const { fields } = await filterOptions(checkouts.slice(0, 2), [RISK]);
    expect(
      fields!.find((field) => field.value === 'mod/fieldTypes/owner')!.values,
    ).toEqual([
      { value: 'person0@example.com', label: 'person0@example.com' },
      { value: 'person1@example.com', label: 'person1@example.com' },
    ]);
  });
});
