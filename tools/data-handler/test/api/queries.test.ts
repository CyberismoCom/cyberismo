// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import type { Report } from '@cyberismo/model';

import {
  DHValidationError,
  MacroFailsCheckError,
  MacroNeedsCardError,
} from '../../src/shared/exceptions/index.js';
import { resourceName } from '../../src/shared/utils/resource-utils.js';
import { LogicInvalidError } from '../../src/infra/logic/logic-backend.js';
import { projects } from '../domain/cards/fixture.js';
import { Validate } from '../../src/domain/validation/validate.js';
import { Checkout } from '../../src/state/checkout/checkout.js';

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
    check: {
      exitCode: 'required',
      parameters: {
        a: { type: 'integer' },
        b: { type: 'integer' },
        strict: { type: 'boolean' },
      },
      query:
        'exitCode(({{a}};{{b}})).\nresult("r").\nresultField("r", "count", "{{a}}").\nresultField("r", "strict", "{{strict}}").\n',
      content:
        '{{#each results}}count {{this.count}} strict {{this.strict}}{{/each}}',
    },
    unchecked: {
      query: 'exitCode(10).\nresult("r").\n',
      content: 'ran',
    },
    noSchema: {
      exitCode: 'required',
      parameters: false,
      query: 'exitCode(0).\n',
      content: 'ran',
    },
    echoQuery: {
      parameters: { value: { type: 'string' } },
      query: 'result("r").\nresultField("r", "value", "{{value}}").\n',
      content: '{{#each results}}{{{this.value}}}{{/each}}',
    },
    nullable: {
      parameters: { limit: { type: ['integer', 'null'] } },
      query: 'result("r").\nresultField("r", "n", "{{add limit 1}}").\n',
      content: '{{#each results}}{{{this.n}}}{{/each}}',
    },
    logicQuery: {
      parameters: { value: { type: 'string' } },
      query:
        'result("r").\nresultField("r", "value", "{{logicEscape value}}").\n',
      content: '{{#each results}}{{{this.value}}}{{/each}}',
    },
    helperQuery: {
      parameters: { value: { type: 'string' }, a: { type: 'integer' } },
      query:
        'result("r").\nresultField("r", "sum", "{{add a 1}}").\nresultField("r", "eq", "{{eq value "x\\"y"}}").\n',
      content: '{{#each results}}{{{this.sum}}}|{{{this.eq}}}{{/each}}',
    },
    injection: {
      parameters: { value: { type: 'string' } },
      query:
        'result("r").\nresultField("r", "value", "{{value}}").\nresultField("r", "evil", "yes") :- evil(1).\n',
      content: '{{#each results}}{{{this.value}}}|{{{this.evil}}}{{/each}}',
    },
    escaped: {
      content: '{{{xmlEscape value}}}',
    },
    shell: {
      content: 'run --param instance={{shellEscape value}}',
    },
    refSchema: {
      parameters: {
        prefix: { $ref: 'cardsConfigSchema#/$defs/projectPrefix' },
        count: { type: 'integer' },
      },
      query:
        'result("r").\nresultField("r", "n", "{{add count 1}}").\nresultField("r", "p", "{{prefix}}").\n',
      content: '{{#each results}}{{{this.p}}} {{{this.n}}}{{/each}}',
    },
    nestedNoCard: {
      exitCode: 'required',
      parameters: { value: { type: 'string' } },
      query: 'exitCode(0).\n',
      content: '{{#report}}"name": "test/reports/children"{{/report}}',
    },
    nestedError: {
      exitCode: 'required',
      parameters: { value: { type: 'string' } },
      query: 'exitCode(0).\n',
      content: '{{#report}}"name": "test/reports/missing"{{/report}}',
    },
    nestedErrorNoCheck: {
      content: '{{#report}}"name": "test/reports/missing"{{/report}}',
    },
    helperNoCard: {
      exitCode: 'required',
      parameters: { value: { type: 'string' } },
      query:
        'exitCode(0) :- not field("{{logicEscape cardKey}}", "title", _).\nresult("r").\n',
      content: 'ran',
    },
    nestedHelperNoCard: {
      query:
        'result("r").\nresultField("r", "k", "{{add (eq cardKey "x") 1}}").\n',
      content: 'ran',
    },
    thisCardNoCard: {
      exitCode: 'required',
      query:
        'exitCode(0) :- not field("{{logicEscape this.cardKey}}", "title", _).\nresult("r").\n',
      content: 'ran',
    },
    rootCardNoCard: {
      exitCode: 'required',
      query:
        'exitCode(0) :- not field("{{logicEscape @root.cardKey}}", "title", _).\nresult("r").\n',
      content: 'ran',
    },
    blockHelperNoCard: {
      exitCode: 'required',
      query:
        '{{#if (eq cardKey "x")}}exitCode(10).{{else}}exitCode(0).{{/if}}\nresult("r").\n',
      content: 'ran',
    },
    optionalCard: {
      exitCode: 'required',
      query:
        '{{#if cardKey}}exitCode(10).{{else}}exitCode(0).{{/if}}\nresult("r").\n',
      content: 'ran',
    },
    imageNoCard: {
      content: '{{#image}}"fileName": "a.png"{{/image}}',
    },
    shadowed: {
      exitCode: 'required',
      query: '#show otherexitCode/1.\notherexitCode(0).\n',
      content: 'ran',
    },
    quotedCode: {
      exitCode: 'required',
      query: 'exitCode("0").\n',
      content: 'ran',
    },
    cardPattern: {
      parameters: { cardKey: { type: 'string', pattern: '^nomatch$' } },
      content: 'ran',
    },
    plain: {
      parameters: false,
      content: 'ran',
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

    expect(result.content).toContain('* Child A');
    expect(result.content).toContain('* Child B');
  });

  it('renders to nothing when the query finds nothing', async () => {
    const { ws, keys } = await open(spec);

    expect(
      (
        await ws.queries.runReport('test/reports/children', {
          cardKey: keys[3],
        })
      ).content,
    ).toBe('');
  });

  it('hands a quoted body to Clingo as one intact string', async () => {
    const { ws, keys } = await open(spec);

    const result = await ws.queries.runReport('test/reports/quoted', {
      cardKey: keys[0],
    });

    expect(result.content).toBe('a "q" b\\c\nd'.repeat(2));
  });

  it('renders a report without a query from its parameters', async () => {
    const { ws, keys } = await open(spec);

    expect(
      (
        await ws.queries.runReport('test/reports/echo', {
          cardKey: keys[0],
          value: 7,
        })
      ).content,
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
        (
          await ws.queries.runReport('test/reports/helpers', {
            cardKey: keys[0],
            value,
          })
        ).content,
      ).toBe(expected);
    },
  );

  it('refuses a report the project does not have', async () => {
    const { ws, keys } = await open(spec);

    await expect(
      ws.queries.runReport('test/reports/gone', { cardKey: keys[0] }),
    ).rejects.toThrow("Report 'test/reports/gone' does not exist");
  });

  it.each([['a name', '', { cardKey: 'x' }, 'A report name is required.']])(
    'refuses a call without %s',
    async (_, name, parameters, message) => {
      const { ws } = await open(spec);

      const run = ws.queries.runReport(name, parameters as never);

      await expect(run).rejects.toThrow(message);
      await expect(run).rejects.toBeInstanceOf(DHValidationError);
    },
  );

  it('runs a report without parameters or a card', async () => {
    const { ws } = await open(spec);

    expect(await ws.queries.runReport('test/reports/echo')).toEqual({
      content: 'Value is .',
    });
  });

  it('refuses a card that the project does not have', async () => {
    const { ws } = await open(spec);

    await expect(
      ws.queries.runReport('test/reports/echo', { cardKey: 'test_nope' }),
    ).rejects.toThrow("Card 'test_nope' does not exist");
  });

  it('fails clearly when a query needs a card and there is none', async () => {
    const { ws } = await open(spec);

    const run = ws.queries.runReport('test/reports/children', {});

    await expect(run).rejects.toThrow(
      "Report 'test/reports/children' needs a card, but it runs without one",
    );
    await expect(run).rejects.toBeInstanceOf(MacroNeedsCardError);
  });

  it('fails clearly when a nested macro needs a card and there is none', async () => {
    const { ws } = await open(spec);

    await expect(
      ws.queries.runReport('test/reports/imageNoCard', {}),
    ).rejects.toThrow('The image macro needs a card');
  });

  it('fails a check without a card whose query gives cardKey to a helper', async () => {
    const { ws } = await open(spec);

    const run = ws.queries.runReport('test/reports/helperNoCard', {});

    await expect(run).rejects.toThrow(
      "Report 'test/reports/helperNoCard' needs a card, but it runs without one",
    );
    await expect(run).rejects.toBeInstanceOf(MacroNeedsCardError);
  });

  it('fails a query without a card that gives cardKey to a nested helper', async () => {
    const { ws } = await open(spec);

    await expect(
      ws.queries.runReport('test/reports/nestedHelperNoCard', {}),
    ).rejects.toBeInstanceOf(MacroNeedsCardError);
  });

  it.each(['thisCardNoCard', 'rootCardNoCard', 'blockHelperNoCard'])(
    'fails a check without a card whose query reads the card key in %s',
    async (name) => {
      const { ws } = await open(spec);

      await expect(
        ws.queries.runReport(`test/reports/${name}`, {}),
      ).rejects.toBeInstanceOf(MacroNeedsCardError);
    },
  );

  it('runs a query without a card that tests for the card with #if', async () => {
    const { ws } = await open(spec);

    const result = await ws.queries.runReport('test/reports/optionalCard', {});

    expect(result.exitCode).toBe(0);
  });

  it('fails a check without a card that nests a report that needs one', async () => {
    const { ws } = await open(spec);

    await expect(
      ws.queries.runReport('test/reports/nestedNoCard', {}),
    ).rejects.toThrow(
      "Report 'test/reports/children' needs a card, but it runs without one",
    );
  });

  it('fails a check whose nested macro fails, though its query gives 0', async () => {
    const { ws } = await open(spec);

    const run = ws.queries.runReport('test/reports/nestedError', {});

    await expect(run).rejects.toBeInstanceOf(MacroFailsCheckError);
    await expect(run).rejects.toThrow('A macro failed in the check report');
  });

  it('shows a nested macro error in a report that is not a check', async () => {
    const { ws } = await open(spec);

    const result = await ws.queries.runReport(
      'test/reports/nestedErrorNoCheck',
      {},
    );

    expect(result.content).toContain('Macro Error');
    expect(result).not.toHaveProperty('exitCode');
  });

  it('converts string parameters to the types of the schema', async () => {
    const { ws } = await open(spec);

    const { content } = await ws.queries.runReport('test/reports/check', {
      a: '0',
      b: '0',
      strict: 'true',
    });

    expect(content).toBe('count 0 strict true');
  });

  it('refuses a parameter that does not fit the schema', async () => {
    const { ws } = await open(spec);

    // Without the schema check, the query would run: strict is only quoted.
    await expect(
      ws.queries.runReport('test/reports/check', {
        a: '0',
        b: '0',
        strict: 'maybe',
      }),
    ).rejects.toThrow(DHValidationError);
  });

  it('converts the parameters of a schema that refers to an asset schema', async () => {
    const { ws } = await open(spec);

    const { content } = await ws.queries.runReport('test/reports/refSchema', {
      prefix: 'abc',
      count: '1',
    });

    expect(content).toBe('abc 2');
  });

  it('converts a parameter whose schema type is a list of types', async () => {
    const { ws } = await open(spec);

    const { content } = await ws.queries.runReport('test/reports/nullable', {
      limit: '5',
    });

    expect(content).toBe('6');
  });

  it.each([
    ['0', '0', 0],
    ['0', '10', 10],
    ['12', '11', 12],
    ['99', '0', 99],
  ])('exits with the highest of %s and %s', async (a, b, exitCode) => {
    const { ws } = await open(spec);

    const result = await ws.queries.runReport('test/reports/check', {
      a,
      b,
      strict: 'false',
    });

    expect(result.exitCode).toBe(exitCode);
  });

  it.each(['1', '9', '100', '-1'])(
    'refuses the exit code %s, outside the allowed values',
    async (a) => {
      const { ws } = await open(spec);

      await expect(
        ws.queries.runReport('test/reports/check', {
          a,
          b: '0',
          strict: 'false',
        }),
      ).rejects.toThrow('outside the allowed values');
    },
  );

  it('refuses an exit code from a report that is not a check', async () => {
    const { ws } = await open(spec);

    await expect(
      ws.queries.runReport('test/reports/unchecked', {}),
    ).rejects.toThrow('does not have "exitCode": "required"');
  });

  it('refuses a check report without an exit code', async () => {
    const { ws } = await open({
      ...spec,
      reports: {
        silent: {
          exitCode: 'required',
          query: 'result("r").\n',
          content: 'ran',
        },
      },
    });

    await expect(
      ws.queries.runReport('test/reports/silent', {}),
    ).rejects.toThrow('emitted no exitCode fact');
  });

  it('refuses a check report without a parameter schema', async () => {
    const { ws } = await open(spec);

    await expect(
      ws.queries.runReport('test/reports/noSchema', {}),
    ).rejects.toThrow('has "exitCode": "required" but no parameter schema');
  });

  it('gives no exit code for a report that is not a check', async () => {
    const { ws, keys } = await open(spec);

    const result = await ws.queries.runReport('test/reports/children', {
      cardKey: keys[0],
    });

    expect(result).not.toHaveProperty('exitCode');
  });

  it('escapes {{x}} for Clingo in the query', async () => {
    const { ws } = await open(spec);
    const value = 'a "b" \\ <c> & d';

    const { content } = await ws.queries.runReport('test/reports/echoQuery', {
      value,
    });

    expect(content).toBe(value);
  });

  it('escapes the output of logicEscape once in the query', async () => {
    const { ws } = await open(spec);
    const value = 'a "b" \\ <c> & d';

    const { content } = await ws.queries.runReport('test/reports/logicQuery', {
      value,
    });

    expect(content).toBe(value);
  });

  it('escapes the output of a helper call for Clingo in the query', async () => {
    const { ws } = await open(spec);

    const { content } = await ws.queries.runReport('test/reports/helperQuery', {
      a: '2',
      value: 'x"y',
    });

    expect(content).toBe('3|true');
  });

  it('does not let a parameter add a fact', async () => {
    const { ws } = await open(spec);

    const { content } = await ws.queries.runReport('test/reports/injection', {
      value: 'x"). evil(1',
    });

    expect(content).toBe('x"). evil(1|');
  });

  it('does not take a longer name for exitCode', async () => {
    const { ws } = await open(spec);

    await expect(
      ws.queries.runReport('test/reports/shadowed', {}),
    ).rejects.toThrow('emitted no exitCode fact');
  });

  it('refuses a quoted exit code', async () => {
    const { ws } = await open(spec);

    await expect(
      ws.queries.runReport('test/reports/quotedCode', {}),
    ).rejects.toThrow('outside the allowed values');
  });

  it('checks the card key against the report schema', async () => {
    const { ws, keys } = await open(spec);

    await expect(
      ws.queries.runReport('test/reports/cardPattern', { cardKey: keys[0] }),
    ).rejects.toThrow();
    expect(
      (await ws.queries.runReport('test/reports/cardPattern', {})).content,
    ).toBe('ran');
  });

  it('quotes a value as one shell argument with shellEscape', async () => {
    const { ws } = await open(spec);
    const value = `$(printf marker) \`id\` "a" 'b' \\ ; & | > *`;

    const { content } = await ws.queries.runReport('test/reports/shell', {
      value,
    });

    expect(content).toBe(
      `run --param instance='$(printf marker) \`id\` "a" '\\''b'\\'' \\ ; & | > *'`,
    );
    // The shell reads the quoted value back as the value itself.
    const { execFileSync } = await import('node:child_process');
    const quoted = content.slice('run --param instance='.length);
    expect(
      execFileSync('sh', ['-c', `printf %s ${quoted}`], { encoding: 'utf8' }),
    ).toBe(value);
  });

  it.each([
    ['an include macro', 'include'],
    ['three braces in a row', '{{{x}}} and {{y}}'],
    ['a name that is not defined', 'feature/{{x}}'],
  ])(
    'keeps macro syntax in a shellEscape value literal: %s',
    async (_, given) => {
      const { ws, keys } = await open(spec);
      const value =
        given === 'include'
          ? `{{#include}}"cardKey":"${keys[0]}","title":"only"{{/include}}`
          : given;

      const { content } = await ws.queries.runReport('test/reports/shell', {
        value,
      });

      // No macro runs: the value comes back from the shell as it is.
      expect(content).not.toContain('Macro Error');
      const { execFileSync } = await import('node:child_process');
      const quoted = content.slice('run --param instance='.length);
      expect(
        execFileSync('sh', ['-c', `printf %s ${quoted}`], { encoding: 'utf8' }),
      ).toBe(value);
    },
  );

  it('escapes a value for XML with xmlEscape', async () => {
    const { ws } = await open(spec);

    const { content } = await ws.queries.runReport('test/reports/escaped', {
      value: `<a href="x">'&'</a>\u0001`,
    });

    expect(content).toBe(
      '&lt;a href&#x3D;&quot;x&quot;&gt;&#x27;&amp;&#x27;&lt;/a&gt;',
    );
  });
});

describe('report exitCode metadata', () => {
  const edit = (
    ws: Awaited<ReturnType<typeof open>>['ws'],
    name: string,
    target: string,
    to: string,
  ) =>
    ws.changes.apply({
      kind: 'edit',
      target: resourceName(`test/reports/${name}`),
      updateKey: { key: 'exitCode' },
      operation: { name: 'change', target, to },
    });
  const exitCodeOf = async (
    ws: Awaited<ReturnType<typeof open>>['ws'],
    name: string,
  ) => ((await ws.resources.show(`test/reports/${name}`)) as Report).exitCode;

  it('sets and removes exitCode with an edit', async () => {
    const { ws } = await open(spec);

    await edit(ws, 'echoQuery', '', 'required');
    expect(await exitCodeOf(ws, 'echoQuery')).toBe('required');

    await edit(ws, 'echoQuery', 'required', '');
    expect(await exitCodeOf(ws, 'echoQuery')).toBeUndefined();
  });

  it('refuses exitCode on a report without a parameter schema', async () => {
    const { ws } = await open(spec);

    await expect(edit(ws, 'plain', '', 'required')).rejects.toThrow(
      'no parameter schema',
    );
    expect(await exitCodeOf(ws, 'plain')).toBeUndefined();
  });

  it('reports a check report without a parameter schema in validation', async () => {
    const { path } = await open(spec);
    const checkout = await Checkout.open(path);

    const errors = await Validate.getInstance().validate(path, () => checkout);

    expect(errors).toContain(
      `Report 'test/reports/noSchema' has "exitCode": "required" but no parameter schema`,
    );
  });

  it('removes exitCode from a check report without a parameter schema', async () => {
    const { ws } = await open(spec);

    await edit(ws, 'noSchema', 'required', '');
    expect(await exitCodeOf(ws, 'noSchema')).toBeUndefined();
  });
});
