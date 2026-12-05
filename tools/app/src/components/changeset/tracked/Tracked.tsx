// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactNode } from 'react';
import { Box, Typography } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import type { ActorRef } from '@cyberismo/model';
import { useActorName } from '@/lib/hooks/changeset';
import { ActorMark } from '../ActorMark';
import { DIFF_COLOURS } from '../diffColours';

// Tracked changes as a word processor shows them: added text green and
// underlined, deleted text red with a line through it, each on the soft
// fill of its colour. The line and the underline are the cues that do not
// need colour.
const INS_SX = {
  color: DIFF_COLOURS.added.sign,
  bgcolor: DIFF_COLOURS.added.bg,
  textDecorationLine: 'underline',
  textDecorationThickness: '1.5px',
  textUnderlineOffset: '2px',
} as const;

const DEL_SX = {
  color: DIFF_COLOURS.removed.sign,
  bgcolor: DIFF_COLOURS.removed.bg,
  textDecorationLine: 'line-through',
} as const;

/** Text that the changeset added. */
export function Ins({ children }: { children: ReactNode }) {
  return (
    <Box component="ins" sx={INS_SX}>
      {children}
    </Box>
  );
}

/** Text that the changeset deleted. */
export function Del({ children }: { children: ReactNode }) {
  return (
    <Box component="del" sx={DEL_SX}>
      {children}
    </Box>
  );
}

/** The authors of a change, each by their mark, named for screen readers. */
export function AuthorMarks({ authors }: { authors: ActorRef[] }) {
  const actorName = useActorName();
  return (
    <Box
      component="span"
      sx={{ display: 'inline-flex', gap: 0.5, flexShrink: 0 }}
    >
      {authors.map((actor) => (
        <Box
          component="span"
          key={`${actor.id}/${actor.agent?.name ?? ''}`}
          title={actorName(actor)}
          sx={{ display: 'inline-flex' }}
        >
          <ActorMark actor={actor} size="sm" />
        </Box>
      ))}
    </Box>
  );
}

/** A small outlined tag, such as "calculated". */
export function TrackedTag({ children }: { children: ReactNode }) {
  return (
    <Typography
      component="span"
      level="body-xs"
      fontWeight="md"
      textColor="text.tertiary"
      sx={{
        border: '1px solid',
        borderColor: 'neutral.outlinedBorder',
        borderRadius: 'sm',
        px: 0.5,
        ml: 1,
      }}
    >
      {children}
    </Typography>
  );
}

/** "Added" or "Removed" at the end of a row of links or attachments. */
export function ChangeWord({
  change,
  children,
}: {
  change: 'added' | 'removed' | 'changed';
  children: ReactNode;
}) {
  return (
    <Typography
      component="span"
      level="body-xs"
      fontWeight="md"
      sx={{
        width: 64,
        flexShrink: 0,
        color:
          change === 'added'
            ? DIFF_COLOURS.added.sign
            : change === 'removed'
              ? DIFF_COLOURS.removed.sign
              : 'text.tertiary',
      }}
    >
      {children}
    </Typography>
  );
}

/**
 * A changed value: the old one deleted and the new one added, or a note
 * where one of them is empty.
 */
export function TrackedValue({
  before,
  after,
}: {
  before: string | null;
  after: string | null;
}) {
  const { t } = useTranslation();
  const note = (text: string) => (
    <Typography
      component="span"
      level="body-xs"
      fontWeight="normal"
      textColor="text.tertiary"
      sx={{ ml: 1 }}
    >
      {text}
    </Typography>
  );
  return (
    <>
      {before && <Del>{before}</Del>}
      {before && after && ' '}
      {after && <Ins>{after}</Ins>}
      {!before && note(t('changeset.tracked.wasEmpty'))}
      {!after && note(t('changeset.tracked.isEmpty'))}
    </>
  );
}
