// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import { List, ListItem, Stack, Typography } from '@mui/joy';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import { Trans, useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type {
  ChangeList,
  ChangeSetInfo,
  PolicyCheckFailure,
} from '@cyberismo/model';
import { mergeChangeSet } from '@/lib/api/changesets';
import { useAvailableProjects } from '@/lib/api/projects';
import { authorsOf } from '@/lib/changeReview';
import { scopeBasePath } from '@/lib/changesetScope';
import { leaveChangeSet } from '@/lib/leaveChangeSet';
import { useAppDispatch } from '@/lib/hooks/redux';
import { notReviewedCount } from '@/lib/mergeCheck';
import { addNotification } from '@/lib/slices/notifications';
import { revalidateChangeSetSummary } from '@/lib/swr';
import { GenericConfirmModal } from '../modals/GenericConfirmModal';
import { ReviewAlert } from './ReviewAlert';

// What a changeset changes, as "3 cards and 1 configuration change".
function useChangeSummary() {
  const { t } = useTranslation();
  return (changes: ChangeList) => {
    const { cards, configuration } = changes.counts;
    const parts = [
      ...(cards > 0 ? [t('changeset.menu.cards', { count: cards })] : []),
      ...(configuration > 0
        ? [
            t('changeset.menu.configurationChanges', {
              count: configuration,
            }),
          ]
        : []),
    ];
    return parts.length === 2
      ? t('changeset.merge.summaryBoth', {
          cards: parts[0],
          configuration: parts[1],
        })
      : (parts[0] ?? '');
  };
}

/**
 * Merges the changeset into the project after the user confirms: the
 * dialog says how many changes go in, warns of cards that are not reviewed
 * and of policy checks that newly fail, which do not stop the merge. After
 * the merge, the app goes back to the project and tells what went in, with
 * a link to the changes as they were merged.
 */
export function MergeChangesetModal({
  open,
  onClose,
  projectPrefix,
  changeSet,
  changes,
  warnings,
  cardKey,
  titleOf,
}: {
  open: boolean;
  onClose: () => void;
  projectPrefix: string;
  changeSet: ChangeSetInfo;
  changes: ChangeList;
  /** Policy checks that fail in the changeset and pass in the project. */
  warnings: PolicyCheckFailure[];
  /** The card that the page shows, which the project shows after it. */
  cardKey?: string;
  titleOf: (key: string) => string;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const summary = useChangeSummary();
  const { data } = useAvailableProjects();
  const [merging, setMerging] = useState(false);

  const projectName =
    data?.projects.find((project) => project.prefix === projectPrefix)?.name ??
    projectPrefix;
  const notReviewed = notReviewedCount(changes);
  const title = changeSet.title;

  const merge = async () => {
    if (merging) return;
    setMerging(true);
    try {
      await mergeChangeSet(changeSet.id, projectPrefix);
      const changesText = t('changeset.merge.changes', {
        count: changes.steps,
      });
      const authors = authorsOf(changes).length;
      dispatch(
        addNotification({
          message:
            authors > 0
              ? t('changeset.merge.merged', {
                  title,
                  changes: changesText,
                  authors: t('changeset.merge.authors', { count: authors }),
                })
              : t('changeset.merge.mergedNoAuthors', {
                  title,
                  changes: changesText,
                }),
          type: 'success',
          links: [
            {
              label: t('changeset.merge.showHistory'),
              href: `${scopeBasePath({ projectPrefix, changeSetId: changeSet.id })}/review`,
            },
          ],
        }),
      );
      onClose();
      await leaveChangeSet(navigate, projectPrefix, cardKey);
    } catch (error) {
      // What refused it shows on the page when the check is read again.
      void revalidateChangeSetSummary(projectPrefix, changeSet.id);
      dispatch(
        addNotification({
          message: t('changeset.merge.failed', {
            error: error instanceof Error ? error.message : String(error),
          }),
          type: 'error',
        }),
      );
    } finally {
      setMerging(false);
    }
  };

  return (
    <GenericConfirmModal
      open={open}
      onClose={() => {
        if (!merging) onClose();
      }}
      title={t('changeset.merge.title')}
      confirmText={t('changeset.merge.confirm')}
      confirmColor="primary"
      confirmDisabled={merging}
      onConfirm={() => void merge()}
      content={
        <Stack gap={2} data-cy="mergeDialog">
          <Typography level="body-md">
            <Trans
              i18nKey={
                changes.steps > 0
                  ? 'changeset.merge.body'
                  : 'changeset.merge.bodyEmpty'
              }
              count={changes.steps}
              values={{
                title,
                project: projectName,
                summary: summary(changes),
              }}
              components={{ b: <b /> }}
            />
          </Typography>
          <Typography level="body-sm" textColor="text.tertiary">
            {t('changeset.merge.history')}
          </Typography>
          {notReviewed > 0 && (
            <ReviewAlert
              color="warning"
              icon={<WarningAmberIcon />}
              cy="mergeNotReviewed"
            >
              {t('changeset.merge.notReviewed', { count: notReviewed })}
            </ReviewAlert>
          )}
          {warnings.length > 0 && (
            <ReviewAlert
              color="warning"
              icon={<WarningAmberIcon />}
              cy="mergePolicyChecks"
            >
              {t('changeset.merge.policyChecks', { count: warnings.length })}
              <List
                size="sm"
                marker="disc"
                sx={{ '--ListItem-paddingY': 0, '--ListItem-minHeight': 0 }}
              >
                {warnings.map((warning) => (
                  <ListItem
                    key={`${warning.card}|${warning.category}|${warning.title}`}
                  >
                    {t('changeset.merge.policyCheck', {
                      card: titleOf(warning.card),
                      title: warning.title,
                    })}
                  </ListItem>
                ))}
              </List>
            </ReviewAlert>
          )}
        </Stack>
      }
    />
  );
}

export default MergeChangesetModal;
