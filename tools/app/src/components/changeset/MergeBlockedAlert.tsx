// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import { Button, Link as JoyLink, List, ListItem } from '@mui/joy';
import ErrorIcon from '@mui/icons-material/Error';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { ChangeList, MergeRefusal } from '@cyberismo/model';
import {
  busyWith,
  detailLines,
  logicProgramOf,
  problemTarget,
} from '@/lib/mergeCheck';
import { LogicProgramModal } from '../modals/LogicProgramModal';
import { FileList } from './FileList';
import { ReviewAlert } from './ReviewAlert';

/**
 * Why Merge is not available, under the header of the review page: the one
 * cause that a merge meets first, with its one action. A changeset that is
 * behind, that is being updated, or that has changes not made through
 * Cyberismo has alerts of its own, with Update or Drop, so none is shown
 * for those here.
 */
export function MergeBlockedAlert({
  cause,
  projectPrefix,
  basePath,
  changes,
}: {
  cause: MergeRefusal | undefined;
  projectPrefix: string;
  /** Where the pages of the changeset are, for the links to them. */
  basePath: string;
  changes: ChangeList | undefined;
}) {
  const { t } = useTranslation();
  const [program, setProgram] = useState<string>();

  if (!cause) return null;

  if (cause.code === 'changeset-invalid') {
    const errors = detailLines(cause, 'errors');
    return (
      <ReviewAlert
        color="danger"
        icon={<ErrorIcon />}
        title={t('changeset.merge.blocked.invalid', { count: errors.length })}
        cy="mergeBlocked"
      >
        <List
          size="sm"
          marker="disc"
          sx={{ '--ListItem-paddingY': 0, '--ListItem-minHeight': 0, mt: 0.5 }}
        >
          {errors.map((error) => {
            const target = problemTarget(error);
            return (
              <ListItem key={error}>
                <span>
                  {error}{' '}
                  {target && (
                    <JoyLink
                      component={Link}
                      to={
                        target.kind === 'card'
                          ? `${basePath}/cards/${encodeURIComponent(target.key)}`
                          : `${basePath}/configuration/${target.name}`
                      }
                      level="body-sm"
                    >
                      {target.kind === 'card'
                        ? t('changeset.merge.blocked.goToCard')
                        : t('changeset.merge.blocked.goToResource')}
                    </JoyLink>
                  )}
                </span>
              </ListItem>
            );
          })}
        </List>
      </ReviewAlert>
    );
  }

  if (cause.code === 'changeset-logic-failed') {
    const errors = detailLines(cause, 'errors');
    const resource = errors
      .map((error) => logicProgramOf(error, projectPrefix, changes))
      .find((name) => name !== undefined);
    return (
      <>
        <ReviewAlert
          color="danger"
          icon={<ErrorIcon />}
          title={t('changeset.merge.blocked.logic')}
          cy="mergeBlocked"
          action={
            resource && (
              <Button
                size="sm"
                variant="plain"
                color="neutral"
                onClick={() => setProgram(resource)}
              >
                {t('changeset.merge.blocked.viewLogicProgram')}
              </Button>
            )
          }
        >
          {errors.join(' ')}
        </ReviewAlert>
        {resource && (
          <LogicProgramModal
            open={program !== undefined}
            onClose={() => setProgram(undefined)}
            title={t('logicProgram')}
            resourceName={resource}
          />
        )}
      </>
    );
  }

  if (cause.code === 'project-uncommitted') {
    const files = detailLines(cause, 'files');
    return (
      <ReviewAlert
        color="warning"
        icon={<WarningAmberIcon />}
        title={t('changeset.merge.blocked.projectEdited')}
        cy="mergeBlocked"
      >
        {t('changeset.merge.blocked.projectEditedBody')}
        {files.length > 0 && <FileList files={files} />}
      </ReviewAlert>
    );
  }

  const doing = busyWith(cause);
  // An update or an undo that runs shows in the alert of the update.
  if (doing === 'merge' || doing === 'discard') {
    return (
      <ReviewAlert
        color="primary"
        icon={<InfoOutlinedIcon />}
        title={t(`changeset.merge.blocked.busy.${doing}`)}
        cy="mergeBlocked"
      >
        {t('changeset.merge.blocked.busyBody')}
      </ReviewAlert>
    );
  }
  return null;
}

export default MergeBlockedAlert;
