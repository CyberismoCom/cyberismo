// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it, describe, beforeAll, afterAll } from 'vitest';

import { join } from 'node:path';
import { appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { copyDir } from '../../../src/shared/utils/file-utils.js';
import type { Checkout } from '../../../src/state/checkout/checkout.js';
import type { QueryResult } from '@cyberismo/model';
import Handlebars from 'handlebars';
import { lpFiles, pdfReport } from '@cyberismo/assets';
import { Queries } from '../../../src/api/queries.js';
import {
  LogicInternalError,
  LogicInvalidError,
} from '../../../src/infra/logic/logic-backend.js';
import { getTestProject } from '../../helpers/test-utils.js';
import { PERMIT_ALL } from '../../../src/api/authorization.js';

const expectedTree: QueryResult<'tree'>[] = [
  {
    key: 'decision_5',
    cardType: 'decision/cardTypes/simplepage',
    rank: '0|a',
    isHidden: false,
    children: [
      {
        key: 'decision_6',
        cardType: 'decision/cardTypes/decision',
        rank: '0|a',
        isHidden: false,
        title: 'Document Decisions with Decision Records',
      },
    ],
    title: 'Decision Records',
  },
];

describe('calculate', () => {
  const baseDir = import.meta.dirname;
  const testDir = join(baseDir, 'tmp-calculate-tests');
  const decisionRecordsPath = join(testDir, 'valid/decision-records');
  let checkout: Checkout;

  beforeAll(async () => {
    mkdirSync(testDir, { recursive: true });
    await copyDir('test/test-data/', testDir);
    checkout = getTestProject(decisionRecordsPath);
    await checkout.populateCaches();
    await checkout.calculationEngine.generate();
  });

  afterAll(() => {
    rmSync(testDir, { recursive: true, force: true });
  });
  it('run named queries successfully', async () => {
    const query = 'tree';

    const res = await checkout.calculationEngine.runQuery(query);

    // remove once select is fixed
    delete res[0].workflowState;
    delete res[0].children?.[0].workflowState;
    delete res[0].lastUpdated;
    delete res[0].children?.[0].lastUpdated;
    expect(res).toEqual(expectedTree);
  });
  it('run clingraph successfully', async () => {
    const res = await checkout.calculationEngine.runGraph(
      lpFiles.test.model,
      'viewAll.',
      'localApp',
    );

    expect(res).toContain('<svg');
  }, 20000);

  it('runWorkflowGraph renders the built-in workflow graph', async () => {
    const calculate = new Queries(checkout, PERMIT_ALL);
    const res = await calculate.runWorkflowGraph('decision/workflows/simple');
    expect(res).not.toBe('');
    const decoded = Buffer.from(res, 'base64').toString('utf-8');
    expect(decoded).toContain('<svg');
    // Workflow state names should be rendered into the SVG.
    expect(decoded).toContain('Created');
    expect(decoded).toContain('Approved');
  }, 20000);

  it('runWorkflowGraph emphasises the given currentState', async () => {
    const calculate = new Queries(checkout, PERMIT_ALL);
    const plain = await calculate.runWorkflowGraph('decision/workflows/simple');
    const highlighted = await calculate.runWorkflowGraph(
      'decision/workflows/simple',
      { currentState: 'Approved' },
    );
    expect(highlighted).not.toBe(plain);
    const decoded = Buffer.from(highlighted, 'base64').toString('utf-8');
    expect(decoded).toContain('<svg');
    expect(decoded).toContain('Approved');
  }, 20000);

  it('fails a query that does not parse as invalid when supplied, as internal when the project runs it', async () => {
    await expect(
      new Queries(checkout, PERMIT_ALL).runLogicProgram('result(X :- '),
    ).rejects.toThrow(LogicInvalidError);
    const error = await checkout.calculationEngine
      .runLogicProgram('result(X :- ')
      .catch((error: unknown) => error);
    expect(error).toBeInstanceOf(LogicInternalError);
    expect((error as LogicInternalError).errors.join()).toContain(
      'syntax error',
    );
  });

  describe('python functions', () => {
    it('concatenate a string, a number and a constant', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(
        'result(@concatenate("string", 1234, constant)).',
      );
      expect(res.results[0].key).toBe('string1234constant');
    });
    it('concatenate without parameters', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(
        'result(@concatenate()).',
      );
      expect(res.results[0].key).toBe('');
    });
    it('concatenate with 1 parameter', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(
        'result(@concatenate("parameter")).',
      );
      expect(res.results[0].key).toBe('parameter');
    });
    it('concatenate with 2 parameters', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(
        'result(@concatenate("one", "two")).',
      );
      expect(res.results[0].key).toBe('onetwo');
    });
    it('calculate daysSince 2024-01-01', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(
        'result(@daysSince("2024-01-01")).',
      );
      expect(Number(res.results[0].key)).greaterThan(365);
    });
    it('calculate daysSince "2022-01-15T17:08:50.716Z"', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(
        'result(@daysSince("2022-01-01T17:08:50.716Z")).',
      );
      expect(Number(res.results[0].key)).greaterThan(1000);
    });
    it('daysSince of an invalid date should be zero', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(
        'result(@daysSince("23232323")).',
      );
      expect(Number(res.results[0].key)).toBe(0);
    });
    it('daysSince of a number date should be zero', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(
        'result(@daysSince(1)).',
      );
      expect(Number(res.results[0].key)).toBe(0);
    });
    it('the length of today() should be 10', async () => {
      const res =
        await checkout.calculationEngine.runLogicProgram('result(@today()).');
      expect(res.results[0].key.length).toBe(10);
    });
    it('wrapping a short string should yield the string itself', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(
        'result(@wrap("A short string")).',
      );
      expect(res.results[0].key).toBe('A short string');
    });
    it('wrapping a long string', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(
        'result(@wrap("This is a long string that would be too long as a title of a node in a graph")).',
      );
      expect(res.results[0].key).toBe(
        'This is a long string that<br/>would be too long as a<br/>title of a node in a graph',
      );
    });
    it('wrapping an empty string', async () => {
      const res =
        await checkout.calculationEngine.runLogicProgram('result(@wrap("")).');
      expect(res.results[0].key).toBe('');
    });
    it('wrapping an integer', async () => {
      const res =
        await checkout.calculationEngine.runLogicProgram('result(@wrap(5)).');
      expect(res.results[0].key).toBe('');
    });
    it('wrapping a string with &', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(
        'result(@wrap("this & that")).',
      );
      expect(res.results[0].key).toBe('this &amp; that');
    });
    it('wrapping a string with <', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(
        'result(@wrap("this < that")).',
      );
      expect(res.results[0].key).toBe('this &lt; that');
    });
    it('wrapping a string with >', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(
        'result(@wrap("this > that")).',
      );
      expect(res.results[0].key).toBe('this &gt; that');
    });
  });

  describe('context tests', () => {
    it('runLogicProgram should return different results based on context', async () => {
      const contextAwareProgram = `
        result("app-mode") :- localApp.
        result("exported-mode") :- exportedSite.
        result("document-mode") :- exportedDocument.
      `;

      const testCases = [
        { context: 'localApp' as const, expectedResult: 'app-mode' },
        { context: 'exportedSite' as const, expectedResult: 'exported-mode' },
        {
          context: 'exportedDocument' as const,
          expectedResult: 'document-mode',
        },
      ];

      for (const testCase of testCases) {
        const result = await checkout.calculationEngine.runLogicProgram(
          contextAwareProgram,
          testCase.context,
        );
        expect(result.results).toHaveLength(1);
        expect(result.results[0].key).toBe(testCase.expectedResult);
      }
    });
  });

  describe('resultField/3', () => {
    it('types a declared field type by its data type', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(`
        result(p).
        resultField(p, "decision/fieldTypes/finished", "true").
        resultField(p, "decision/fieldTypes/numberOfCommits", "3.5").
      `);
      expect(res.results[0]['decision/fieldTypes/finished']).toBe(true);
      expect(res.results[0]['decision/fieldTypes/numberOfCommits']).toBe(3.5);
    });

    it('outputs a declared list field type as a list', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(`
        result(p).
        resultField(p, "decision/fieldTypes/admins", "a").
        resultField(p, "decision/fieldTypes/admins", "b").
      `);
      const admins = res.results[0]['decision/fieldTypes/admins'] as {
        value: string;
      }[];
      expect(admins.map((admin) => admin.value).sort()).toEqual(['a', 'b']);
    });

    it('decorates a declared enum field type', async () => {
      const enumProject = getTestProject(
        join(testDir, 'valid/card-with-enum-field'),
      );
      await enumProject.populateCaches();
      await enumProject.calculationEngine.generate();
      const res = await enumProject.calculationEngine.runLogicProgram(`
        result(p).
        resultField(p, "enumf/fieldTypes/priority", "high").
      `);
      expect(res.results[0]['enumf/fieldTypes/priority']).toMatchObject({
        value: 'high',
        index: 2,
        displayValue: 'High',
      });
    });

    it('outputs an undeclared name as shortText', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(`
        result(p).
        resultField(p, "count", 5).
        resultField(p, "title", "x").
      `);
      expect(res.results[0].count).toBe('5');
      expect(res.results[0].title).toBe('x');
    });

    it('types a built-in name as shortText on a card key', async () => {
      // decision_5 has a knowledge-layer dataType(_, "lastUpdated", "dateTime")
      const res = await checkout.calculationEngine.runLogicProgram(`
        result(decision_5).
        resultField(decision_5, "lastUpdated", "x").
        resultField(decision_5, "seenType", Type) :-
            resultField(decision_5, "lastUpdated", _, Type).
      `);
      expect(res.results[0].seenType).toBe('shortText');
    });

    it('matches resultField/4 with shortText on an undeclared name', async () => {
      const program = (head: string) => `
        result(p).
        ${head}
      `;
      const withThree = await checkout.calculationEngine.runLogicProgram(
        program('resultField(p, "count", 5).'),
      );
      const withFour = await checkout.calculationEngine.runLogicProgram(
        program('resultField(p, "count", 5, "shortText").'),
      );
      expect(withThree).toEqual(withFour);
    });
  });

  describe('fields/N', () => {
    it('outputs two attributes with fields/5, without a selection', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(`
        result(p).
        fields(p, "a", 1, "b", "x").
      `);
      expect(res.results[0]).toMatchObject({ a: '1', b: 'x' });
    });

    it('outputs three attributes with fields/7, without a selection', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(`
        result(p).
        fields(p, "a", 1, "b", "x", "c", "y").
      `);
      expect(res.results[0]).toMatchObject({ a: '1', b: 'x', c: 'y' });
    });

    it('types attributes as resultField/3 does', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(`
        result(p).
        fields(p, "decision/fieldTypes/finished", "true", "progress", 40).
      `);
      expect(res.results[0]['decision/fieldTypes/finished']).toBe(true);
      expect(res.results[0].progress).toBe('40');
    });

    it('does not write knowledge-layer fields', async () => {
      const res = await checkout.calculationEngine.runLogicProgram(`
        result(p).
        fields(decision_5, "a", 1, "b", 2).
        resultField(p, "seen", V) :- field(decision_5, "a", V).
      `);
      expect(res.results[0].seen).toBeUndefined();
    });
  });
});

describe('urlPath calculated field', () => {
  const baseDir = import.meta.dirname;
  const testDir = join(baseDir, 'tmp-urlpath-tests');
  const decisionRecordsPath = join(testDir, 'valid/decision-records');
  let checkout: Checkout;

  beforeAll(async () => {
    mkdirSync(testDir, { recursive: true });
    await copyDir('test/test-data/', testDir);
    checkout = getTestProject(decisionRecordsPath);
    await checkout.populateCaches();
    await checkout.calculationEngine.generate();
  });

  afterAll(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it('computes an app-routable path for a project card', async () => {
    const res = await checkout.calculationEngine.runLogicProgram(
      'result(Path) :- field(decision_6, "urlPath", Path).',
    );
    expect(res.results).toHaveLength(1);
    expect(res.results[0].key).toBe('/projects/decision/cards/decision_6');
  });
});

describe('policy check failures in the card query', () => {
  const baseDir = import.meta.dirname;
  const testDir = join(baseDir, 'tmp-policy-check-tests');
  const decisionRecordsPath = testDir;
  let checkout: Checkout;

  beforeAll(async () => {
    mkdirSync(testDir, { recursive: true });
    await copyDir('test/test-data/valid/decision-records', testDir);
    appendFileSync(
      join(
        decisionRecordsPath,
        '.cards/local/calculations/test/calculation.lp',
      ),
      [
        'policyCheckFailure(decision_6, "cat", "no field", "msg").',
        'policyCheckFailure(decision_6, "cat", "with field", "msg", "decision/fieldTypes/x").',
        '',
      ].join('\n'),
    );
    checkout = getTestProject(decisionRecordsPath);
    await checkout.populateCaches();
    await checkout.calculationEngine.generate();
  });

  afterAll(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it('lists failures with and without a field name', async () => {
    const res = await checkout.calculationEngine.runQuery('card', 'localApp', {
      cardKey: 'decision_6',
    });
    expect(res).toHaveLength(1);
    const failures = res[0].policyChecks.failures.map(
      ({ category, title, errorMessage, fieldName }) => ({
        category,
        title,
        errorMessage,
        fieldName,
      }),
    );
    expect(failures).toHaveLength(2);
    expect(failures).toContainEqual({
      category: 'cat',
      title: 'no field',
      errorMessage: 'msg',
      fieldName: undefined,
    });
    expect(failures).toContainEqual({
      category: 'cat',
      title: 'with field',
      errorMessage: 'msg',
      fieldName: 'decision/fieldTypes/x',
    });
  });
});

describe('calculation validation on generate', () => {
  // The fixture contains broken calculations on disk, simulating invalid .lp
  // files arriving via git pull or hand-editing.
  const baseDir = import.meta.dirname;
  const testDir = join(baseDir, 'tmp-calculate-validation-tests');
  const projectPath = join(testDir, 'invalid/invalid-calculations');
  const brokenCalcName = 'mini/calculations/syntaxError';
  const validCalcName = 'mini/calculations/validCalc';
  let checkout: Checkout;

  beforeAll(async () => {
    mkdirSync(testDir, { recursive: true });
    await copyDir('test/test-data/', testDir);
    checkout = getTestProject(projectPath);
    await checkout.populateCaches();
  });

  afterAll(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it('skips a broken calculation and keeps queries working', async () => {
    // Guard against a vacuous pass: both fixture calculations must be
    // registered resources and the broken one's cached content invalid.
    const calculations = checkout.resources.calculations();
    const broken = calculations.find((c) => c.data?.name === brokenCalcName);
    expect(broken).toBeDefined();
    expect((await broken!.validateLogicProgram()).valid).toBe(false);
    expect(calculations.some((c) => c.data?.name === validCalcName)).toBe(true);

    await checkout.calculationEngine.generate();

    // Queries must not throw; a broken calculation registered under the
    // shared category would make every solve fail.
    await checkout.calculationEngine.runQuery('tree');

    // The valid calculation must still be part of the program set; this fails
    // if generate() starts skipping every calculation.
    const valid = await checkout.calculationEngine.runLogicProgram(
      'result(X) :- validCalcFact(X).',
    );
    expect(valid.results.map((r) => r.key)).toEqual(['42']);
  });
});

describe('card query enum field', () => {
  const baseDir = import.meta.dirname;
  const testDir = join(baseDir, 'tmp-card-query-enum-tests');
  let checkout: Checkout;

  beforeAll(async () => {
    mkdirSync(testDir, { recursive: true });
    await copyDir('test/test-data/valid/card-with-enum-field', testDir);
    checkout = getTestProject(testDir);
    await checkout.populateCaches();
    await checkout.calculationEngine.generate();
  });

  afterAll(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it('returns the value and enum values of an enum-valued custom field', async () => {
    const res = await checkout.calculationEngine.runQuery('card', 'localApp', {
      cardKey: 'enumf_1',
    });
    expect(res).toHaveLength(1);
    const field = res[0].fields.find(
      (f) => f.key === 'enumf/fieldTypes/priority',
    );
    expect(field).toMatchObject({
      dataType: 'enum',
      isCalculated: false,
      value: { value: 'high' },
      enumValues: [
        {
          enumValue: 'low',
          enumDisplayValue: 'Low',
          enumDescription: 'Can wait',
          index: 1,
        },
        {
          enumValue: 'high',
          enumDisplayValue: 'High',
          enumDescription: 'Do it now',
          index: 2,
        },
      ],
    });
  });

  it('returns the typed value and display value of an enum field in the PDF export query', async () => {
    const query = Handlebars.compile(pdfReport.query)({ cardKey: 'enumf_1' });
    const res = await checkout.calculationEngine.runLogicProgram(
      query,
      'exportedDocument',
    );
    expect(res.results).toHaveLength(1);
    // The exported card is the document, so it is not a chapter
    expect(res.results[0]).toMatchObject({ levelOffset: '0' });
    const field = res.results[0].fields.find(
      (f: { key: string }) => f.key === 'enumf/fieldTypes/priority',
    );
    expect(field).toMatchObject({
      key: 'enumf/fieldTypes/priority',
      value: { value: 'high', displayValue: 'High' },
    });
  });
});
