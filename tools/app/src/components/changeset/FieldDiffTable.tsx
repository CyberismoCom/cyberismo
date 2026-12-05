// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Table, Typography } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import type { JsonValue } from '@cyberismo/model';
import { fieldValueText } from '@/lib/changeReview';

/** One row of the table: a field, its value before and its value after. */
export interface FieldDiffRow {
  name: string;
  label: string;
  before: JsonValue;
  after: JsonValue;
}

function Value({ value }: { value: JsonValue }) {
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
    <Table
      size="sm"
      borderAxis="xBetween"
      data-cy="fieldDiff"
      sx={{
        tableLayout: 'fixed',
        '--TableCell-paddingX': (theme) => theme.spacing(1),
        '& thead th': {
          typography: 'body-xs',
          fontWeight: 'md',
          color: 'text.tertiary',
          verticalAlign: 'bottom',
        },
        '& tbody td': {
          typography: 'body-sm',
          color: 'text.primary',
          verticalAlign: 'top',
          overflowWrap: 'anywhere',
        },
        '& tbody th': {
          typography: 'body-sm',
          color: 'text.tertiary',
          fontWeight: 'inherit',
          verticalAlign: 'top',
        },
      }}
    >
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
              <Value value={row.before} />
            </td>
            <td>
              <Value value={row.after} />
            </td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export default FieldDiffTable;
