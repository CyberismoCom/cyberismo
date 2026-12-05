// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useMemo, type ReactNode } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Stack,
  ToggleButtonGroup,
  Typography,
} from '@mui/joy';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { useTranslation } from 'react-i18next';
import {
  sourceChangeCounts,
  sourceRows,
  type SourceRow,
} from '@/lib/trackedChanges';
import { AuthorMarks, Del, Ins } from './Tracked';
import {
  contentChange,
  currentSx,
  type TrackedCard,
  changeBarSx,
} from './trackedCard';

/** How the content of a changed card shows. */
export type ContentView = 'rendered' | 'source';

function Row({ row }: { row: SourceRow }) {
  return (
    <Box
      data-cy="sourceLine"
      data-kind={row.kind}
      sx={{
        display: 'flex',
        minHeight: '1.5em',
        ...(row.kind !== 'same' && changeBarSx(0)),
      }}
    >
      <Box
        component="span"
        sx={{
          width: 44,
          flex: 'none',
          textAlign: 'right',
          color: 'text.tertiary',
          pr: 1.25,
          userSelect: 'none',
        }}
      >
        {row.line ?? ''}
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
        {row.runs.map((run, index) =>
          run.kind === 'added' ? (
            // An added empty line still shows its mark.
            <Ins key={index}>{run.text || ' '}</Ins>
          ) : run.kind === 'removed' ? (
            <Del key={index}>{run.text || ' '}</Del>
          ) : (
            <span key={index}>{run.text}</span>
          ),
        )}
      </Box>
    </Box>
  );
}

/**
 * The whole source of a card, AsciiDoc, with the words that the changeset
 * added and deleted marked in each changed line, and a bar in the margin
 * of each changed line.
 */
export function SourceWithChanges({ rows }: { rows: SourceRow[] }) {
  return (
    <Typography
      level="body-sm"
      component="div"
      fontFamily="code"
      data-cy="sourceWithChanges"
      sx={{
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 'sm',
        py: 1,
      }}
    >
      {rows.map((row, index) => (
        <Row key={index} row={row} />
      ))}
    </Typography>
  );
}

/**
 * The content of a changed card while changes are highlighted: a header
 * with how much changed and by whom, and a choice between the content
 * rendered, which cannot show changes, and its source with changes.
 */
export function TrackedContent({
  tracked,
  view,
  onViewChange,
  children,
}: {
  tracked: TrackedCard;
  view: ContentView;
  onViewChange: (view: ContentView) => void;
  /** The rendered content. */
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const change = contentChange(tracked);
  const { kind } = tracked.change;
  const lines = tracked.diff?.content;
  const rows = useMemo(() => (lines ? sourceRows(lines) : []), [lines]);
  const counts = sourceChangeCounts(rows);
  const summary =
    kind === 'created'
      ? t('changeset.tracked.content.allNew')
      : kind === 'deleted'
        ? t('changeset.tracked.content.allRemoved')
        : lines
          ? t('changeset.tracked.content.counts', {
              count: counts.changes,
              lines: t('changeset.tracked.content.lines', {
                count: counts.lines,
              }),
            })
          : '';
  // A new or a deleted card is all one change: its source adds nothing.
  const canShowSource = kind !== 'created' && kind !== 'deleted';

  return (
    <Box
      component="section"
      data-cy="trackedContent"
      data-change-stop={change?.stop}
      sx={{
        border: '1px solid',
        borderColor: 'neutral.outlinedBorder',
        borderRadius: 'sm',
        p: { xs: 1, sm: 1.5 },
        ...currentSx(!!change?.current),
      }}
    >
      <Stack
        direction="row"
        alignItems="center"
        gap={1.5}
        flexWrap="wrap"
        sx={{ mb: 1 }}
      >
        <Typography level="title-md" component="h2">
          {t('changeset.tracked.content.title')}
        </Typography>
        <Typography level="body-xs" textColor="text.tertiary">
          {summary}
        </Typography>
        <Box sx={{ flex: 1 }} />
        {change && <AuthorMarks authors={change.authors} />}
        {canShowSource && (
          <ToggleButtonGroup
            size="sm"
            value={view}
            aria-label={t('changeset.tracked.content.view')}
            onChange={(_event, value) => value && onViewChange(value)}
          >
            <Button value="rendered" data-cy="contentRendered">
              {t('changeset.tracked.content.rendered')}
            </Button>
            <Button value="source" data-cy="contentSource">
              {t('changeset.tracked.content.source')}
            </Button>
          </ToggleButtonGroup>
        )}
      </Stack>
      {view === 'source' && canShowSource ? (
        lines ? (
          <>
            <SourceWithChanges rows={rows} />
            <Typography
              level="body-xs"
              textColor="text.tertiary"
              sx={{ mt: 1 }}
            >
              {t('changeset.tracked.content.sourceNote')}
            </Typography>
          </>
        ) : (
          <CircularProgress size="sm" />
        )
      ) : (
        <>
          {canShowSource && (
            <Alert
              variant="soft"
              color="neutral"
              size="sm"
              startDecorator={<InfoOutlinedIcon />}
              endDecorator={
                <Button
                  size="sm"
                  variant="plain"
                  onClick={() => onViewChange('source')}
                >
                  {t('changeset.tracked.content.showSource')}
                </Button>
              }
              sx={{ mb: 1, fontWeight: 'normal' }}
            >
              {lines
                ? t('changeset.tracked.content.renderedNote', {
                    changes: summary,
                  })
                : t('changeset.tracked.content.renderedNoteShort')}
            </Alert>
          )}
          {children}
        </>
      )}
    </Box>
  );
}

export default TrackedContent;
