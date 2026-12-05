// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Table, Typography } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import type { JsonValue } from '@cyberismo/model';
import { fieldValueText } from '@/lib/changeReview';
import { diffTableSx } from './diffTableSx';

/** One row of the table: a field, its value before and its value after. */
export interface FieldDiffRow {
  name: string;
  label: string;
  before: JsonValue;
  after: JsonValue;
}

/** A value of a field as text, or "empty" when it has none. */
export function FieldValue({ value }: { value: JsonValue }) {
  const { t } = useTranslation();
  const text = fieldValueText(value);
  return text === null ? (
    <Typography textColor="text.tertiary" component="span" level="body-sm">
      {t('changeset.reviewPage.detail.empty')}
    </Typography>
  ) : (
    <>{text}</>
  );
}

/**
 * The fields of a card that the changeset changed, before and after. Only
 * changed fields have a row.
 */
export function FieldDiffTable({ rows }: { rows: FieldDiffRow[] }) {
  const { t } = useTranslation();
  return (
    <Table size="sm" borderAxis="xBetween" data-cy="fieldDiff" sx={diffTableSx}>
      <thead>
        <tr>
          <th scope="col" style={{ width: '28%' }}>
            {t('changeset.reviewPage.detail.field')}
          </th>
          <th scope="col">{t('changeset.reviewPage.detail.before')}</th>
          <th scope="col">{t('changeset.reviewPage.detail.after')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.name}>
            <th scope="row">{row.label}</th>
            <td>
              <FieldValue value={row.before} />
            </td>
            <td>
              <FieldValue value={row.after} />
            </td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export default FieldDiffTable;
