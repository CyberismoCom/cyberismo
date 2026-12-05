// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Box } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import { DIFF_COLOURS, type DiffKind } from './diffColours';

// What a screen reader says for each sign. An unchanged line has none.
const LABELS: Record<DiffKind, string | undefined> = {
  added: 'changeset.reviewPage.detail.added',
  removed: 'changeset.reviewPage.detail.removed',
  changed: 'changeset.reviewPage.detail.changed',
  same: undefined,
};

/** The sign of a line or an item of a diff, in a column of its own. */
export function DiffSign({ kind }: { kind: DiffKind }) {
  const { t } = useTranslation();
  const look = DIFF_COLOURS[kind];
  const label = LABELS[kind];
  return (
    <Box
      component="span"
      {...(label
        ? { role: 'img', 'aria-label': t(label) }
        : { 'aria-hidden': true })}
      sx={{
        width: 16,
        flex: 'none',
        color: look.sign,
        fontWeight: 'lg',
        userSelect: 'none',
      }}
    >
      {look.char}
    </Box>
  );
}

export default DiffSign;
