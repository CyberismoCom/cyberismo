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
  type ProblemTarget,
} from '@/lib/mergeCheck';
import { LogicProgramModal } from '../modals/LogicProgramModal';
import { FileList } from './FileList';
import { ReviewAlert } from './ReviewAlert';

// A validation error leads with the card it is about, by its title, as the
// page names cards; the key that the text starts with is dropped.
function problemText(
  error: string,
  target: ProblemTarget | undefined,
  titleOf: (key: string) => string,
): string {
  if (target?.kind !== 'card') return error;
  const rest = error.startsWith(`Card '${target.key}':`)
    ? error.slice(`Card '${target.key}':`.length).trimStart()
    : error;
  return `${titleOf(target.key)}: ${rest}`;
}

/**
 * Why Merge is not available, under the header of the review page: the one
 * cause that a merge meets first, with its one action, or that the merge
 * check could not run. A changeset that is behind, that is being updated,
 * or that has changes not made through Cyberismo has alerts of its own,
 * with Update or Drop, so none is shown for those here.
 */
export function MergeBlockedAlert({
  cause,
  error,
  onCheckAgain,
  projectPrefix,
  basePath,
  changes,
  titleOf,
}: {
  cause: MergeRefusal | undefined;
  /** Why the merge check could not be read, if it could not. */
  error?: unknown;
  /** Reads the merge check again. */
  onCheckAgain: () => void;
  projectPrefix: string;
  /** Where the pages of the changeset are, for the links to them. */
  basePath: string;
  changes: ChangeList | undefined;
  titleOf: (key: string) => string;
}) {
  const { t } = useTranslation();
  const [program, setProgram] = useState<string>();

  if (!cause) {
    if (!error) return null;
    return (
      <ReviewAlert
        color="warning"
        icon={<WarningAmberIcon />}
        title={t('changeset.merge.blocked.checkFailed')}
        cy="mergeBlocked"
        action={
          <Button
            size="sm"
            variant="plain"
            color="neutral"
            onClick={onCheckAgain}
          >
            {t('changeset.merge.blocked.checkAgain')}
          </Button>
        }
      >
        {error instanceof Error ? error.message : String(error)}
      </ReviewAlert>
    );
  }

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
          {errors.map((problem) => {
            const target = problemTarget(problem);
            return (
              <ListItem key={problem}>
                <span>
                  {problemText(problem, target, titleOf)}{' '}
                  {target && (
                    // The link takes the colour of the alert's text, which
                    // reads on its background, and stays underlined.
                    <JoyLink
                      component={Link}
                      textColor="inherit"
                      underline="always"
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
      .map((problem) => logicProgramOf(problem, projectPrefix, changes))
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

  // An update or an undo that the changeset says runs shows in the alert
  // of the update instead, which the page shows without this one.
  const doing = busyWith(cause);
  if (doing) {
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
