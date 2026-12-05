// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import { Alert, Box, Button, Stack } from '@mui/joy';
import AddCircleOutlineIcon from '@mui/icons-material/AddCircleOutlined';
import CheckIcon from '@mui/icons-material/Check';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import RemoveCircleOutlineIcon from '@mui/icons-material/RemoveCircleOutlined';
import RestoreIcon from '@mui/icons-material/Restore';
import UndoIcon from '@mui/icons-material/Undo';
import { useTranslation } from 'react-i18next';
import { actorKey } from '@/lib/changeReview';
import { UserRole, useHasMinRole } from '@/lib/auth';
import { useActorName, useDateFormat, useScope } from '@/lib/hooks/changeset';
import { useToggleReviewed } from '@/lib/hooks/trackedChanges';
import { RevertCardModal } from '../RevertCardModal';
import { cardMark, currentSx, type TrackedCard } from './trackedCard';

// Names in a sentence: "A", "A and B", "A, B and C".
const joinNames = (names: string[], and: string) =>
  names.length < 2
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} ${and} ${names[names.length - 1]}`;

/**
 * The banner at the top of a changed card while changes are highlighted:
 * what the changeset does to the card and who did it, with the review mark
 * of the card and the undo of its changes. A deleted card is restored.
 */
export function CardChangeBanner({ tracked }: { tracked: TrackedCard }) {
  const { t } = useTranslation();
  const actorName = useActorName();
  const { parts } = useDateFormat();
  const { changeSetId } = useScope();
  const { titleOf } = tracked.labels;
  const canEdit = useHasMinRole(UserRole.Editor);
  const { toggle, marking } = useToggleReviewed();
  const [undoOpen, setUndoOpen] = useState(false);
  const { change } = tracked;
  // The mark is set on the change as the card shows it.
  const shown = tracked.diff?.change ?? change;
  const reviewed = shown.review === 'reviewed';
  const names = [
    ...new Map(change.ops.map((op) => [actorKey(op.actor), op.actor])).values(),
  ].map(actorName);
  const first = change.ops[0];
  const last = change.ops[change.ops.length - 1];
  const whole = cardMark(tracked);

  const message = () => {
    switch (change.kind) {
      case 'created':
        return t('changeset.tracked.banner.created', {
          name: first ? actorName(first.actor) : '',
          ...(first ? parts(first.at) : { date: '', time: '' }),
        });
      case 'deleted':
        return t('changeset.tracked.banner.deleted', {
          name: last ? actorName(last.actor) : '',
          ...(last ? parts(last.at) : { date: '', time: '' }),
        });
      default:
        return t('changeset.tracked.banner.changed', {
          count: tracked.stops.length,
          names: joinNames(
            names.map((name) => t('changeset.tracked.byName', { name })),
            t('changeset.tracked.and'),
          ),
        });
    }
  };

  const icon =
    change.kind === 'created' ? (
      <AddCircleOutlineIcon />
    ) : change.kind === 'deleted' ? (
      <RemoveCircleOutlineIcon />
    ) : (
      <EditOutlinedIcon />
    );

  return (
    <Alert
      role="status"
      variant="soft"
      color="neutral"
      startDecorator={icon}
      data-cy="cardChangeBanner"
      data-change-stop={whole?.stop}
      sx={{
        gap: 1.5,
        px: 1.5,
        py: 1,
        fontWeight: 'normal',
        flexWrap: 'wrap',
        ...currentSx(!!whole?.current),
      }}
    >
      <Box sx={{ flex: '1 1 280px', minWidth: 0 }}>
        <b>{t(`changeset.tracked.banner.lead.${change.kind}`)}</b> {message()}
      </Box>
      {canEdit && changeSetId && (
        <Stack direction="row" gap={1}>
          <Button
            size="sm"
            variant="soft"
            color={reviewed ? 'success' : 'primary'}
            startDecorator={<CheckIcon />}
            disabled={marking}
            aria-pressed={reviewed}
            data-cy="markReviewedButton"
            onClick={() => void toggle(shown)}
          >
            {reviewed
              ? t('changeset.tracked.banner.reviewed')
              : t('changeset.tracked.banner.markReviewed')}
          </Button>
          <Button
            size="sm"
            variant="plain"
            color="neutral"
            startDecorator={
              change.kind === 'deleted' ? <RestoreIcon /> : <UndoIcon />
            }
            data-cy="undoCardChangesButton"
            onClick={() => setUndoOpen(true)}
          >
            {change.kind === 'deleted'
              ? t('changeset.tracked.banner.restore')
              : t('changeset.tracked.banner.undo')}
          </Button>
          <RevertCardModal
            open={undoOpen}
            onClose={() => setUndoOpen(false)}
            changeSetId={changeSetId}
            cardKey={change.key}
            title={change.title || change.key}
            titleOf={titleOf}
          />
        </Stack>
      )}
    </Alert>
  );
}

export default CardChangeBanner;
