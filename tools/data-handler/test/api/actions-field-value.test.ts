// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// addFieldValue and removeFieldValue: what they write to a list field and
// what they refuse.

import { describe, expect, it } from 'vitest';

import { DHValidationError } from '../../src/shared/exceptions/index.js';
import {
  flow,
  metadataOf,
  projects,
  snapshot,
} from '../domain/cards/fixture.js';

const open = projects();

const field = (name: string) => `proj/fieldTypes/${name}`;

// Cards A, whose tags have the value 'old' that the field type lacks, twice,
// B, with no tags and an empty list, and C, whose tags are no list; a template
// card. 'free' is a list of any text, 'calc'
// a calculated list that may be overridden.
const spec = {
  prefix: 'proj',
  workflows: [flow],
  fieldTypes: [
    { name: 'tags', dataType: 'list', enumValues: ['a', 'b', 'c', '1'] },
    { name: 'free', dataType: 'list' },
    { name: 'calc', dataType: 'list', enumValues: ['a', 'b'] },
    { name: 'text', dataType: 'shortText' },
    { name: 'elsewhere', dataType: 'list' },
  ],
  cardTypes: [
    {
      name: 'page',
      customFields: [
        { name: 'tags' },
        { name: 'free' },
        { name: 'calc', isCalculated: true, enableOverride: true },
        { name: 'text' },
      ],
    },
  ],
  templates: [{ name: 't', cards: [{ title: 'T' }] }],
  cards: [
    { title: 'A', fields: { [field('tags')]: ['b', 'old', 'a', 'old'] } },
    { title: 'B', fields: { [field('free')]: [] } },
    { title: 'C', fields: { [field('tags')]: 'a' } },
  ],
};

async function openProject(calculation = '') {
  const project = await open({
    ...spec,
    calculations: { rules: calculation },
  });
  const [a, b, c] = project.keys;
  const [tpl] = project.templateKeys['proj/templates/t'];
  // Programs are written with A, B, C, TPL, TAGS, FREE and CALC standing for
  // the card keys and the field names.
  const names: Record<string, string> = {
    A: a,
    B: b,
    C: c,
    TPL: tpl,
    TAGS: `"${field('tags')}"`,
    FREE: `"${field('free')}"`,
    CALC: `"${field('calc')}"`,
  };
  const run = (program: string) =>
    project.ws.cards.runAction(a, [
      program.replace(/\b(A|B|C|TPL|TAGS|FREE|CALC)\b/g, (name) => names[name]),
    ]);
  const values = async (key: string, name: string) =>
    (await metadataOf(project.ws, key))[field(name)];
  return { ...project, a, b, run, values };
}

describe('a list field', () => {
  // [name, program, the tags of A after it, the tags of B after it]
  it.each<[string, string, unknown, unknown]>([
    [
      'gets an added value last',
      'addFieldValue(A, TAGS, "c").',
      ['b', 'old', 'a', 'old', 'c'],
      undefined,
    ],
    [
      'gets its first value',
      'addFieldValue(B, TAGS, "c").',
      ['b', 'old', 'a', 'old'],
      ['c'],
    ],
    [
      'gets several values in the order of the atoms',
      'addFieldValue(B, TAGS, ("c"; "a")).',
      ['b', 'old', 'a', 'old'],
      ['a', 'c'],
    ],
    [
      'gets one value written as an integer and as a string once',
      'addFieldValue(B, TAGS, 1). addFieldValue(B, TAGS, "1").',
      ['b', 'old', 'a', 'old'],
      ['1'],
    ],
    [
      'loses a removed value and keeps the rest in order',
      'removeFieldValue(A, TAGS, "b").',
      ['old', 'a', 'old'],
      undefined,
    ],
    [
      'loses every copy of a value the field type lacks',
      'removeFieldValue(A, TAGS, "old").',
      ['b', 'a'],
      undefined,
    ],
    [
      'has no key once its last value is removed',
      'removeFieldValue(A, TAGS, ("a"; "b"; "old")).',
      undefined,
      undefined,
    ],
    [
      'is set to an exact list by adding and removing',
      `want("a"; "c").
       addFieldValue(A, TAGS, V) :- want(V).
       removeFieldValue(A, TAGS, V) :- field(A, TAGS, V), not want(V).`,
      ['a', 'c'],
      undefined,
    ],
  ])('%s', async (_name, program, tagsOfA, tagsOfB) => {
    const { a, b, run, values } = await openProject();

    await run(program);

    expect(await values(a, 'tags')).toEqual(tagsOfA);
    expect(await values(b, 'tags')).toEqual(tagsOfB);
  });

  it('takes any text if its field type has no values', async () => {
    const { b, run, values } = await openProject();

    await run('addFieldValue(B, FREE, "any, text").');

    expect(await values(b, 'free')).toEqual(['any, text']);
  });

  // A text field 'x,' that becomes a list has an empty value.
  it('loses an empty value it has', async () => {
    const { ws, b, run, values } = await openProject();
    await ws.cards.editField(b, field('free'), ['x', '']);

    await run('removeFieldValue(B, FREE, V) :- field(B, FREE, V), V != "x".');

    expect(await values(b, 'free')).toEqual(['x']);
  });

  it('is not written for a value it has, or lacks, already', async () => {
    const { path, run } = await openProject(
      `editingFieldDenied(C, "${field('tags')}", "locked") :- projectCard(C).`,
    );
    const before = snapshot(path);

    await run(
      'addFieldValue(A, TAGS, ("a"; "old")). removeFieldValue(A, TAGS, "c"). removeFieldValue(B, TAGS, "a"). setField(B, FREE, null).',
    );

    expect(snapshot(path)).toEqual(before);
  });

  it('is not changed if a rule denies editing it', async () => {
    const { path, run } = await openProject(
      `editingFieldDenied(C, "${field('tags')}", "locked") :- projectCard(C).`,
    );
    const before = snapshot(path);

    await expect(run('addFieldValue(A, TAGS, "c").')).rejects.toThrow(/locked/);

    expect(snapshot(path)).toEqual(before);
  });

  it('can be cleared if it is calculated', async () => {
    const { ws, b, run, values } = await openProject();
    await ws.cards.editField(b, field('calc'), ['a']);

    await run('setField(B, CALC, "").');

    expect(await values(b, 'calc')).toBeUndefined();
  });
});

describe('a refused change of a list field', () => {
  it.each<[string, string, RegExp]>([
    [
      'an added value the field type lacks',
      'addFieldValue(B, TAGS, "old").',
      /"old" is not a value of list field 'proj\/fieldTypes\/tags' of card/,
    ],
    [
      'a removed value neither the field type nor the card has',
      'removeFieldValue(A, TAGS, "typo").',
      /"typo" is not a value of list field/,
    ],
    ['null', 'addFieldValue(A, FREE, null).', /cannot be empty$/],
    ['an empty string', 'removeFieldValue(A, FREE, "").', /cannot be empty$/],
    [
      'a stored value that is no list',
      'addFieldValue(C, TAGS, "b").',
      /the value of list field 'proj\/fieldTypes\/tags' of card '.*' is not a list; clear it with setField first$/,
    ],
    [
      'a field that is no list',
      `addFieldValue(A, "${field('text')}", "x").`,
      /field 'proj\/fieldTypes\/text' is not a list field; use setField$/,
    ],
    [
      'the title',
      'addFieldValue(A, "title", "x").',
      /field 'title' is not a custom field of card type/,
    ],
    [
      'a field the card type lacks',
      `addFieldValue(A, "${field('elsewhere')}", "x").`,
      /is not a custom field of card type 'proj\/cardTypes\/page'/,
    ],
    [
      'a calculated field, also with override',
      'addFieldValue(A, CALC, "a").',
      /the values of calculated field 'proj\/fieldTypes\/calc' cannot be changed$/,
    ],
    [
      'a template card',
      'removeFieldValue(TPL, TAGS, "a").',
      /is a template card$/,
    ],
    [
      'a value both added and removed',
      'addFieldValue(A, TAGS, 1). removeFieldValue(A, TAGS, "1").',
      /the value '1' of field 'proj\/fieldTypes\/tags' of card '.*' is both added and removed$/,
    ],
    [
      'a list both cleared and added to',
      'setField(A, TAGS, null). addFieldValue(A, TAGS, "c").',
      /field 'proj\/fieldTypes\/tags' of card '.*' is both cleared and changed$/,
    ],
    [
      'a list both cleared and removed from',
      'setField(A, TAGS, ""). removeFieldValue(A, TAGS, "a").',
      /is both cleared and changed$/,
    ],
  ])('%s', async (_name, program, reason) => {
    const { path, run } = await openProject();
    const before = snapshot(path);

    const error = await run(program).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DHValidationError);
    expect((error as Error).message).toMatch(reason);
    expect(snapshot(path)).toEqual(before);
  });
});
