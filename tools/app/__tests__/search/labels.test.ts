// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import {
  fieldFilterLabel,
  fieldFilterValue,
  summary,
} from '@/pages/search/labels';
import translation from '@/locales/en/translation.json';

// The English strings, interpolated, without loading i18next.
const t = ((key: string, values: Record<string, unknown> = {}) => {
  const text = key
    .split('.')
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown>)[part],
      translation,
    ) as string;
  return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name]));
}) as unknown as TFunction;

const field = { on: 'field', name: 'due', dataType: 'date' } as const;

describe('filter labels', () => {
  it('names the first values and counts the rest', () => {
    expect(summary(t, 'Labels', [], 2)).toBe('Labels');
    expect(summary(t, 'Labels', ['a', 'b'], 2)).toBe('Labels: a, b');
    expect(summary(t, 'Card type', ['Page', 'Task', 'Bug'], 1)).toBe(
      'Card type: Page +2',
    );
  });

  it('reads a range with open ends', () => {
    expect(
      fieldFilterLabel(t, { ...field, between: ['2026-12-01', '2026-12-31'] }),
    ).toBe('due: 2026-12-01 – 2026-12-31');
    expect(
      fieldFilterLabel(t, { ...field, between: ['2026-12-01', null] }),
    ).toBe('due: from 2026-12-01');
    expect(
      fieldFilterLabel(t, {
        ...field,
        dataType: 'integer',
        between: [null, 5],
      }),
    ).toBe('due: up to 5');
  });

  it('reads yes, no and empty', () => {
    expect(
      fieldFilterLabel(t, { ...field, dataType: 'boolean', anyOf: [true] }),
    ).toBe('due: Yes');
    expect(fieldFilterLabel(t, { ...field, isEmpty: true })).toBe(
      'due is empty',
    );
  });

  it('reads a value without the field name, for the phone sheet', () => {
    expect(
      fieldFilterValue(t, { ...field, between: ['2026-12-01', null] }),
    ).toBe('from 2026-12-01');
    expect(
      fieldFilterValue(t, { ...field, dataType: 'integer', between: [1, 5] }),
    ).toBe('1 – 5');
    expect(
      fieldFilterValue(
        t,
        { ...field, dataType: 'enum', anyOf: ['a', 'b', 'c'] },
        {
          value: 'due',
          label: 'Due',
          dataType: 'enum',
          values: [{ value: 'a', label: 'A' }],
        },
      ),
    ).toBe('A, b, c');
    expect(fieldFilterValue(t, { ...field, isEmpty: true })).toBe('No value');
  });
});
