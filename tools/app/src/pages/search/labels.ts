// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { TFunction } from 'i18next';
import type { FieldOption } from '@cyberismo/model';
import type { FieldFilter } from './url';

/** A label with the first values, and how many more there are. */
export const summary = (name: string, values: string[], shown: number) =>
  values.length
    ? `${name}: ${values.slice(0, shown).join(', ')}${
        values.length > shown ? ` +${values.length - shown}` : ''
      }`
    : name;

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
      name,
      filter.anyOf.map((value) =>
        typeof value === 'boolean'
          ? t(value ? 'search.yes' : 'search.no')
          : (field?.values?.find((v) => v.value === value)?.label ?? value),
      ),
      2,
    );
  const [from, to] = filter.between;
  return `${name}: ${from ?? '…'} – ${to ?? '…'}`;
}
