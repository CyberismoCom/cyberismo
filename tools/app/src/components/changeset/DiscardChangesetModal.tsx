// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { ChangeSetInfo } from '@cyberismo/model';
import { discardChangeSet } from '@/lib/api/changesets';
import { useAppDispatch } from '@/lib/hooks/redux';
import { leaveChangeSet } from '@/lib/leaveChangeSet';
import { addNotification } from '@/lib/slices/notifications';
import { BaseDeleteModal } from '../modals/Delete/BaseDeleteModal';

/**
 * Discards the changeset after the user acknowledges that its changes are
 * lost, as a card is deleted. The app then goes back to the project: to
 * the same card if the project has it.
 */
export function DiscardChangesetModal({
  open,
  onClose,
  projectPrefix,
  changeSet,
  steps,
  cardKey,
}: {
  open: boolean;
  onClose: () => void;
  projectPrefix: string;
  changeSet: ChangeSetInfo;
  /** How many changes the changeset has: its steps. */
  steps: number;
  /** The card that the page shows, which the project shows after it. */
  cardKey?: string;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const [discarding, setDiscarding] = useState(false);

  const discard = async () => {
    setDiscarding(true);
    try {
      await discardChangeSet(changeSet.id, projectPrefix);
      dispatch(
        addNotification({
          message: t('changeset.discard.discarded', {
            title: changeSet.title,
          }),
          type: 'info',
        }),
      );
      onClose();
      await leaveChangeSet(navigate, projectPrefix, cardKey);
    } catch (error) {
      dispatch(
        addNotification({
          message: t('changeset.discard.failed', {
            error: error instanceof Error ? error.message : String(error),
          }),
          type: 'error',
        }),
      );
    } finally {
      setDiscarding(false);
    }
  };

  return (
    <BaseDeleteModal
      open={open}
      onClose={onClose}
      title={t('changeset.discard.title')}
      content={
        <Trans
          i18nKey={
            steps > 0 ? 'changeset.discard.body' : 'changeset.discard.bodyEmpty'
          }
          count={steps}
          values={{ title: changeSet.title }}
          components={{ b: <b /> }}
        />
      }
      warning={
        steps > 0
          ? t('changeset.discard.acknowledge', { count: steps })
          : undefined
      }
      confirmText={t('changeset.discard.confirm')}
      confirmButtonProps={{ 'data-cy': 'confirmDiscardChangesetButton' }}
      disabled={discarding}
      onDelete={discard}
    />
  );
}

export default DiscardChangesetModal;
