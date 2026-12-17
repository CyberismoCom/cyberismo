// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, expect, describe, it } from 'vitest';
import ClingoParser, {
  decodeClingoValue,
} from '../../../src/infra/engine/clingo-parser.js';
import { encodeClingoValue } from '../../../src/infra/engine/clingo-fact-builder.js';

const encodingTests = [
  ['\n', '\\n'],
  ['\\', '\\\\'],
  ['"', '\\"'],
];

const fieldTypeTests = [
  ['shortText', 'test', 'test'],
  ['longText', 'test2', 'test2'],
  ['person', 'test3@cyberismo.com', 'test3@cyberismo.com'],
  ['date', new Date(100).toISOString(), new Date(100).toISOString()],
  ['dateTime', new Date(100).toISOString(), new Date(100).toISOString()],
  ['number', '4324.432', 4324.432],
  ['integer', '3242', 3242],
  ['boolean', 'true', true],
  ['boolean', 'false', false],
] as const;

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('ClingoParser', () => {
  const parser = new ClingoParser();

  it.each(encodingTests)(
    'should encode special value %s to %s',
    (input, expected) => {
      expect(encodeClingoValue(input)).toBe(expected);
    },
  );

  it.each(encodingTests)(
    'should decode special value %s to %s',
    (input, expected) => {
      expect(decodeClingoValue(expected)).toBe(input);
    },
  );

  it('should parse query_error correctly with 4 params', async () => {
    const input =
      'queryError("An error occurred", "param1", "param2", "param3", "param4")';
    const result = await parser.parseInput(input);
    expect(result.error).toBe(
      'An error occurred param1, param2, param3, param4',
    );
  });

  it('should parse query_error correctly with 0 params', async () => {
    const input = 'queryError("An error occurred")';
    const result = await parser.parseInput(input);
    expect(result.error).toBe('An error occurred');
  });

  it('should parse result correctly', async () => {
    const input = 'result("key1")';
    const result = await parser.parseInput(input);
    expect(result.results).toHaveLength(1);
    expect(result.results[0].key).toBe('key1');
  });

  it('should parse childResult correctly', async () => {
    const input =
      'result("parentKey")\nchildResult("parentKey", "childKey", "results")';
    const result: any = await parser.parseInput(input);
    expect(result.results).toHaveLength(1);
    expect(result.results[0].key).toBe('parentKey');
    expect(result.results[0].results).toHaveLength(1);
    expect(result.results[0].results[0].key).toBe('childKey');
  });

  it('should parse childResult correctly with different collection', async () => {
    const input =
      'result("parentKey")\nchildResult("parentKey", "childKey", "results2")';
    const result: any = await parser.parseInput(input);
    expect(result.results).toHaveLength(1);
    expect(result.results[0].key).toBe('parentKey');
    expect(result.results[0].results2).toHaveLength(1);
    expect(result.results[0].results2[0].key).toBe('childKey');
  });

  it('should parse field correctly', async () => {
    const input = `result("key1")\nfield("key1", "fieldName", "${encodeClingoValue('fieldValue')}", "shortText")`;
    const result = await parser.parseInput(input);
    expect(result.results[0].fieldName).toBe('fieldValue');
  });

  fieldTypeTests.forEach((test) => {
    const [type, value, expected] = test;
    it(`should parse field with type ${type} correctly`, async () => {
      const fieldValue = encodeClingoValue(value.toString());
      const input = `result("key1")\nfield("key1", "fieldName", "${fieldValue}", "${type}")`;
      const result = await parser.parseInput(input);
      expect(result.results[0].fieldName).toEqual(expected);
    });
  });
  it('should parse field correctly which has special characters', async () => {
    const fieldValue = 'fieldValueä)"()="()()()=\n';
    const input = `result("key1")\nfield("key1", "fieldName", "${encodeClingoValue(fieldValue)}", "shortText")`;
    const result = await parser.parseInput(input);
    expect(result.results[0].fieldName).toBe(fieldValue);
  });

  it('should parse field correctly when last argument is an empty string', async () => {
    const fieldValue = '';
    const input = `result("key1")\nfield("key1", "fieldName", "${encodeClingoValue(fieldValue)}", "shortText")`;
    const result = await parser.parseInput(input);
    expect(result.results[0].fieldName).toBe(fieldValue);
  });
  it('should parse childResultCollection correctly', async () => {
    const input = `result("key1")\nchildResultCollection("key1", "list")`;
    const result = await parser.parseInput(input);
    expect(result.results[0].list).toBeInstanceOf(Array);
    expect(result.results[0].list).toHaveLength(0);
  });
  it('should parse childResultCollection correctly with items', async () => {
    const input = `result("key1")\nchildResultCollection("key1", "list")\nchildResult("key1", "item1", "list")\nfield("item1", "field", "${encodeClingoValue('item1')}", "shortText")`;
    const result: any = await parser.parseInput(input);
    expect(result.results[0].list).toBeInstanceOf(Array);
    expect(result.results[0].list).toHaveLength(1);
    expect(result.results[0].list[0].field).toBe('item1');
  });
  it('should parse childResultCollection correctly with items in a stringList', async () => {
    const input = `result("key1")\nchildResultCollection("key1", "list")\nfield("key1", "list", "${encodeClingoValue('item1')}", "stringList")`;
    const result: any = await parser.parseInput(input);
    expect(result.results[0].list).toBeInstanceOf(Array);
    expect(result.results[0].list).toHaveLength(1);
    expect(result.results[0].list[0]).toBe('item1');
  });

  it('should parse order correctly', async () => {
    const input = 'result("key1")\norder("1", "results", "0", "field", "ASC")';
    const result = await parser.parseInput(input);
    expect(result.results).toHaveLength(1);
  });

  it('should handle multiple results correctly when sorting', async () => {
    const input = `
            result("key1")
            result("key2")
            field("key1", "field", "${encodeClingoValue('b')}", "shortText")
            field("key2", "field", "${encodeClingoValue('a')}", "shortText")
            order("1", "results", "0", "field", "ASC")`;
    const result = await parser.parseInput(input);

    expect(result.results).toHaveLength(2);
    expect(result.results[0].field).toBe('a');
    expect(result.results[1].field).toBe('b');
  });

  it('should handle multiple results correctly when sorting in reverse', async () => {
    const input = `
            result("key1")
            result("key2")
            field("key1", "field", "${encodeClingoValue('a')}", "shortText")
            field("key2", "field", "${encodeClingoValue('b')}", "shortText")
            order("1", "results", "0", "field", "DESC")`;
    const result = await parser.parseInput(input);

    expect(result.results).toHaveLength(2);
    expect(result.results[1].field).toBe('a');
    expect(result.results[0].field).toBe('b');
  });

  it('should handle order on multiple levels correctly', async () => {
    const input = `
        result("key1")
        childResult("key1", "key2", "results")
        field("key2", "field", "${encodeClingoValue('b')}", "shortText")
        childResult("key1", "key3", "results")
        field("key3", "field", "${encodeClingoValue('a')}", "shortText")
        childResult("key1", "key4", "results")
        field("key4", "field", "${encodeClingoValue('c')}", "shortText")
        order(2, "results", 1, "field", "ASC")
    `;

    const result: any = await parser.parseInput(input);
    expect(result.results).toHaveLength(1);
    expect(result.results[0].results).toHaveLength(3);
    expect(result.results[0].results[0].field).toBe('a');
    expect(result.results[0].results[1].field).toBe('b');
    expect(result.results[0].results[2].field).toBe('c');
  });
  it('should handle order on multiple levels correctly in reverse', async () => {
    const input = `
        result("key1")
        childResult("key1", "key2", "results")
        field("key2", "field", "${encodeClingoValue('b')}", "shortText")
        childResult("key1", "key3", "results")
        field("key3", "field", "${encodeClingoValue('a')}", "shortText")
        childResult("key1", "key4", "results")
        field("key4", "field", "${encodeClingoValue('c')}", "shortText")
        order(2, "results", 1, "field", "DESC")
    `;

    const result: any = await parser.parseInput(input);
    expect(result.results).toHaveLength(1);
    expect(result.results[0].results).toHaveLength(3);
    expect(result.results[0].results[0].field).toBe('c');
    expect(result.results[0].results[1].field).toBe('b');
    expect(result.results[0].results[2].field).toBe('a');
  });

  it('should handle oreder on 4th level correctly', async () => {
    const input = `
        result("key1")
        childResult("key1", "key2", "results")
        childResult("key2", "key3", "results")
        childResult("key3", "key4", "results")
        field("key4", "field", "${encodeClingoValue('b')}", "shortText")
        childResult("key3", "key5", "results")
        field("key5", "field", "${encodeClingoValue('a')}", "shortText")
        childResult("key3", "key6", "results")
        field("key6", "field", "${encodeClingoValue('c')}", "shortText")
        order(4, "results", 1, "field", "ASC")
    `;

    const result: any = await parser.parseInput(input);
    expect(result.results).toHaveLength(1);
    expect(result.results[0].results).toHaveLength(1);
    expect(result.results[0].results[0].results).toHaveLength(1);
    expect(result.results[0].results[0].results[0].results).toHaveLength(3);
    expect(result.results[0].results[0].results[0].results[0].field).toBe('a');
    expect(result.results[0].results[0].results[0].results[1].field).toBe('b');
    expect(result.results[0].results[0].results[0].results[2].field).toBe('c');
  });

  it('should handle multiple commands correctly', async () => {
    const input = `
            result("key1")
            field("key1", "fieldName", "${encodeClingoValue('fieldValue')}", "shortText")
            order("1", "results", "0", "field", "ASC")
        `;
    const result = await parser.parseInput(input);
    expect(result.results).toHaveLength(1);
    const res = result.results[0];
    expect(res.fieldName).toBe('fieldValue');
  });
  it('should handle multiple parenthesis', async () => {
    const input = `
            result("key1")
            field("key1", "test", ("test", "testing something"), "shortText")
            field("key1", "test2", (("test1", test2), "testing something"), "shortText")
        `;
    const result = await parser.parseInput(input);
    expect(result.results).toHaveLength(1);

    const res = result.results[0];

    expect(res.key).toBe('key1');
    expect(res.test).toBe('(test, testing something)');
    expect(res.test2).toBe('((test1, test2), testing something)');
  });

  describe('childObject', () => {
    it('should parse childObject correctly', async () => {
      const input = `
        result("parentKey")
        field("childKey", "name", "${encodeClingoValue('childName')}", "shortText")
        childObject("parentKey", "childKey", "child")
      `;
      const result: any = await parser.parseInput(input);
      expect(result.results).toHaveLength(1);
      expect(result.results[0].key).toBe('parentKey');
      expect(result.results[0].child).toBeTypeOf('object');
      expect(result.results[0].child.key).toBe('childKey');
      expect(result.results[0].child.name).toBe('childName');
    });

    it('should handle multiple childObjects with different collections', async () => {
      const input = `
        result("parentKey")
        field("childKey1", "name", "${encodeClingoValue('child1')}", "shortText")
        field("childKey2", "name", "${encodeClingoValue('child2')}", "shortText")
        childObject("parentKey", "childKey1", "firstChild")
        childObject("parentKey", "childKey2", "secondChild")
      `;
      const result: any = await parser.parseInput(input);
      expect(result.results).toHaveLength(1);
      expect(result.results[0].key).toBe('parentKey');
      expect(result.results[0].firstChild).toBeTypeOf('object');
      expect(result.results[0].secondChild).toBeTypeOf('object');
      expect(result.results[0].firstChild.name).toBe('child1');
      expect(result.results[0].secondChild.name).toBe('child2');
    });

    it('should handle nested childObjects', async () => {
      const input = `
        result("grandparentKey")
        field("parentKey", "name", "${encodeClingoValue('parent')}", "shortText")
        field("childKey", "name", "${encodeClingoValue('child')}", "shortText")
        childObject("grandparentKey", "parentKey", "parent")
        childObject("parentKey", "childKey", "child")
      `;
      const result: any = await parser.parseInput(input);
      expect(result.results).toHaveLength(1);
      expect(result.results[0].key).toBe('grandparentKey');
      expect(result.results[0].parent).toBeTypeOf('object');
      expect(result.results[0].parent.name).toBe('parent');
      expect(result.results[0].parent.child).toBeTypeOf('object');
      expect(result.results[0].parent.child.name).toBe('child');
    });

    it('should handle childObject with complex field values', async () => {
      const input = `
        result("parentKey")
        field("childKey", "number", "42", "integer")
        field("childKey", "text", "${encodeClingoValue('complex\ntext')}", "shortText")
        field("childKey", "boolean", "true", "boolean")
        childObject("parentKey", "childKey", "child")
      `;
      const result: any = await parser.parseInput(input);
      expect(result.results).toHaveLength(1);
      expect(result.results[0].child).toBeTypeOf('object');
      expect(result.results[0].child.number).toBe(42);
      expect(result.results[0].child.text).toBe('complex\ntext');
      expect(result.results[0].child.boolean).toBe(true);
    });

    it('should handle deeply nested childObject and childResult relationships', async () => {
      const input = `
        result("rootKey")
        field("rootKey", "name", "${encodeClingoValue('root')}", "shortText")
        
        field("objectKey", "name", "${encodeClingoValue('object')}", "shortText")
        childObject("rootKey", "objectKey", "mainObject")
        
        field("resultKey1", "name", "${encodeClingoValue('result1')}", "shortText")
        field("resultKey2", "name", "${encodeClingoValue('result2')}", "shortText")
        childResult("objectKey", "resultKey1", "results")
        childResult("objectKey", "resultKey2", "results")
        
        field("nestedObjectKey", "name", "${encodeClingoValue('nested')}", "shortText")
        childObject("resultKey1", "nestedObjectKey", "nestedObject")
      `;
      const result: any = await parser.parseInput(input);

      // Check root level
      expect(result.results).toHaveLength(1);
      expect(result.results[0].key).toBe('rootKey');
      expect(result.results[0].name).toBe('root');

      // Check first level childObject
      expect(result.results[0].mainObject).toBeTypeOf('object');
      expect(result.results[0].mainObject.name).toBe('object');

      // Check second level childResult array
      expect(result.results[0].mainObject.results).toBeInstanceOf(Array);
      expect(result.results[0].mainObject.results).toHaveLength(2);
      expect(result.results[0].mainObject.results[0].name).toBe('result1');
      expect(result.results[0].mainObject.results[1].name).toBe('result2');

      // Check third level childObject
      expect(result.results[0].mainObject.results[0].nestedObject).toBeTypeOf(
        'object',
      );
      expect(result.results[0].mainObject.results[0].nestedObject.name).toBe(
        'nested',
      );
    });
  });
  describe('prototype pollution', () => {
    const polluted = 'polluted';

    afterEach(() => {
      delete (Object.prototype as any)[polluted];
    });

    it.each([
      ['field', `field("__proto__", "${polluted}", "yes", "shortText")`],
      [
        'childResultCollection',
        `childResultCollection("__proto__", "${polluted}")`,
      ],
      ['childResult', `childResult("__proto__", "child", "${polluted}")`],
      ['childObject', `childObject("__proto__", "child", "${polluted}")`],
    ])('should not write to Object.prototype via %s', async (_, input) => {
      await parser.parseInput(input);
      expect(Object.prototype).not.toHaveProperty(polluted);
    });

    it('should not change the prototype of a result via a field name', async () => {
      const input = `
        result("key1")
        field("key1", "__proto__", "yes", "stringList")
      `;
      const result = await parser.parseInput(input);
      expect(Object.getPrototypeOf(result.results[0])).toBe(Object.prototype);
    });
  });

  describe('exitCode', () => {
    it('reads the exit codes of the program', async () => {
      const result = await new ClingoParser().parseInput(
        'exitCode(0) result(r) exitCode(12)',
      );
      expect(result.exitCodes).toEqual([0, 12]);
    });

    it('does not read a longer name that ends with exitCode', async () => {
      const result = await new ClingoParser().parseInput(
        'otherexitCode(0) my_exitCode(10)',
      );
      expect(result.exitCodes).toBeUndefined();
    });

    it('reads a quoted value as no integer', async () => {
      const result = await new ClingoParser().parseInput('exitCode("0")');
      expect(result.exitCodes).toEqual([NaN]);
    });

    it.each([
      ['inside a string', 'diagnostic("exitCode(0)")'],
      ['inside a string after a space', 'diagnostic("see exitCode(0)")'],
      ['inside another atom', 'wrapper(exitCode(0))'],
      ['as a nested term', 'wrapper(a, exitCode(10))'],
      ['negated', '-exitCode(0)'],
    ])('does not read exitCode %s', async (_case, input) => {
      const result = await new ClingoParser().parseInput(input);
      expect(result.exitCodes).toBeUndefined();
    });

    it('reads a string that ends with an escaped backslash', async () => {
      const result = await new ClingoParser().parseInput(
        'exitCode("bad\\\\") exitCode(0)',
      );
      expect(result.exitCodes).toEqual([NaN, 0]);
    });

    it('reads an exit code after an atom with exitCode in a string', async () => {
      const result = await new ClingoParser().parseInput(
        'diagnostic("exitCode(0) \\"quoted\\"") exitCode(11)',
      );
      expect(result.exitCodes).toEqual([11]);
    });

    it('still reads the other keywords at the start of an atom only', async () => {
      const result = await new ClingoParser().parseInput(
        'myresult(a) result(b)',
      );
      expect(result.results.map((r) => r.key)).toEqual(['b']);
    });
  });
});
