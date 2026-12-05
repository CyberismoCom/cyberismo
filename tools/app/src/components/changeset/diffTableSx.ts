// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Theme } from '@mui/joy';

/**
 * The look of a table of values: small, with lines between the rows, the
 * headings small and quiet over the columns and at the start of each row.
 */
export const diffTableSx = {
  tableLayout: 'fixed',
  '--TableCell-paddingX': (theme: Theme) => theme.spacing(1),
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
} as const;
