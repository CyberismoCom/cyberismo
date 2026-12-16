// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  expect,
  it,
  describe,
  beforeAll,
  beforeEach,
  afterEach,
  afterAll,
} from 'vitest';
import { stub } from 'sinon';
import { join } from 'node:path';
import { mkdirSync, rmSync } from 'node:fs';

import Handlebars from 'handlebars';
import { schemas } from '@cyberismo/assets';
import {
  BUTTON_VARIANTS,
  MAX_ACTION_PROGRAM_LENGTH,
  MAX_ACTION_PROGRAMS,
} from '@cyberismo/model';
import BaseMacro from '../../../src/domain/macros/base-macro.js';
import { copyDir } from '../../../src/shared/utils/file-utils.js';
import { getTestProject } from '../../helpers/test-utils.js';
import {
  createAdmonition,
  createMacro,
  evaluateMacros,
  registerMacros,
  validateMacroContent,
} from '../../../src/domain/macros/registry.js';
import type { Checkout } from '../../../src/state/checkout/checkout.js';
import TaskQueue from '../../../src/domain/macros/task-queue.js';
import { RenderParts } from '../../../src/domain/macros/parts.js';

import { MAX_LEVEL_OFFSET, ROOT } from '../../../src/shared/utils/constants.js';

import type { Card } from '@cyberismo/model';
import type { MacroGenerationContext } from '../../../src/shared/interfaces/macros.js';
import { CardNotFoundError } from '../../../src/shared/exceptions/index.js';
import type { Mode } from '../../../src/shared/interfaces/macros.js';

const baseDir = import.meta.dirname;
const testDir = join(baseDir, 'tmp-calculate-tests');
const decisionRecordsPath = join(testDir, 'valid/decision-records');
let checkout: Checkout;

class TestMacro extends BaseMacro {
  constructor(schema: string) {
    super(
      {
        name: 'testName',
        schema,
      },
      new TaskQueue(),
    );
  }

  handleValidate = (_: MacroGenerationContext, data: { content: string }) => {
    return 'test-static: ' + data.content;
  };

  handleStatic = async (
    _: MacroGenerationContext,
    data: { content: string },
  ) => {
    return 'test-static: ' + data.content;
  };

  handleInject = async (
    _: MacroGenerationContext,
    data: { content: string },
  ) => {
    return 'test-static: ' + data?.content;
  };
}

const macro = new TestMacro('test-schema');
const macroMissingSchema = new TestMacro('wrong-schema');

const testSchema = {
  $id: 'test-schema',
  type: 'object',
  properties: {
    test: {
      type: 'string',
    },
  },
  required: ['test'],
};

const validAdoc = `
== Title
{{#createCards}}"buttonLabel": "test-label", "template": "test-template", "cardKey": "test-key"{{/createCards}}`;

const invalidAdoc = `
== Title
{{#createCards}} '{"buttonLabel": "test-label", "template": "test-template", "cardKey": "test-key"}'`;

describe('macros', () => {
  describe('validateMacroContent', () => {
    it('validateMacroContent (success)', () => {
      const data = { test: 'test' };
      const result = validateMacroContent(macro.metadata, data, testSchema);
      expect(result).toEqual({ test: 'test' });
    });
    it('try validateMacroContent using wrong value', () => {
      const data = '{"test": 1}';
      expect(() =>
        validateMacroContent(macro.metadata, data, testSchema),
      ).toThrow();
    });
    it('try validateMacroContent using wrong schema', () => {
      const data = '{"test": "test"}';
      expect(() =>
        validateMacroContent(macroMissingSchema.metadata, data, testSchema),
      ).toThrow();
    });
    it('try validateMacroContent using wrong data', () => {
      const data = '{"test": "test"';
      expect(() =>
        validateMacroContent(macro.metadata, data, testSchema),
      ).toThrow();
    });
    it('try validateMacroContent using wrong key', () => {
      const data = '{"test2": "test"}';
      expect(() =>
        validateMacroContent(macro.metadata, data, testSchema),
      ).toThrow();
    });
  });

  describe('handleMacros', () => {
    beforeAll(async () => {
      mkdirSync(testDir, { recursive: true });
      await copyDir('test/test-data/', testDir);
      checkout = getTestProject(decisionRecordsPath);
      await checkout.populateCaches();
      await checkout.calculationEngine.generate();
    });

    afterAll(() => {
      setTimeout(() => {
        rmSync(testDir, { recursive: true, force: true });
      }, 5000);
    });
    describe('createCards', () => {
      it('createCards inject (success)', async () => {
        const parts = new RenderParts();
        const { content: result } = parts.finish(
          await evaluateMacros(validAdoc, {
            mode: 'inject',
            checkout,
            cardKey: '',
            context: 'localApp',
            parts,
          }),
        );
        expect(result).toMatch(/\ncyberismo-part::[0-9a-f]{64}\[\]\n/);
        expect(result).not.toContain('<create-cards');
      });
      it('createCards static (success)', async () => {
        const result = await evaluateMacros(validAdoc, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).not.toContain('cyberismo-part');
      });
      it('createCards inject keeps the variant', async () => {
        const parts = new RenderParts();
        const rendered = parts.finish(
          await evaluateMacros(
            '{{#createCards}}"buttonLabel": "b", "template": "t", "variant": "outlined"{{/createCards}}',
            {
              mode: 'inject',
              checkout,
              cardKey: '',
              context: 'localApp',
              parts,
            },
          ),
        );
        expect(Object.values(rendered.parts)).toMatchObject([
          { macro: 'createCards', options: { variant: 'outlined' } },
        ]);
      });
      it('createCards with an unknown variant is a validation error', async () => {
        await expect(
          evaluateMacros(
            '{{#createCards}}"buttonLabel": "b", "template": "t", "variant": "large"{{/createCards}}',
            { mode: 'validate', checkout, cardKey: '', context: 'localApp' },
          ),
        ).rejects.toThrow(/variant/);
      });
      it('createCards exportSite (success)', async () => {
        const result = await evaluateMacros(validAdoc, {
          mode: 'staticSite',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).not.toContain('cyberismo-part');
      });
    });
    describe('createLinks', () => {
      const query =
        'result(X) :- projectCard(X).\nselect(1, "results", "title").';
      const linksAdoc = (body: string, q: string) => `
{{#createLinks}}
  ${body},
  "query": {{#quoted}}
${q}
{{/quoted}}
{{/createLinks}}`;
      const run = (
        mode: Mode,
        body: string,
        q = query,
        parts = new RenderParts(),
      ) =>
        evaluateMacros(linksAdoc(body, q), {
          mode,
          checkout,
          cardKey: '',
          context: 'localApp',
          parts,
        });
      const valid = '"linkType": "decision/linkTypes/testTypes"';

      it.each(['static', 'staticSite'] as const)(
        'renders nothing in %s mode',
        async (mode) => {
          expect((await run(mode, valid)).trim()).toBe('');
        },
      );

      it('passes the query through quoted in the part', async () => {
        const parts = new RenderParts();
        const finished = parts.finish(await run('inject', valid, query, parts));
        const id = /cyberismo-part::([0-9a-f]{64})\[\]/.exec(
          finished.content,
        )![1];
        expect(finished.parts[id]).toEqual({
          kind: 'macro',
          macro: 'createLinks',
          options: { linkType: 'decision/linkTypes/testTypes', query },
        });
      });

      it('keeps the variant in the part', async () => {
        const parts = new RenderParts();
        const finished = parts.finish(
          await run('inject', `${valid}, "variant": "outlined"`, query, parts),
        );
        expect(Object.values(finished.parts)).toMatchObject([
          { macro: 'createLinks', options: { variant: 'outlined' } },
        ]);
      });

      it.each([
        [
          'unknown link type',
          '"linkType": "decision/linkTypes/nope"',
          /does not exist/,
        ],
        [
          'description on a link type that does not allow one',
          `${valid}, "linkDescription": "why"`,
          /does not allow link description/,
        ],
        ['an empty query', valid, /query/, ''],
      ])('rejects %s', async (_, body, message, q = query) => {
        await expect(run('validate', body, q)).rejects.toThrow(message);
      });

      it('shows a macro error instead of the button when viewed', async () => {
        const result = await run(
          'inject',
          '"linkType": "decision/linkTypes/nope"',
        );
        expect(result).not.toContain('<create-links');
        expect(result).toMatch(/does not exist/);
      });

      it('accepts an empty description', async () => {
        await expect(
          run('validate', `${valid}, "linkDescription": ""`),
        ).resolves.toBeDefined();
      });

      // testTypes: decision cards as source, simplepage cards as destination
      it.each([
        ['an outbound link from a decision card', '"cardKey": "decision_6"'],
        [
          'an inbound link to a simplepage card',
          '"cardKey": "decision_5", "direction": "inbound"',
        ],
      ])('accepts %s', async (_, card) => {
        await expect(
          run('validate', `${valid}, ${card}`),
        ).resolves.toBeDefined();
      });

      it.each([
        [
          'a card that does not exist',
          '"cardKey": "decision_999"',
          /card 'decision_999' does not exist/,
        ],
        [
          'a card type the link type does not allow as source',
          '"cardKey": "decision_5"',
          /cannot be used as source/,
        ],
        [
          'a card type the link type does not allow as destination',
          '"cardKey": "decision_6", "direction": "inbound"',
          /cannot be used as destination/,
        ],
      ])('rejects %s', async (_, card, message) => {
        await expect(run('validate', `${valid}, ${card}`)).rejects.toThrow(
          message,
        );
      });

      it('checks the card holding the macro when cardKey is left out', async () => {
        await expect(
          evaluateMacros(linksAdoc(valid, query), {
            mode: 'validate',
            checkout,
            cardKey: 'decision_5',
            context: 'localApp',
          }),
        ).rejects.toThrow(/cannot be used as source/);
      });
    });
    describe('action', () => {
      const actionAdoc = `
{{#action}}
  "buttonLabel": "Go",
  "actions": [{{#quoted}}a.{{/quoted}}]
{{/action}}`;
      const run = (mode: Mode) =>
        evaluateMacros(actionAdoc, {
          mode,
          checkout,
          cardKey: 'decision_5',
          context: 'localApp',
        });

      it("the action macro's schema holds the limits of an action", () => {
        const schema = schemas.find(
          (schema) => schema.$id === 'actionMacroSchema',
        );
        expect(schema?.properties).toMatchObject({
          actions: {
            minItems: 1,
            maxItems: MAX_ACTION_PROGRAMS,
            items: { minLength: 1, maxLength: MAX_ACTION_PROGRAM_LENGTH },
          },
        });
      });

      it.each([
        'createCardsMacroSchema',
        'createLinksMacroSchema',
        'actionMacroSchema',
      ])('the %s lists the button variants', (id) => {
        const schema = schemas.find((schema) => schema.$id === id);
        expect(schema?.properties).toMatchObject({
          variant: { type: 'string', enum: [...BUTTON_VARIANTS] },
        });
      });

      it('action in card content is a validation error', async () => {
        await expect(run('validate')).rejects.toThrow(
          /only in report templates/,
        );
      });

      it('action in card content renders a warning in inject mode', async () => {
        const result = await run('inject');
        expect(result).not.toContain('<action-button');
        expect(result).toContain('[WARNING]');
        expect(result).toMatch(/only in report templates/);
      });
    });
    describe('raw', () => {
      it('raw macro (success)', async () => {
        const macro = `{{#scoreCard}}"title": "Open issues", "value": 0 {{/scoreCard}}`;
        const withRaw = `{{#raw}}${macro}{{/raw}}`;
        const result = await evaluateMacros(withRaw, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toEqual(
          '{{#scoreCard}}"title": "Open issues", "value": 0 {{/scoreCard}}',
        );
      });
      it('raw macro with handlebars helpers (success)', async () => {
        const handlebarsContent = `{{#each results}}

* {{this.title}}
{{/each}}`;
        const withRaw = `{{#raw}}${handlebarsContent}{{/raw}}`;
        const result = await evaluateMacros(withRaw, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toEqual(handlebarsContent);
      });
      it('raw macro with mixed content (success)', async () => {
        const mixedContent = `{{#each results}}
* {{this.title}}
{{/each}}

{{#scoreCard}}"title": "Test", "value": 42{{/scoreCard}}

{{#if condition}}
  This is conditional
{{/if}}`;
        const withRaw = `{{#raw}}${mixedContent}{{/raw}}`;
        const result = await evaluateMacros(withRaw, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toEqual(mixedContent);
      });
      it('content should be able to contain multiple raw blocks', async () => {
        const nestedContent = `{{#raw}}RawContent1{{/raw}}
{{#raw}}RawContent2{{/raw}}
{{#raw}}RawContent3{{/raw}}`;
        const expectedResult = `RawContent1
RawContent2
RawContent3`;
        const result = await evaluateMacros(nestedContent, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toEqual(expectedResult);
      });
      it('nested raw macros should return error with line numbers', async () => {
        const nestedContent = `{{#raw}}
Outer content
{{#raw}}
Inner content
{{/raw}}
More outer content
{{/raw}}`;
        const result = await evaluateMacros(nestedContent, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain(
          'Nested {{#raw}} blocks are not supported. Found nested raw block inside another raw block on line 3 (original raw block started on line 1).',
        );
      });
      it('unclosed raw block should return error with line number', async () => {
        const unclosedContent = `{{#raw}}
This raw block has no closing tag
Some content here`;
        const result = await evaluateMacros(unclosedContent, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain(
          'Unclosed {{#raw}} block found on line 1. Every {{#raw}} must have a matching {{/raw}}.',
        );
      });
    });
    describe('scoreCard', () => {
      it('scoreCard inject (success)', async () => {
        const macro = `{{#scoreCard}}"title": "Scorecard", "value": 99, "unit": "%", "legend": "complete"{{/scoreCard}}`;
        const result = await evaluateMacros(macro, {
          mode: 'inject',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('<svg');
      });
      it('scoreCard static (success)', async () => {
        const macro = `{{#scoreCard}}"title": "Open issues", "value": 0 {{/scoreCard}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('image::');
      });
      it('scoreCard exportSite (success)', async () => {
        const macro = `{{#scoreCard}}"title": "Scorecard", "value": 99, "unit": "%", "legend": "complete"{{/scoreCard}}`;
        const result = await evaluateMacros(macro, {
          mode: 'staticSite',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('<svg');
      });
    });
    describe('percentage', () => {
      it('percentage inject (success)', async () => {
        const macro = `{{#percentage}}"title": "Test Percentage", "value": 85, "legend": "of Assets", "colour": "red"{{/percentage}}`;
        const result = await evaluateMacros(macro, {
          mode: 'inject',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('<svg');
        expect(result).toContain('Test Percentage');
        expect(result).toContain('85%');
      });
      it('percentage static (success)', async () => {
        const macro = `{{#percentage}}"title": "Static Percentage", "value": 42, "legend": "done", "colour": "green"{{/percentage}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('image::');
      });
      it('percentage exportSite (success)', async () => {
        const macro = `{{#percentage}}"title": "Test Percentage", "value": 85, "legend": "of Assets", "colour": "red"{{/percentage}}`;
        const result = await evaluateMacros(macro, {
          mode: 'staticSite',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('<svg');
        expect(result).toContain('Test Percentage');
        expect(result).toContain('85%');
      });
      it('percentage missing title (failure)', async () => {
        const macro = `{{#percentage}}"value": 50, "legend": "missing title"{{/percentage}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('Macro Error');
        expect(result).toContain('title');
      });
      it('percentage missing value (failure)', async () => {
        const macro = `{{#percentage}}"title": "No Value", "legend": "No Value"{{/percentage}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('Macro Error');
        expect(result).toContain('value');
      });
      it('percentage missing legend (failure)', async () => {
        const macro = `{{#percentage}}"title": "No Legend", "value": 10{{/percentage}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('Macro Error');
        expect(result).toContain('legend');
      });
      it('percentage value as string (failure)', async () => {
        const macro = `{{#percentage}}"title": "String Value", "value": "not a number", "legend": "fail"{{/percentage}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('Macro Error');
        expect(result).toContain('must be number');
      });
      it('percentage malformed JSON (failure)', async () => {
        const macro = `{{#percentage}}"title": "Malformed", "value": 10, "legend": "fail"`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('Macro Error');
      });
    });
    describe('reportMacro', () => {
      it('renders an inline error when report content divides by zero', async () => {
        const macro = `{{#report}}"name": "decision/reports/divideByZeroReport"{{/report}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: 'decision_1',
          context: 'localApp',
        });
        expect(result).toContain('.Macro Error');
        expect(result).toContain('Division by zero');
      });
    });
    describe('includeMacro', () => {
      let cardDetailsByIdStub: sinon.SinonStub;
      let treeOfStub: sinon.SinonStub;
      beforeEach(() => {
        const tree = {
          node: () => undefined as Card | undefined,
          content: (cardKey: string) =>
            (cardDetailsByIdStub(cardKey) as Card).content,
        };
        cardDetailsByIdStub = stub(tree, 'node');
        treeOfStub = stub(checkout, 'treeOf').returns(tree as never);

        const baseCard: Card = {
          key: '',
          content: '',
          parent: ROOT,
          metadata: {
            title: '',
            cardType: '',
            workflowState: '',
            rank: '',
            links: [],
          },
          children: [],
          attachments: [],
        };

        const testCard = structuredClone(baseCard);
        testCard.key = 'test-card';
        testCard.content =
          'This is test content for the included card.\n\n== Test subtitle\n\nCard key: {{cardKey}}';
        testCard.metadata!.title = 'Test Card Title';

        cardDetailsByIdStub
          .withArgs('non-existent-card')
          .throws(new CardNotFoundError('non-existent-card'));
        cardDetailsByIdStub.withArgs('test-card').returns(testCard);

        const testCardNested = structuredClone(baseCard);
        testCardNested.key = 'testCardNested';
        testCardNested.content =
          'This is the parent card.\n\n{{#include}}"cardKey": "test-card"{{/include}}\n\nEnd of parent card.';
        testCardNested.metadata!.title = 'Parent Card with Include';
        cardDetailsByIdStub.withArgs('testCardNested').returns(testCardNested);

        const testCardNestedWithOffset = structuredClone(baseCard);
        testCardNestedWithOffset.key = 'testCardNestedWithOffset';
        testCardNestedWithOffset.content =
          'This is the parent card.\n\n{{#include}}"cardKey": "test-card", "levelOffset": "+1"{{/include}}\n\nEnd of parent card.';
        testCardNestedWithOffset.metadata!.title = 'Parent Card with Include';

        cardDetailsByIdStub
          .withArgs('testCardNestedWithOffset')
          .returns(testCardNestedWithOffset);

        const testCardBlocks = structuredClone(baseCard);
        testCardBlocks.key = 'testCardBlocks';
        testCardBlocks.content =
          '== Section\n\n[%collapsible]\n====\nHidden\n====\n\n#TODO# Add content\n\n----\n# comment\n----\n';
        cardDetailsByIdStub.withArgs('testCardBlocks').returns(testCardBlocks);

        const testCardOpenTable = structuredClone(baseCard);
        testCardOpenTable.key = 'testCardOpenTable';
        testCardOpenTable.content = '[cols="1,1"]\n|===\n| a | b\n';
        cardDetailsByIdStub
          .withArgs('testCardOpenTable')
          .returns(testCardOpenTable);
      });
      afterEach(() => {
        cardDetailsByIdStub.restore();
        treeOfStub.restore();
      });
      ['static', 'inject', 'staticSite'].forEach((mode) => {
        it(`includeMacro ${mode} (success)`, async () => {
          try {
            const macro = `{{#include}}"cardKey": "test-card"{{/include}}`;
            const result = await evaluateMacros(macro, {
              mode: mode as Mode,
              checkout,
              cardKey: '',
              context: 'localApp',
            });

            expect(result).toContain('= Test Card Title');
            expect(result).toContain(
              'This is test content for the included card.',
            );
            expect(result).toContain('== Test subtitle');
            expect(cardDetailsByIdStub.calledWith('test-card')).toEqual(true);
          } finally {
            cardDetailsByIdStub.restore();
          }
        });
      });
      it('includeMacro with level offset (success)', async () => {
        const macro = `{{#include}}"cardKey": "test-card", "levelOffset": "+1"{{/include}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('== Test Card Title');
        expect(result).toContain('=== Test subtitle');
      });
      it('includeMacro with level offset adjusts only section titles', async () => {
        const macro = `{{#include}}"cardKey": "testCardBlocks", "levelOffset": "+1", "title": "exclude"{{/include}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('=== Section');
        expect(result).toContain('[%collapsible]\n====\nHidden\n====');
        expect(result).toContain('\n#TODO# Add content');
        expect(result).toContain('----\n# comment\n----');
      });
      it('includeMacro nests the headings a level below the card title, then applies the level offset', async () => {
        const nested = structuredClone(
          cardDetailsByIdStub('test-card') as Card,
        );
        nested.key = 'testCardTopHeadings';
        nested.content =
          '= Background\n\n== Detail\n\n----\n= not a heading\n----\n\n= Scope';
        cardDetailsByIdStub.withArgs('testCardTopHeadings').returns(nested);
        const include = (options: string) =>
          evaluateMacros(
            `{{#include}}"cardKey": "testCardTopHeadings", ${options}{{/include}}`,
            { mode: 'static', checkout, cardKey: '', context: 'localApp' },
          );

        const kept = await include('"title": "exclude", "levelOffset": "+1"');
        const result = await include(
          '"levelOffset": "+1", "headingLevels": "nest"',
        );

        expect(kept).toContain('== Background\n\n=== Detail');
        expect(result).toContain('== Test Card Title');
        expect(result).toContain('=== Background\n\n==== Detail');
        expect(result).toContain('----\n= not a heading\n----');
        expect(result).toContain('=== Scope');
      });
      it('includeMacro nests and offsets the headings together, so that they are capped once', async () => {
        const nested = structuredClone(
          cardDetailsByIdStub('test-card') as Card,
        );
        nested.key = 'testCardDeepHeadings';
        nested.content = '= Background\n\n====== Deepest';
        cardDetailsByIdStub.withArgs('testCardDeepHeadings').returns(nested);
        const include = (levelOffset: string) =>
          evaluateMacros(
            `{{#include}}"cardKey": "testCardDeepHeadings", "levelOffset": "${levelOffset}", "headingLevels": "nest"{{/include}}`,
            { mode: 'static', checkout, cardKey: '', context: 'localApp' },
          );

        // Nested a level down and offset a level up, the deepest keeps its level
        expect(await include('-1')).toContain('\n====== Deepest');
        // Below a card title at the deepest level, headings stay out of the outline
        const deep = await include('+5');
        expect(deep).toContain('====== Test Card Title');
        expect(deep).toContain('[discrete]\n====== Background');
      });
      it('includeMacro nests the sections by the shallowest section, not by a discrete heading', async () => {
        const nested = structuredClone(
          cardDetailsByIdStub('test-card') as Card,
        );
        nested.key = 'testCardDiscreteHeadings';
        cardDetailsByIdStub
          .withArgs('testCardDiscreteHeadings')
          .returns(nested);
        const include = () =>
          evaluateMacros(
            `{{#include}}"cardKey": "testCardDiscreteHeadings", "title": "exclude", "levelOffset": "+1", "headingLevels": "nest"{{/include}}`,
            { mode: 'static', checkout, cardKey: '', context: 'localApp' },
          );

        // Written in the card
        nested.content = '[discrete]\n= Note\n\n== Background';
        const written = await include();
        expect(written).toContain('[discrete]\n== Note');
        expect(written).toContain('\n=== Background');

        // From an include of another card with discrete titles
        nested.content =
          '{{#include}}"cardKey": "test-card", "pageTitles": "discrete"{{/include}}\n\n== Background';
        const included = await include();
        expect(included).toContain('[discrete]\n== Test Card Title');
        expect(included).toContain('\n=== Background');
      });
      it('includeMacro leaves headings that already start a level below the title where they are', async () => {
        const result = await evaluateMacros(
          `{{#include}}"cardKey": "test-card", "headingLevels": "nest"{{/include}}`,
          { mode: 'static', checkout, cardKey: '', context: 'localApp' },
        );
        expect(result).toContain('= Test Card Title');
        expect(result).toContain('\n== Test subtitle');
      });
      it('includeMacro closes a block the included card leaves open', async () => {
        const macro = `{{#include}}"cardKey": "testCardOpenTable", "title": "exclude"{{/include}}\n\nAfter`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('| a | b\n|===\n');
        expect(result).toContain('After');
      });
      it('includeMacro with negative level offset (success)', async () => {
        const macro = `{{#include}}"cardKey": "test-card", "levelOffset": "-10"{{/include}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });

        // cannot go below level 1
        expect(result).toContain('= Test Card Title');
        expect(result).toContain('= Test subtitle');
      });
      it('includeMacro with non-existent card should return warning message', async () => {
        const macro = `{{#include}}"cardKey": "non-existent-card"{{/include}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('.Macro Error');
        expect(result).toContain(
          "Card 'non-existent-card' does not exist in the project",
        );

        // Should have attempted to fetch the non-existent card
        expect(cardDetailsByIdStub.calledWith('non-existent-card')).toEqual(
          true,
        );
      });
      it('includeMacro with a wrong type should return warning message', async () => {
        const macro = `{{#include}}"cardKey": "test-card", "levelOffset": "test"{{/include}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });

        expect(result).toContain('.Macro Error');
        expect(result).toContain('Invalid level offset: test');
      });
      it('includeMacro with wrong schema should return warning message', async () => {
        const macro = `{{#include}}"cardKey": "test-card", "levelOffset": 1{{/include}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('.Macro Error');
      });
      it('includeMacro with level offset outside of range (success)', async () => {
        const macro = `{{#include}}"cardKey": "test-card", "levelOffset": "+10"{{/include}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        // cannot go above level MAX LEVEL OFFSET
        expect(result).toContain(
          `${'='.repeat(MAX_LEVEL_OFFSET + 1)} Test Card Title`,
        );
        expect(result).toContain(
          `\n${'='.repeat(MAX_LEVEL_OFFSET + 1)} Test subtitle`,
        );
      });
      it('includeMacro inside includeMacro (success)', async () => {
        const macro = `{{#include}}"cardKey": "testCardNested"{{/include}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });

        // Should contain content from both cards
        expect(result).toContain('= Parent Card with Include');
        expect(result).toContain('This is the parent card.');
        expect(result).toContain('= Test Card Title');
        expect(result).toContain('This is test content for the included card.');
        expect(result).toContain('End of parent card.');

        // Verify both cards were fetched
        expect(cardDetailsByIdStub.calledWith('testCardNested')).toEqual(true);
        expect(cardDetailsByIdStub.calledWith('test-card')).toEqual(true);
      });
      it('includeMacro with level offset inside includeMacro (success)', async () => {
        const macro = `{{#include}}"cardKey": "testCardNestedWithOffset"{{/include}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('== Test Card Title');
        expect(result).toContain('=== Test subtitle');
        expect(
          cardDetailsByIdStub.calledWith('testCardNestedWithOffset'),
        ).toEqual(true);
        expect(cardDetailsByIdStub.calledWith('test-card')).toEqual(true);
      });
      it('includeMacro with nested level offset (success)', async () => {
        const macro = `{{#include}}"cardKey": "testCardNestedWithOffset", "levelOffset": "+1"{{/include}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });
        expect(result).toContain('=== Test Card Title');
        expect(result).toContain('==== Test subtitle');
        expect(
          cardDetailsByIdStub.calledWith('testCardNestedWithOffset'),
        ).toEqual(true);
        expect(cardDetailsByIdStub.calledWith('test-card')).toEqual(true);
      });

      it('includeMacro passes correct context with updated cardKey', async () => {
        const macro = `{{#include}}"cardKey": "test-card"{{/include}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: 'original-card-key',
          context: 'localApp',
        });
        expect(result).toContain('Card key: test-card');
      });

      it('includeMacro preserves raw blocks (success)', async () => {
        // Create a card with raw blocks that should not be evaluated
        const testCardWithRaw: Card = {
          key: 'test-card-with-raw',
          content:
            'Content before raw block.\n\n{{#raw}}{{#scoreCard}}"title": "Should not be evaluated", "value": 42{{/scoreCard}}{{/raw}}\n\nContent after raw block.',
          parent: ROOT,
          metadata: {
            title: 'Card with Raw Block',
            cardType: '',
            workflowState: '',
            rank: '',
            links: [],
          },
          children: [],
          attachments: [],
        };
        cardDetailsByIdStub
          .withArgs('test-card-with-raw')
          .returns(testCardWithRaw);

        const macro = `{{#include}}"cardKey": "test-card-with-raw"{{/include}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });

        // The raw block content should be preserved as-is, not evaluated as a macro
        expect(result).toContain(
          '{{#scoreCard}}"title": "Should not be evaluated", "value": 42{{/scoreCard}}',
        );
        expect(result).toContain('Content before raw block.');
        expect(result).toContain('Content after raw block.');
        expect(result).toContain('= Card with Raw Block');

        // Verify the card was fetched
        expect(cardDetailsByIdStub.calledWith('test-card-with-raw')).toEqual(
          true,
        );
      });

      describe('whitespace option', () => {
        ['static', 'inject', 'staticSite'].forEach((mode) => {
          it(`includeMacro with whitespace="keep" should preserve whitespace (default behavior) [${mode}]`, async () => {
            const macro = `{{#include}}"cardKey": "test-card", "whitespace": "keep"{{/include}}`;
            const result = await evaluateMacros(macro, {
              mode: mode as Mode,
              checkout,
              cardKey: '',
              context: 'localApp',
            });

            // Default behavior: content should start with newlines
            expect(result).to.match(/^\n\n/);
            expect(result).toContain('= Test Card Title');
            expect(result).toContain(
              'This is test content for the included card.',
            );
          });

          it(`includeMacro with whitespace="trim" should trim whitespace [${mode}]`, async () => {
            const macro = `{{#include}}"cardKey": "test-card", "whitespace": "trim"{{/include}}`;
            const result = await evaluateMacros(macro, {
              mode: mode as Mode,
              checkout,
              cardKey: '',
              context: 'localApp',
            });

            // Trimmed: content should NOT start with whitespace
            expect(result).to.not.match(/^\s/);
            expect(result).to.match(/^\[\[test-card\]\]/);
            expect(result).toContain('= Test Card Title');
            expect(result).toContain(
              'This is test content for the included card.',
            );
          });

          it(`includeMacro without whitespace option should keep whitespace (default) [${mode}]`, async () => {
            const macro = `{{#include}}"cardKey": "test-card"{{/include}}`;
            const result = await evaluateMacros(macro, {
              mode: mode as Mode,
              checkout,
              cardKey: '',
              context: 'localApp',
            });

            // Default: content should start with newlines
            expect(result).to.match(/^\n\n/);
          });
        });

        it('includeMacro with whitespace="trim" for JSON-like content', async () => {
          // Create a card with JSON-like content that benefits from trimming
          const jsonCard: Card = {
            key: 'json-content-card',
            content: '{"key": "value", "number": 42}',
            parent: ROOT,
            metadata: {
              title: 'JSON Card',
              cardType: '',
              workflowState: '',
              rank: '',
              links: [],
            },
            children: [],
            attachments: [],
          };
          cardDetailsByIdStub.withArgs('json-content-card').returns(jsonCard);

          const macro = `{{#include}}"cardKey": "json-content-card", "whitespace": "trim", "title": "exclude"{{/include}}`;
          const result = await evaluateMacros(macro, {
            mode: 'static',
            checkout,
            cardKey: '',
            context: 'localApp',
          });

          // Content should be trimmed and not have leading/trailing whitespace
          expect(result).toEqual('{"key": "value", "number": 42}');
          expect(cardDetailsByIdStub.calledWith('json-content-card')).toEqual(
            true,
          );
        });

        it('includeMacro with whitespace="trim" and title="only" should trim title', async () => {
          const macro = `{{#include}}"cardKey": "test-card", "whitespace": "trim", "title": "only"{{/include}}`;
          const result = await evaluateMacros(macro, {
            mode: 'static',
            checkout,
            cardKey: '',
            context: 'localApp',
          });

          // Should only contain title, trimmed
          expect(result).to.match(/^\[\[test-card\]\]/);
          expect(result).toContain('= Test Card Title');
          expect(result).not.toContain(
            'This is test content for the included card.',
          );
        });
      });
      describe('escape option', () => {
        ['static', 'inject', 'staticSite'].forEach((mode) => {
          it(`includeMacro with escape="json" should escape JSON special characters [${mode}]`, async () => {
            const jsonCard: Card = {
              key: 'json-escape-card',
              content: 'Content with "quotes" and \\ backslash\nand newline',
              parent: ROOT,
              metadata: {
                title: 'JSON Escape Card',
                cardType: '',
                workflowState: '',
                rank: '',
                links: [],
              },
              children: [],
              attachments: [],
            };
            cardDetailsByIdStub.withArgs('json-escape-card').returns(jsonCard);

            const macro = `{{#include}}"cardKey": "json-escape-card", "title": "exclude", "whitespace": "trim", "escape": "json"{{/include}}`;
            const result = await evaluateMacros(macro, {
              mode: mode as Mode,
              checkout,
              cardKey: '',
              context: 'localApp',
            });

            // JSON escaping: quotes become \", backslash becomes \\, newline becomes \n
            expect(result).toEqual(
              'Content with \\"quotes\\" and \\\\ backslash\\nand newline',
            );
          });

          it(`includeMacro with escape="csv" should escape CSV special characters [${mode}]`, async () => {
            const csvCard: Card = {
              key: 'csv-escape-card',
              content: 'Content with "quotes" inside',
              parent: ROOT,
              metadata: {
                title: 'CSV Escape Card',
                cardType: '',
                workflowState: '',
                rank: '',
                links: [],
              },
              children: [],
              attachments: [],
            };
            cardDetailsByIdStub.withArgs('csv-escape-card').returns(csvCard);

            const macro = `{{#include}}"cardKey": "csv-escape-card", "title": "exclude", "whitespace": "trim", "escape": "csv"{{/include}}`;
            const result = await evaluateMacros(macro, {
              mode: mode as Mode,
              checkout,
              cardKey: '',
              context: 'localApp',
            });

            // CSV escaping: quotes become doubled
            expect(result).toEqual('Content with ""quotes"" inside');
          });

          it(`includeMacro with escape="csv" should handle multiple quotes [${mode}]`, async () => {
            const csvCard: Card = {
              key: 'csv-multi-quote-card',
              content: '"""triple quotes"""',
              parent: ROOT,
              metadata: {
                title: 'CSV Multi Quote Card',
                cardType: '',
                workflowState: '',
                rank: '',
                links: [],
              },
              children: [],
              attachments: [],
            };
            cardDetailsByIdStub
              .withArgs('csv-multi-quote-card')
              .returns(csvCard);

            const macro = `{{#include}}"cardKey": "csv-multi-quote-card", "title": "exclude", "whitespace": "trim", "escape": "csv"{{/include}}`;
            const result = await evaluateMacros(macro, {
              mode: mode as Mode,
              checkout,
              cardKey: '',
              context: 'localApp',
            });

            // Each quote should be doubled
            expect(result).toEqual('""""""triple quotes""""""');
          });
        });

        it('includeMacro without escape option should not escape content', async () => {
          const plainCard: Card = {
            key: 'plain-card',
            content: 'Content with "quotes" and newline\nhere',
            parent: ROOT,
            metadata: {
              title: 'Plain Card',
              cardType: '',
              workflowState: '',
              rank: '',
              links: [],
            },
            children: [],
            attachments: [],
          };
          cardDetailsByIdStub.withArgs('plain-card').returns(plainCard);

          const macro = `{{#include}}"cardKey": "plain-card", "title": "exclude", "whitespace": "trim"{{/include}}`;
          const result = await evaluateMacros(macro, {
            mode: 'static',
            checkout,
            cardKey: '',
            context: 'localApp',
          });

          // No escaping should occur
          expect(result).toEqual('Content with "quotes" and newline\nhere');
        });
      });
    });
    describe('xrefMacro', () => {
      let cardDetailsByIdStub: sinon.SinonStub;
      let treeOfStub: sinon.SinonStub;
      beforeEach(() => {
        const tree = {
          node: () => undefined as Card | undefined,
        };
        cardDetailsByIdStub = stub(tree, 'node');
        treeOfStub = stub(checkout, 'treeOf').returns(tree as never);

        const baseCard: Card = {
          key: '',
          content: '',
          parent: ROOT,
          metadata: {
            title: '',
            cardType: '',
            workflowState: '',
            rank: '',
            links: [],
          },
          children: [],
          attachments: [],
        };

        const testCard = structuredClone(baseCard);
        testCard.key = 'xref-test-card';
        testCard.content = 'This is a test card for xref.';
        testCard.metadata!.title = 'Test Card for Cross Reference';

        cardDetailsByIdStub.withArgs('xref-test-card').returns(testCard);
      });
      afterEach(() => {
        cardDetailsByIdStub.restore();
        treeOfStub.restore();
      });

      [
        {
          mode: 'static',
          expected: '<<xref-test-card>>',
        },
        {
          mode: 'inject',
          expected: 'link:/cards/xref-test-card[Test Card for Cross Reference]',
        },
        {
          mode: 'staticSite',
          expected: 'xref:xref-test-card.adoc[]',
        },
      ].forEach(({ mode, expected }) => {
        it(`xrefMacro ${mode} (success)`, async () => {
          const macro = `{{#xref}}"cardKey": "xref-test-card"{{/xref}}`;
          const result = await evaluateMacros(macro, {
            mode: mode as Mode,
            checkout,
            cardKey: '',
            context: 'localApp',
          });

          expect(result).toEqual(expected);
          expect(cardDetailsByIdStub.calledWith('xref-test-card')).toEqual(
            true,
          );
        });
      });

      it.each(['static', 'staticSite'] as const)(
        'xrefMacro %s with non-existent card should return warning message',
        async (mode) => {
          const macro = `{{#xref}}"cardKey": "non-existent-card"{{/xref}}`;
          const result = await evaluateMacros(macro, {
            mode,
            checkout,
            cardKey: '',
            context: 'localApp',
          });

          expect(result).toContain('.Macro Error');
          expect(result).toContain('Card key non-existent-card not found');

          // Should have attempted to fetch the non-existent card
          expect(cardDetailsByIdStub.calledWith('non-existent-card')).toEqual(
            true,
          );
        },
      );

      it('xrefMacro error in the middle of text renders warning as its own block', async () => {
        const content = `tekstiä {{#xref}}"cardKey": "non-existent-card"{{/xref}} lisää tekstiä`;
        const result = await evaluateMacros(content, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });

        expect(result).toContain('.Macro Error');
        // The admonition must be separated from the preceding text by a blank
        // line, otherwise adoc renders '[WARNING]' as literal inline text
        expect(result).toContain('tekstiä\n\n[WARNING]\n');
        // The text after the macro must not start with whitespace, otherwise
        // adoc renders it as a literal block
        expect(result).toMatch(/====\n+lisää tekstiä/);
      });

      it('xrefMacro with wrong schema should return warning message', async () => {
        const macro = `{{#xref}}"invalidProperty": "test-value"{{/xref}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });

        expect(result).toContain('.Macro Error');
      });

      it('xrefMacro with missing cardKey should return warning message', async () => {
        const macro = `{{#xref}}{{/xref}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: '',
          context: 'localApp',
        });

        expect(result).toContain('.Macro Error');
      });
    });
    describe('imageMacro', () => {
      it('imageMacro static mode (success)', async () => {
        const macro = `{{#image}}"fileName": "the-needle.heic"{{/image}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: 'decision_1',
          context: 'localApp',
        });

        expect(result).to.match(/^image::data:image\/heic;base64,/);
      });

      it('imageMacro inject mode (success)', async () => {
        const macro = `{{#image}}"fileName": "the-needle.heic"{{/image}}`;
        const result = await evaluateMacros(macro, {
          mode: 'inject',
          checkout,
          cardKey: 'decision_1',
          context: 'localApp',
        });

        expect(result).toEqual(
          'image::/api/projects/decision/cards/decision_1/a/the-needle.heic[]',
        );
      });

      it('imageMacro exportSite mode (success)', async () => {
        const macro = `{{#image}}"fileName": "the-needle.heic"{{/image}}`;
        const result = await evaluateMacros(macro, {
          mode: 'staticSite',
          checkout,
          cardKey: 'decision_1',
          context: 'localApp',
        });

        expect(result).toEqual(
          'image::/api/projects/decision/cards/decision_1/a/the-needle.heic[]',
        );
      });

      it('imageMacro with cardKey parameter (success)', async () => {
        const macro = `{{#image}}"fileName": "the-needle.heic", "cardKey": "decision_1"{{/image}}`;
        const result = await evaluateMacros(macro, {
          mode: 'inject',
          checkout,
          cardKey: 'decision_5',
          context: 'localApp',
        });

        expect(result).toEqual(
          'image::/api/projects/decision/cards/decision_1/a/the-needle.heic[]',
        );
      });

      it('imageMacro with alt and title attributes', async () => {
        const macro = `{{#image}}"fileName": "the-needle.heic", "alt": "Test image", "title": "A test needle image"{{/image}}`;
        const result = await evaluateMacros(macro, {
          mode: 'inject',
          checkout,
          cardKey: 'decision_1',
          context: 'localApp',
        });

        expect(result).toEqual(
          'image::/api/projects/decision/cards/decision_1/a/the-needle.heic[alt="Test image",title="A test needle image"]',
        );
      });
      for (const mode of ['static', 'inject', 'staticSite'] as const) {
        it(`imageMacro with non-existent fileName should report macro error (${mode} mode)`, async () => {
          const missingFile = 'non-existent-file-123.png';
          const macro = `{{#image}}"fileName": "${missingFile}"{{/image}}`;
          const result = await evaluateMacros(macro, {
            mode,
            checkout,
            cardKey: 'decision_1',
            context: 'localApp',
          });

          expect(result).toContain('.Macro Error');
          expect(result).toContain(missingFile);
          expect(result.toLowerCase()).toContain('not found in card');
        });
      }
      it('imageMacro inject mode with non-existent card should return warning message', async () => {
        const macro = `{{#image}}"fileName": "any.png", "cardKey": "non-existent-card"{{/image}}`;
        const result = await evaluateMacros(macro, {
          mode: 'inject',
          checkout,
          cardKey: 'decision_1',
          context: 'localApp',
        });
        expect(result).toContain('.Macro Error');
        expect(result).toContain(
          "Card 'non-existent-card' does not exist in the project",
        );
      });

      it('imageMacro with non-existent card should return warning message', async () => {
        const macro = `{{#image}}"fileName": "test.png", "cardKey": "non-existent-card"{{/image}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: 'decision_1',
          context: 'localApp',
        });

        expect(result).toContain('.Macro Error');
        expect(result).toContain(
          "Card 'non-existent-card' does not exist in the project",
        );
      });

      it('imageMacro with non-existent file should return warning message', async () => {
        const macro = `{{#image}}"fileName": "non-existent-image.png"{{/image}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: 'decision_5',
          context: 'localApp',
        });

        expect(result).toContain('.Macro Error');
        expect(result).toContain(
          "Attachment file 'non-existent-image.png' not found in card 'decision_5'",
        );
      });

      it('imageMacro with wrong schema should return warning message', async () => {
        const macro = `{{#image}}"invalidProperty": "test-value"{{/image}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: 'decision_5',
          context: 'localApp',
        });

        expect(result).toContain('.Macro Error');
      });

      it('imageMacro with missing fileName should return warning message', async () => {
        const macro = `{{#image}}{{/image}}`;
        const result = await evaluateMacros(macro, {
          mode: 'static',
          checkout,
          cardKey: 'decision_5',
          context: 'localApp',
        });

        expect(result).toContain('.Macro Error');
      });
    });
  });
  describe('validate macros', () => {
    beforeAll(async () => {
      mkdirSync(testDir, { recursive: true });
      await copyDir('test/test-data/', testDir);
      checkout = getTestProject(decisionRecordsPath);
      await checkout.populateCaches();
      await checkout.calculationEngine.generate();
    });

    afterAll(() => {
      setTimeout(() => {
        rmSync(testDir, { recursive: true, force: true });
      }, 5000);
    });
    it('validate macros (success)', async () => {
      // this should not throw an error
      const result = await evaluateMacros(validAdoc, {
        mode: 'validate',
        checkout,
        cardKey: '',
        context: 'localApp',
      });
      expect(result).to.not.equal(null);
    });
    it('validate macros - failure', async () => {
      await expect(
        evaluateMacros(invalidAdoc, {
          mode: 'validate',
          checkout,
          cardKey: '',
          context: 'localApp',
        }),
      ).rejects.toThrow();
    });
  });
  describe('registerMacros', () => {
    it('registerMacros (success)', async () => {
      const handlebars = Handlebars.create();
      await registerMacros(
        handlebars,
        {
          mode: 'inject',
          checkout,
          cardKey: '',
          context: 'localApp',
        },
        new TaskQueue(),
      );
      expect(handlebars.helpers).to.have.property('createCards');
      expect(handlebars.helpers).to.have.property('scoreCard');
      expect(handlebars.helpers).to.have.property('report');
    });
  });
  describe('adoc helpers', () => {
    it('createAdmonition (success)', () => {
      const result = createAdmonition('WARNING', 'test-title', 'test-content');
      expect(result).toEqual(
        '[WARNING]\n.test-title\n====\ntest-content\n====\n\n',
      );
    });
  });
});

describe('createMacro', () => {
  it('should create a macro with empty options', () => {
    const result = createMacro('scoreCard', {});
    expect(result).toEqual('{{#scoreCard}}{{/scoreCard}}');
  });
  it('should create a macro with non-empty options', () => {
    const result = createMacro('scoreCard', { foo: 'bar', num: 42 });
    expect(result).toEqual('{{#scoreCard}}"foo":"bar","num":42{{/scoreCard}}');
  });
  it('should handle options with nested objects', () => {
    const result = createMacro('scoreCard', { a: { b: 1 } });
    expect(result).toEqual('{{#scoreCard}}"a":{"b":1}{{/scoreCard}}');
  });
});
