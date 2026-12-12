// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import { DHValidationError } from '../../src/shared/exceptions/index.js';
import { LogicInvalidError } from '../../src/infra/logic/logic-backend.js';
import { projects } from '../domain/cards/fixture.js';

const open = projects();

const spec = {
  cardTypes: [{ name: 'page' }],
  cards: [
    { title: 'Top', children: [{ title: 'Child A' }, { title: 'Child B' }] },
    { title: 'Other', workflowState: 'Closed' },
  ],
  calculations: {
    hide: 'hiddenInTreeView(C) :- field(C, "title", "Hidden").\n',
  },
  reports: {
    children: {
      query: 'select("title").\nresult(C) :- parent(C, {{cardKey}}).\n',
      content: '{{#each results}}* {{this.title}}\n{{/each}}',
    },
    echo: { content: 'Value is {{value}}.' },
    quoted: {
      query:
        'result(C) :- parent(C, {{cardKey}}).\nresultField(C, "title", {{#quoted}}\na "q" b\\c\nd\n{{/quoted}}) :- parent(C, {{cardKey}}).\n',
      content: '{{#each results}}{{{this.title}}}{{/each}}',
    },
    helpers: {
      content:
        '{{#if (eq value 1)}}EQ{{/if}}{{#if (ne value 1)}}NE{{/if}} {{subtract 100 value}} {{multiply value 2}}',
    },
  },
};

describe('queries.runQuery', () => {
  it('gives the card tree with the children nested under their parent', async () => {
    const { ws, keys } = await open(spec);
    const [top, childA, childB, other] = keys;

    const tree = await ws.queries.runQuery('tree');

    expect(tree.map((item) => item.key).sort()).toEqual([top, other].sort());
    expect(
      tree
        .find((item) => item.key === top)!
        .children!.map((child) => child.key)
        .sort(),
    ).toEqual([childA, childB].sort());
  });

  it('returns hidden cards flagged, and hides their descendants too', async () => {
    const { ws, keys } = await open({
      ...spec,
      cards: [
        {
          title: 'Shown',
          children: [{ title: 'Hidden', children: [{ title: 'Inner' }] }],
        },
      ],
    });
    const [shown, hidden, inner] = keys;

    const tree = await ws.queries.runQuery('tree');

    const child = tree.find((item) => item.key === shown)!.children![0];
    expect([tree[0].isHidden, child.key, child.isHidden]).toEqual([
      false,
      hidden,
      true,
    ]);
    expect([child.children![0].key, child.children![0].isHidden]).toEqual([
      inner,
      true,
    ]);
  });

  it('reads the card the project holds as the query sees it', async () => {
    const { ws, keys } = await open(spec);

    const cards = await ws.queries.runQuery('card');

    expect(cards.map((card) => [card.key, card.workflowState])).toEqual(
      expect.arrayContaining([
        [keys[0], 'Open'],
        [keys[3], 'Closed'],
      ]),
    );
  });

  it('sees a write made through the same handle', async () => {
    const { ws, keys } = await open(spec);

    await ws.cards.remove(keys[1]);

    const cards = await ws.queries.runQuery('card');
    expect(cards.map((card) => card.key)).not.toContain(keys[1]);
  });
});

describe('queries.runQuery options', () => {
  it('gives only the card asked for', async () => {
    const { ws, keys } = await open(spec);

    const cards = await ws.queries.runQuery('card', {
      cardKey: keys[1],
    });

    expect(cards.map((card) => card.key)).toEqual([keys[1]]);
  });

  it('refuses a card the project does not hold', async () => {
    const { ws, keys } = await open(spec);

    await expect(
      ws.queries.runQuery('card', {
        cardKeys: [keys[0], 'test_missing'],
      }),
    ).rejects.toThrow(/test_missing/);
  });

  it.each([
    ['card', { title: 'x' }, /Unrecognized key/],
    ['tree', { recursive: 'yes' }, /Invalid options for query 'tree'/],
  ] as const)(
    'refuses %s with options %j',
    async (queryName, options, message) => {
      const { ws } = await open(spec);

      await expect(
        // Deliberately wrong options, as an untyped caller could send.
        ws.queries.runQuery(queryName, options as never),
      ).rejects.toThrow(message);
    },
  );

  it.each([
    ['card', { cardKey: 'x). result(Y) :- card(Y' }],
    ['tree', { cardKey: 'Test_1' }],
    ['card', { cardKeys: ['test_1', 'x.'] }],
    ['card', { cardKeys: 'test_1' }],
  ] as const)(
    'refuses %s with the malformed card key in %j',
    async (queryName, options) => {
      const { ws } = await open(spec);

      await expect(
        ws.queries.runQuery(queryName, options as never),
      ).rejects.toThrow(DHValidationError);
    },
  );
});

describe('queries.runGraph', () => {
  const graphSpec = {
    ...spec,
    graphModels: { children: 'node(C) :- parent(C, Root), viewRoot(Root).' },
    graphViews: {
      children: { view: 'viewRoot({{cardKey}}).' },
      coloured: {
        view: 'viewRoot({{cardKey}}).\nattr(node, C, "color", "{{colour}}") :- node(C).',
        schema: {
          type: 'object',
          properties: { colour: { type: 'string' } },
          required: ['colour'],
        },
      },
      empty: {},
    },
  };
  it('draws the view of the card it is given', async () => {
    const { ws, keys } = await open(graphSpec);
    const [top, childA, childB, other] = keys;

    const svg = await ws.queries.runGraph({
      model: 'test/graphModels/children',
      view: 'test/graphViews/children',
      cardKey: top,
    });

    expect(svg).toContain('<svg');
    expect(svg).toContain(childA);
    expect(svg).toContain(childB);
    expect(svg).not.toContain(other);
  });

  it("passes the view's parameters to its template", async () => {
    const { ws, keys } = await open(graphSpec);

    const svg = await ws.queries.runGraph({
      model: 'test/graphModels/children',
      view: 'test/graphViews/coloured',
      cardKey: keys[0],
      parameters: { colour: 'red' },
    });

    expect(svg).toContain('stroke="red"');
  });

  it.each([
    [
      'an unknown model',
      { model: 'test/graphModels/nope', view: 'test/graphViews/children' },
      /nope/,
    ],
    [
      'an unknown view',
      { model: 'test/graphModels/children', view: 'test/graphViews/nope' },
      /nope/,
    ],
    [
      'a view without a template',
      { model: 'test/graphModels/children', view: 'test/graphViews/empty' },
      /has no view template/,
    ],
    [
      'parameters the view schema rejects',
      { model: 'test/graphModels/children', view: 'test/graphViews/coloured' },
      /Invalid graph options: must have required property 'colour'/,
    ],
    [
      'a card the project does not hold',
      {
        model: 'test/graphModels/children',
        view: 'test/graphViews/children',
        cardKey: 'test_missing',
      },
      /does not exist/,
    ],
    [
      'a view that needs a card key but gets none',
      { model: 'test/graphModels/children', view: 'test/graphViews/children' },
      /may need a cardKey/,
    ],
  ])('refuses %s', async (_name, request, message) => {
    const { ws } = await open(graphSpec);

    await expect(ws.queries.runGraph(request)).rejects.toThrow(message);
  });
});

describe('queries.runQuery card fields', () => {
  const fieldSpec = {
    fieldTypes: [
      { name: 'always', dataType: 'shortText' },
      { name: 'optional', dataType: 'integer' },
      { name: 'hidden', dataType: 'longText' },
    ],
    cardTypes: [
      {
        name: 'page',
        customFields: [
          { name: 'hidden' },
          { name: 'optional' },
          { name: 'always' },
        ],
        alwaysVisibleFields: ['always'],
        optionallyVisibleFields: ['optional'],
      },
    ],
    cards: [
      {
        title: 'Card',
        fields: {
          'test/fieldTypes/always': 'a',
          'test/fieldTypes/optional': 7,
          'test/fieldTypes/hidden': 'h',
        },
      },
    ],
  };

  it.each([
    ['always', 'always', 'number', 'a', 'shortText'],
    ['optional', 'optional', 'number', 7, 'integer'],
    ['hidden', undefined, 'undefined', 'h', 'longText'],
  ])(
    'gives the %s field with its value',
    async (name, visibility, indexType, value, dataType) => {
      const { ws, keys } = await open(fieldSpec);

      const [card] = await ws.queries.runQuery('card', {
        cardKey: keys[0],
      });

      const field = card.fields!.find(
        (f) => f.key === `test/fieldTypes/${name}`,
      );
      expect(field?.visibility).toBe(visibility);
      expect(typeof field?.index).toBe(indexType);
      expect(field).toMatchObject({
        value,
        dataType,
        fieldDisplayName: name,
      });
    },
  );

  describe('enum and list display values', () => {
    const levels = [
      { enumValue: 'low', enumDisplayValue: 'Low' },
      { enumValue: 'high', enumDisplayValue: 'High' },
      'mid',
    ];
    const displaySpec = {
      fieldTypes: [
        { name: 'level', dataType: 'enum', enumValues: levels },
        { name: 'tags', dataType: 'list', enumValues: levels },
        { name: 'calc', dataType: 'enum', enumValues: levels },
      ],
      cardTypes: [
        {
          name: 'page',
          customFields: [
            { name: 'level' },
            { name: 'tags' },
            { name: 'calc', isCalculated: true, enableOverride: true },
          ],
        },
      ],
      calculations: {
        calc: 'fieldCalculated(Card, "test/fieldTypes/calc", "high") :- projectCard(Card).\n',
      },
      cards: [
        {
          title: 'Card',
          fields: {
            'test/fieldTypes/level': 'high',
            'test/fieldTypes/tags': ['low', 'mid'],
            'test/fieldTypes/calc': 'low',
          },
        },
      ],
    };

    async function fields() {
      const { ws, keys } = await open(displaySpec);
      const [card] = await ws.queries.runQuery('card', { cardKey: keys[0] });
      return (name: string) =>
        card.fields.find((f) => f.key === `test/fieldTypes/${name}`)!;
    }

    it('gives an enum value its display value', async () => {
      const field = await fields();

      expect(field('level').value).toMatchObject({
        value: 'high',
        displayValue: 'High',
      });
    });

    it('gives each list value its display value, if it has one', async () => {
      const field = await fields();

      const tags = field('tags').value as object[];
      expect(tags).toMatchObject([
        { value: 'low', displayValue: 'Low' },
        { value: 'mid' },
      ]);
      expect(tags).toHaveLength(2);
      expect(tags[1]).not.toHaveProperty('displayValue');
    });

    it('gives the calculated and override values their display values', async () => {
      const field = await fields();

      expect(field('calc')).toMatchObject({
        value: { value: 'low', displayValue: 'Low' },
        calculatedValue: { value: 'high', displayValue: 'High' },
        overrideValue: { value: 'low', displayValue: 'Low' },
      });
    });
  });

  it('puts the hidden fields after the visible ones', async () => {
    const { ws, keys } = await open(fieldSpec);

    const [card] = await ws.queries.runQuery('card', {
      cardKey: keys[0],
    });

    expect(card.fields!.map((f) => f.key)).toEqual([
      'test/fieldTypes/always',
      'test/fieldTypes/optional',
      'test/fieldTypes/hidden',
    ]);
  });
});

describe('queries.program', () => {
  it('puts a named query before the whole program', async () => {
    const { ws } = await open(spec);
    const whole = await ws.queries.program();

    const withQuery = await ws.queries.program('tree');

    expect(withQuery.length).toBeGreaterThan(whole.length);
    expect(withQuery.endsWith(whole)).toBe(true);
  });

  it('holds the cards of the project', async () => {
    const { ws, keys } = await open(spec);

    expect(await ws.queries.program()).toContain(
      `field(${keys[0]}, "title", "Top")`,
    );
  });

  it('refuses a query it does not know', async () => {
    const { ws } = await open(spec);

    const program = ws.queries.program('bogus');

    await expect(program).rejects.toThrow(
      "Unknown query 'bogus'. Must be one of: card, connectors, enabledSkills, tree",
    );
    await expect(program).rejects.toBeInstanceOf(DHValidationError);
  });
});

describe('queries.runLogicProgram', () => {
  it('answers a program over the project facts', async () => {
    const { ws, keys } = await open(spec);

    const result = await ws.queries.runLogicProgram(
      `select("title").\nresult(C) :- parent(C, ${keys[0]}).`,
    );

    expect(result.error).toBeNull();
    expect(result.results.map((row) => row.title).sort()).toEqual([
      'Child A',
      'Child B',
    ]);
  });

  it('refuses a program that does not parse', async () => {
    const { ws } = await open(spec);

    await expect(ws.queries.runLogicProgram('result(X :- ')).rejects.toThrow(
      /Parsing failed/,
    );
  });
});

describe('queries.solve', () => {
  it('gives the atoms the program shows, whatever their predicate', async () => {
    const { ws, keys } = await open(spec);

    const answer = await ws.queries.solve(
      `child(C) :- parent(C, ${keys[0]}).\n#show child/1.`,
    );

    expect(answer.shownCount).toBe(2);
    expect(answer.truncated).toBe(false);
    expect(answer.shown).toEqual([
      {
        predicate: 'child/1',
        count: 2,
        atoms: [`child(${keys[1]})`, `child(${keys[2]})`].sort(),
      },
    ]);
  });

  it('gives a #count aggregate', async () => {
    const { ws } = await open(spec);

    const answer = await ws.queries.solve(
      'cards(N) :- N = #count { C : card(C) }.\n#show cards/1.',
    );

    expect(answer.shown).toEqual([
      { predicate: 'cards/1', count: 1, atoms: ['cards(4)'] },
    ]);
  });

  it('refuses a program that does not parse', async () => {
    const { ws } = await open(spec);

    const solve = ws.queries.solve('p(X :- ');

    await expect(solve).rejects.toThrow(/Parsing failed/);
    await expect(solve).rejects.toBeInstanceOf(LogicInvalidError);
  });
});

describe('queries.linkCandidates', () => {
  it('gives cards as full candidates with their card type', async () => {
    const { ws, keys } = await open(spec);

    const candidates = await ws.queries.linkCandidates(
      `select(1, "results", "title").\nselect(1, "results", "cardType").\nresult(C) :- parent(C, ${keys[0]}).`,
    );

    expect(candidates.sort((a, b) => a.title.localeCompare(b.title))).toEqual([
      {
        key: keys[1],
        kind: 'card',
        title: 'Child A',
        cardType: 'test/cardTypes/page',
      },
      {
        key: keys[2],
        kind: 'card',
        title: 'Child B',
        cardType: 'test/cardTypes/page',
      },
    ]);
  });

  it('keys an external item by its connector and item key, not the parsed tuple', async () => {
    const { ws } = await open(spec);

    const candidates = await ws.queries.linkCandidates(
      [
        'externalItem(("jira", "J-1")).',
        'field(("jira", "J-1"), "title", "First").',
        'result((C, K)) :- externalItem((C, K)).',
        'resultField((C, K), "connector", C) :- externalItem((C, K)).',
        'resultField((C, K), "itemKey", K) :- externalItem((C, K)).',
        'resultField((C, K), "title", T) :- externalItem((C, K)), field((C, K), "title", T).',
      ].join('\n'),
    );

    expect(candidates).toEqual([
      {
        key: 'jira:J-1',
        kind: 'external',
        title: 'First',
        connector: 'jira',
        itemKey: 'J-1',
      },
    ]);
  });

  it('refuses a program the query language rejects', async () => {
    const { ws } = await open(spec);

    await expect(
      ws.queries.linkCandidates(
        'result(X) :- projectCard(X).\norderBy("title").',
      ),
    ).rejects.toThrow(DHValidationError);
  });
});

describe('queries.logicProgram', () => {
  it('gives the facts of a resource', async () => {
    const { ws } = await open(spec);

    expect(await ws.queries.logicProgram('test/workflows/default')).toContain(
      'workflow("test/workflows/default")',
    );
  });

  it('gives the facts of the resource with a dotted identifier', async () => {
    const { ws } = await open({
      ...spec,
      workflows: [{ name: 'release' }, { name: 'release.v1' }],
      cardTypes: [{ name: 'page', workflow: 'release' }],
    });

    expect(
      await ws.queries.logicProgram('test/workflows/release.v1'),
    ).toContain('workflow("test/workflows/release.v1")');
  });
});

describe('queries.runReport', () => {
  it('renders the report for a card from its query', async () => {
    const { ws, keys } = await open(spec);

    const result = await ws.queries.runReport('test/reports/children', {
      cardKey: keys[0],
    });

    expect(result).toContain('* Child A');
    expect(result).toContain('* Child B');
  });

  it('renders to nothing when the query finds nothing', async () => {
    const { ws, keys } = await open(spec);

    expect(
      await ws.queries.runReport('test/reports/children', { cardKey: keys[3] }),
    ).toBe('');
  });

  it('hands a quoted body to Clingo as one intact string', async () => {
    const { ws, keys } = await open(spec);

    const result = await ws.queries.runReport('test/reports/quoted', {
      cardKey: keys[0],
    });

    expect(result).toBe('a "q" b\\c\nd'.repeat(2));
  });

  it('renders a report without a query from its parameters', async () => {
    const { ws, keys } = await open(spec);

    expect(
      await ws.queries.runReport('test/reports/echo', {
        cardKey: keys[0],
        value: 7,
      }),
    ).toBe('Value is 7.');
  });

  it.each([
    [1, 'EQ 99 2'],
    [7, 'NE 93 14'],
  ])(
    'renders the comparison and math helpers for %i',
    async (value, expected) => {
      const { ws, keys } = await open(spec);

      expect(
        await ws.queries.runReport('test/reports/helpers', {
          cardKey: keys[0],
          value,
        }),
      ).toBe(expected);
    },
  );

  it('refuses a report the project does not have', async () => {
    const { ws, keys } = await open(spec);

    await expect(
      ws.queries.runReport('test/reports/gone', { cardKey: keys[0] }),
    ).rejects.toThrow("Report 'test/reports/gone' does not exist");
  });

  it.each([
    ['a name', '', { cardKey: 'x' }, '"name" field'],
    ['parameters', 'test/reports/echo', undefined, '"parameters" field'],
    ['a card key', 'test/reports/echo', {}, '"cardKey" field'],
  ])('refuses a call without %s', async (_, name, parameters, message) => {
    const { ws } = await open(spec);

    const run = ws.queries.runReport(name, parameters as never);

    await expect(run).rejects.toThrow(message);
    await expect(run).rejects.toBeInstanceOf(DHValidationError);
  });
});
