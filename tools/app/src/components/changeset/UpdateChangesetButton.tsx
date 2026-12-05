// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Button } from '@mui/joy';
import SyncIcon from '@mui/icons-material/Sync';
import { useTranslation } from 'react-i18next';
import type { ChangeSetInfo } from '@cyberismo/model';
import { runChangeSetUpdate } from '@/lib/api/changesetUpdate';
import { useAppDispatch, useAppSelector } from '@/lib/hooks/redux';

/**
 * Updates the changeset from the project: replays its changes on the
 * project as it is now. It is the primary action when the project has moved
 * on. It waits while the changeset updates or has changes not made through
 * Cyberismo, which block an update.
 */
export function UpdateChangesetButton({
  projectPrefix,
  changeSet,
  blocked,
  behind,
}: {
  projectPrefix: string;
  changeSet: ChangeSetInfo;
  /** Something blocks an update now, which the page says. */
  blocked: boolean;
  /** The project has moved on, which makes this the primary action. */
  behind: boolean;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  // One update at a time is followed here.
  const following = useAppSelector(
    (state) => state.changesetUpdate.session !== null,
  );

  return (
    <Button
      size="sm"
      variant={behind ? 'solid' : 'outlined'}
      // A 20px icon keeps the outlined button 32px high, with its border.
      startDecorator={<SyncIcon fontSize="small" />}
      disabled={blocked || changeSet.updating || following}
      data-cy="updateChangesetButton"
      onClick={() =>
        void runChangeSetUpdate(dispatch, projectPrefix, changeSet.id)
      }
    >
      {t('changeset.update.action')}
    </Button>
  );
}

export default UpdateChangesetButton;
