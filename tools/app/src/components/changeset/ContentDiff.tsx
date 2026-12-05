// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import { Box, Link as JoyLink, Typography } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import type { ContentLine } from '@cyberismo/model';
import { foldUnchanged } from '@/lib/changeReview';
import { DIFF_COLOURS } from './diffColours';

const SIGNS: Record<ContentLine['kind'], string> = {
  added: '+',
  removed: '−',
  same: ' ',
};

const NUMBER_SX = {
  width: 36,
  flex: 'none',
  textAlign: 'right',
  color: 'text.tertiary',
  pr: 0.75,
  userSelect: 'none',
} as const;

function Line({ line }: { line: ContentLine }) {
  const { t } = useTranslation();
  const colours = DIFF_COLOURS[line.kind];
  const label =
    line.kind === 'added'
      ? t('changeset.reviewPage.detail.added')
      : line.kind === 'removed'
        ? t('changeset.reviewPage.detail.removed')
        : t('changeset.reviewPage.detail.unchanged');
  return (
    <Box
      data-cy="diffLine"
      data-kind={line.kind}
      sx={{ display: 'flex', bgcolor: colours.bg }}
    >
      <Box component="span" sx={NUMBER_SX}>
        {line.before ?? ''}
      </Box>
      <Box component="span" sx={NUMBER_SX}>
        {line.after ?? ''}
      </Box>
      <Box
        component="span"
        aria-label={label}
        sx={{
          width: 16,
          flex: 'none',
          color: colours.sign,
          fontWeight: 'lg',
          userSelect: 'none',
        }}
      >
        {SIGNS[line.kind]}
      </Box>
      <Box
        component="span"
        sx={{
          flex: 1,
          minWidth: 0,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
          color: 'text.primary',
          pr: 1,
        }}
      >
        {line.text}
      </Box>
    </Box>
  );
}

/**
 * The content of a card line by line, with the lines the changeset added
 * and removed, each with its line numbers before and after and its sign
 * in a column of its own. Unchanged lines far from a change are folded
 * away, and a click shows them.
 */
export function ContentDiff({ lines }: { lines: ContentLine[] }) {
  const { t } = useTranslation();
  const [unfolded, setUnfolded] = useState<ReadonlySet<number>>(new Set());
  const rows = foldUnchanged(lines);
  return (
    <Typography
      level="body-sm"
      component="div"
      fontFamily="code"
      sx={{
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 'sm',
        overflow: 'hidden',
      }}
    >
      {rows.map((row) => {
        if (row.type === 'line') {
          return (
            <Line
              key={`${row.line.before ?? ''}-${row.line.after ?? ''}`}
              line={row.line}
            />
          );
        }
        if (unfolded.has(row.start)) {
          return row.lines.map((line) => (
            <Line key={`${line.before}-${line.after}`} line={line} />
          ));
        }
        return (
          <Box
            key={`fold-${row.start}`}
            sx={{ bgcolor: 'background.level1', px: 1, py: 0.25 }}
          >
            <JoyLink
              component="button"
              type="button"
              level="body-xs"
              color="neutral"
              onClick={() => setUnfolded(new Set([...unfolded, row.start]))}
            >
              {t('changeset.reviewPage.detail.unchangedLines', {
                count: row.lines.length,
              })}
            </JoyLink>
          </Box>
        );
      })}
    </Typography>
  );
}

export default ContentDiff;
