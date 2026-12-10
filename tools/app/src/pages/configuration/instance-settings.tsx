// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useTranslation } from 'react-i18next';
import { Box, Stack, Typography } from '@mui/joy';
import InstanceSettingsEditor from '@/components/instance-settings/InstanceSettingsEditor';
import {
  updateInstanceSettings,
  updateInstanceProjectSettings,
  useAvailableProjects,
  useInstanceSettings,
  useNotices,
} from '@/lib/api';
import { useCanManageInstanceSettings } from '@/lib/auth';

export default function InstanceSettingsPage() {
  const { t } = useTranslation();
  const allowed = useCanManageInstanceSettings();
  const { data: settings, error } = useInstanceSettings(allowed);
  const { data: list } = useAvailableProjects();
  const { data: notices } = useNotices();

  // The projects listed, and those the settings name that the list has not.
  const projects = [
    ...(list?.projects ?? []),
    ...Object.keys(settings?.projects ?? {})
      .filter((prefix) => !list?.projects.some((p) => p.prefix === prefix))
      .map((prefix) => ({ prefix, name: undefined })),
  ];

  return (
    <Stack
      height="100%"
      minHeight={0}
      padding={3}
      spacing={3}
      sx={{ overflow: 'auto' }}
    >
      <Box>
        <Typography level="h3" component="h1">
          {t('instanceSettings.title')}
        </Typography>
        <Typography
          level="body-sm"
          textColor="text.secondary"
          sx={{ mt: 1, maxWidth: '62ch' }}
        >
          {t('instanceSettings.intro')}
        </Typography>
      </Box>
      {!allowed ? (
        <Typography level="body-sm">
          {t('instanceSettings.notAllowed')}
        </Typography>
      ) : !settings ? (
        // A failed reload keeps the settings, and the edits made to them.
        error ? (
          <Typography level="body-sm" color="danger">
            {error.message ?? t('failedToLoad')}
          </Typography>
        ) : (
          <Typography level="body-sm">{t('loading')}</Typography>
        )
      ) : (
        <InstanceSettingsEditor
          settings={settings}
          projects={projects}
          hostNotices={(notices ?? []).filter(
            (notice) => notice.source === 'host',
          )}
          onSaveInstance={updateInstanceSettings}
          onSaveProject={updateInstanceProjectSettings}
        />
      )}
    </Stack>
  );
}
