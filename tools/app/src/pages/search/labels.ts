// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { TFunction } from 'i18next';
import type { FieldOption } from '@cyberismo/model';
import type { FieldFilter } from './url';

/** A label with the first values, and how many more there are. */
export function summary(
  t: TFunction,
  name: string,
  values: string[],
  shown: number,
) {
  if (!values.length) return name;
  const first = values.slice(0, shown).join(', ');
  return values.length > shown
    ? t('search.summaryMore', {
        name,
        values: first,
        count: values.length - shown,
      })
    : t('search.summary', { name, values: first });
}

/** One value of a field filter as the field names it. */
const valueLabel = (
  t: TFunction,
  value: string | boolean,
  field?: FieldOption,
) =>
  typeof value === 'boolean'
    ? t(value ? 'yes' : 'no')
    : (field?.values?.find((v) => v.value === value)?.label ?? value);

/** How a field filter reads on its chip and in the no-match view. */
export function fieldFilterLabel(
  t: TFunction,
  filter: FieldFilter,
  field?: FieldOption,
) {
  const name = field?.label ?? filter.name;
  if ('isEmpty' in filter) return t('search.isEmpty', { field: name });
  if ('anyOf' in filter)
    return summary(
      t,
      name,
      filter.anyOf.map((value) => valueLabel(t, value, field)),
      2,
    );
  const [from, to] = filter.between;
  if (to === null) return t('search.rangeFrom', { name, from });
  if (from === null) return t('search.rangeTo', { name, to });
  return t('search.range', { name, from, to });
}

/** What a field filter is set to, without the field's name. */
export function fieldFilterValue(
  t: TFunction,
  filter: FieldFilter,
  field?: FieldOption,
) {
  if ('isEmpty' in filter) return t('search.noValue');
  if ('anyOf' in filter)
    return filter.anyOf.map((value) => valueLabel(t, value, field)).join(', ');
  const [from, to] = filter.between;
  if (to === null) return t('search.fromValue', { from });
  if (from === null) return t('search.toValue', { to });
  return t('search.rangeValue', { from, to });
}
