// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Box, Stack, Typography } from '@mui/joy';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import { useTranslation } from 'react-i18next';
import { StatusIcon } from '../StatusIcon';
import { AuthorMarks, ChangeWord, Del, Ins } from './Tracked';
import {
  attachmentChanges,
  currentSx,
  type TrackedCard,
  changeBarSx,
} from './trackedCard';

/**
 * The attachments of a changed card while changes are highlighted: the
 * ones it has, with those the changeset added, changed and removed marked
 * at the end of their rows.
 */
export function TrackedAttachments({
  tracked,
  attachments,
}: {
  tracked: TrackedCard;
  /** The names of the attachments that the card has now. */
  attachments: string[];
}) {
  const { t } = useTranslation();
  const changes = attachmentChanges(tracked);
  if (changes.length === 0) return null;
  const changeOf = new Map(changes.map((change) => [change.name, change]));
  const names = [
    ...attachments,
    ...changes
      .filter((change) => change.change === 'removed')
      .map((change) => change.name),
  ];
  return (
    <Box
      component="section"
      data-cy="trackedAttachments"
      sx={{
        border: '1px solid',
        borderColor: 'neutral.outlinedBorder',
        borderRadius: 'sm',
        p: { xs: 1, sm: 1.5 },
      }}
    >
      <Typography level="title-md" component="h2" sx={{ mb: 1 }}>
        {t('changeset.tracked.attachments.title')}
        <Typography
          level="body-xs"
          textColor="text.tertiary"
          sx={{ ml: 1, fontWeight: 'normal' }}
        >
          {t('changeset.tracked.changes', { count: changes.length })}
        </Typography>
      </Typography>
      {names.map((name) => {
        const change = changeOf.get(name);
        return (
          <Stack
            key={name}
            direction="row"
            alignItems="center"
            gap={1}
            data-change-stop={change?.stop}
            sx={{
              py: 0.5,
              borderTop: '1px solid',
              borderColor: 'divider',
              ...(change && changeBarSx({ xs: 8, sm: 12 })),
              ...currentSx(!!change?.current),
            }}
          >
            <StatusIcon icon={AttachFileIcon} color="text.tertiary" size={20} />
            <Typography
              level="body-sm"
              fontFamily="code"
              sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}
            >
              {change?.change === 'added' ? (
                <Ins>{name}</Ins>
              ) : change?.change === 'removed' ? (
                <Del>{name}</Del>
              ) : (
                name
              )}
            </Typography>
            {change && (
              <>
                <ChangeWord change={change.change}>
                  {t(`changeset.tracked.word.${change.change}`)}
                </ChangeWord>
                <AuthorMarks authors={change.authors} />
              </>
            )}
          </Stack>
        );
      })}
    </Box>
  );
}

export default TrackedAttachments;
