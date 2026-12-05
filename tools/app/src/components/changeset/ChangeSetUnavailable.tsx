// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Button, Stack, Typography } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useParams } from 'react-router';
import type { ChangeSetInfo } from '@cyberismo/model';
import { ApiCallError } from '@/lib/swr';
import { pathInScope } from '@/lib/changesetScope';

/**
 * Shown in place of the pages of a changeset that is closed or that the
 * project does not have, with a way back to the same page in the project.
 */
export function ChangeSetUnavailable({
  changeSet,
  error,
}: {
  changeSet?: ChangeSetInfo;
  error?: unknown;
}) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const { projectPrefix } = useParams();

  const [title, description] =
    changeSet?.status === 'merged'
      ? [
          t('changeset.unavailable.mergedTitle'),
          t('changeset.unavailable.merged'),
        ]
      : changeSet?.status === 'discarded'
        ? [
            t('changeset.unavailable.discardedTitle'),
            t('changeset.unavailable.discarded'),
          ]
        : error instanceof ApiCallError && error.response.status === 404
          ? [
              t('changeset.unavailable.notFoundTitle'),
              t('changeset.unavailable.notFound'),
            ]
          : [
              t('changeset.unavailable.failedTitle'),
              error instanceof Error ? error.message : '',
            ];

  return (
    <Stack
      direction="column"
      alignItems="center"
      justifyContent="center"
      height="100%"
      gap={2}
      padding={3}
      data-cy="changesetUnavailable"
    >
      <Typography level="h2" component="h1" sx={{ textAlign: 'center' }}>
        {title}
      </Typography>
      {description && (
        <Typography level="body-md" sx={{ textAlign: 'center' }}>
          {description}
        </Typography>
      )}
      {projectPrefix && (
        <Button
          size="sm"
          component={Link}
          to={pathInScope(pathname, { projectPrefix })}
        >
          {t('changeset.unavailable.backToProject')}
        </Button>
      )}
    </Stack>
  );
}

export default ChangeSetUnavailable;
