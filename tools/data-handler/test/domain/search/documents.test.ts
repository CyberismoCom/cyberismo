// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { Checkout } from '../../../src/state/checkout/checkout.js';
import { cardDocument } from '../../../src/domain/search/documents.js';
import { buildProject } from '../../helpers/project-builder.js';

const FIELDS = [
  ['flag', 'boolean'],
  ['count', 'integer'],
  ['score', 'number'],
  ['due', 'date'],
  ['at', 'dateTime'],
  ['level', 'enum'],
  ['tags', 'list'],
  ['owner', 'person'],
  ['short', 'shortText'],
  ['long', 'longText'],
] as const;

let checkout: Checkout;
let keys: string[];
let cleanup: () => Promise<void>;

beforeAll(async () => {
  const project = await buildProject({
    prefix: 'doc',
    fieldTypes: [
      ...FIELDS.filter(([name]) => name !== 'level' && name !== 'tags').map(
        ([name, dataType]) => ({ name, dataType }),
      ),
      {
        name: 'level',
        dataType: 'enum',
        enumValues: [{ enumValue: 'high', enumDisplayValue: 'High' }, 'low'],
      },
      {
        name: 'tags',
        dataType: 'list',
        enumValues: [{ enumValue: 'red', enumDisplayValue: 'Red' }, 'blue'],
      },
      { name: 'hidden', dataType: 'shortText' },
      { name: 'calc', dataType: 'shortText' },
      { name: 'fixed', dataType: 'shortText' },
    ],
    cardTypes: [
      {
        name: 'page',
        customFields: [
          ...FIELDS.map(([name]) => ({ name })),
          { name: 'hidden' },
          { name: 'calc', isCalculated: true, enableOverride: true },
          { name: 'fixed', isCalculated: true },
        ],
        alwaysVisibleFields: FIELDS.slice(0, 5).map(([name]) => name),
        optionallyVisibleFields: [
          ...FIELDS.slice(5).map(([name]) => name),
          'calc',
          'fixed',
        ],
      },
    ],
    linkTypes: [{ name: 'relates', enableLinkDescription: true }],
    cards: [
      {
        title: 'Full',
        labels: ['one'],
        content: '= Heading\n\nSome *bold* text.',
        fields: {
          'doc/fieldTypes/flag': true,
          'doc/fieldTypes/count': 3,
          'doc/fieldTypes/score': 0.1 + 0.2,
          'doc/fieldTypes/due': '2026-01-15',
          'doc/fieldTypes/at': '2026-01-15T12:00:00+02:00',
          'doc/fieldTypes/level': 'high',
          'doc/fieldTypes/tags': ['red', 'blue'],
          'doc/fieldTypes/owner': 'Ann@Example.COM',
          'doc/fieldTypes/short': 'short text',
          'doc/fieldTypes/long': 'long text',
          'doc/fieldTypes/hidden': 'secret',
          'doc/fieldTypes/calc': 'overridden',
          'doc/fieldTypes/fixed': 'dormant',
        },
        links: [{ linkType: 'relates', to: 1, linkDescription: 'see also' }],
      },
      {
        title: 'Empty',
        fields: {
          'doc/fieldTypes/short': '',
          'doc/fieldTypes/tags': [],
          'doc/fieldTypes/due': '2026-01-15T00:00:00Z',
          // As the app's date-time input saves it.
          'doc/fieldTypes/at': '2026-12-17T10:00',
        },
      },
      {
        title: 'Macros',
        content:
          'Before.\n\n{{#report}}\n"name": "doc/reports/r"\n{{/report}}\n\nAfter {{percentage "value": 5}}.',
      },
      {
        title: 'Raw',
        content:
          'Example: {{#raw}}{{#report}}"name": "doc/reports/r"{{/report}}{{/raw}}\n\nWrite \\{{title}} here.',
      },
    ],
  });
  keys = project.keys;
  cleanup = project.cleanup;
  checkout = await Checkout.open(project.path);
});

afterAll(async () => {
  await checkout.dispose();
  await cleanup();
});

const documentOf = (key: string) =>
  cardDocument(checkout, checkout.cardTree.card(key));

describe('cardDocument', () => {
  it('normalises every data type and leaves hidden fields out', async () => {
    const { document } = await documentOf(keys[0]);
    expect(
      document.fields.map(({ name, dataType, value, text }) => [
        name.split('/')[2],
        dataType,
        value,
        text,
      ]),
    ).toEqual([
      ['flag', 'boolean', true, 'Yes'],
      ['count', 'integer', 3, '3'],
      ['score', 'number', 0.1 + 0.2, '0.30000000000000004'],
      ['due', 'date', '2026-01-15', '2026-01-15'],
      [
        'at',
        'dateTime',
        '2026-01-15T10:00:00.000Z',
        '2026-01-15T10:00:00.000Z',
      ],
      ['level', 'enum', 'high', 'High'],
      ['tags', 'list', ['red', 'blue'], 'Red, blue'],
      ['owner', 'person', 'ann@example.com', 'ann@example.com'],
      ['short', 'shortText', 'short text', 'short text'],
      ['long', 'longText', 'long text', 'long text'],
      ['calc', 'shortText', 'overridden', 'overridden'],
      ['fixed', 'shortText', null, ''],
    ]);
  });

  it('gives empty values, and values that do not convert, as null', async () => {
    const { document } = await documentOf(keys[1]);
    const values = Object.fromEntries(
      document.fields.map(({ name, value }) => [name.split('/')[2], value]),
    );
    expect(values).toMatchObject({
      short: null,
      tags: null,
      count: null,
      // A date-time where a date belongs does not convert.
      due: null,
      // A date-time without a zone is UTC.
      at: '2026-12-17T10:00:00.000Z',
    });
  });

  it('holds the title, plain content, labels, state and link text', async () => {
    const card = await documentOf(keys[0]);
    expect(card.document).toMatchObject({
      project: 'doc',
      key: keys[0],
      title: 'Full',
      content: 'Heading\nSome bold text.',
      cardType: 'doc/cardTypes/page',
      workflowState: 'Open',
      stateCategory: 'initial',
      labels: ['one'],
      links: `relates out ${keys[1]} see also`,
      rendered: '',
    });
    expect(card.cardTypeLabel).toBe('page');
    expect(card.fieldLabels.get('doc/fieldTypes/level')).toBe('level');
  });

  it('leaves macro source out of the content', async () => {
    const { document } = await documentOf(keys[2]);
    expect(document.content).toBe('Before.\nAfter .');
  });

  it('keeps raw blocks, with the macros in them, and escaped tags as text', async () => {
    const { document } = await documentOf(keys[3]);
    expect(document.content).toBe(
      'Example: "name": "doc/reports/r"\nWrite {{title}} here.',
    );
  });

  it('gives an unchanged card the same hash, and a changed one another', async () => {
    const first = (await documentOf(keys[0])).document.hash;
    expect((await documentOf(keys[0])).document.hash).toBe(first);
    expect((await documentOf(keys[1])).document.hash).not.toBe(first);
  });
});
