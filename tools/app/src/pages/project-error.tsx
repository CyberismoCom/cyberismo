// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Stack, Button, Typography } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import { isRouteErrorResponse, useRouteError } from 'react-router';
import ProjectNotFoundPage from './project-not-found';

/**
 * Shown when a project's page fails: "Project not found" when the project is
 * not there, and a generic error for any other failure.
 */
export default function ProjectErrorPage() {
  const error = useRouteError();
  const { t } = useTranslation();

  if (isRouteErrorResponse(error) && error.status === 404) {
    return <ProjectNotFoundPage />;
  }

  return (
    <Stack
      direction="column"
      alignItems="center"
      justifyContent="center"
      height="100%"
      gap={4}
    >
      <Typography level="h1">{t('pageError.title')}</Typography>
      <Typography level="title-lg" sx={{ textAlign: 'center' }}>
        {t('pageError.description')}
      </Typography>
      <Button size="sm" onClick={() => window.location.reload()} sx={{ mt: 2 }}>
        {t('pageError.reload')}
      </Button>
    </Stack>
  );
}
