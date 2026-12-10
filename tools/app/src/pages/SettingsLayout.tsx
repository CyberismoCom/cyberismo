// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Link as RouterLink } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Box, Link, Stack } from '@mui/joy';
import NoticeBanner from '@/components/NoticeBanner';
import InstanceSettingsPage from './configuration/instance-settings';
import { useNavigationGuard } from '@/lib/hooks';

/**
 * The instance settings, outside any project: they are the whole
 * instance's, and an administrator may read no project, or there may be
 * none. Opened by its address, or from a project's configuration.
 */
export default function SettingsLayout() {
  useNavigationGuard();
  const { t } = useTranslation();
  return (
    <Stack sx={{ height: '100vh', bgcolor: 'background.body' }}>
      <NoticeBanner />
      <Box sx={{ px: 3, pt: 2 }}>
        <Link component={RouterLink} to="/" level="body-sm">
          {t('instanceSettings.toProjects')}
        </Link>
      </Box>
      <Box sx={{ flex: 1, minHeight: 0 }}>
        <InstanceSettingsPage />
      </Box>
    </Stack>
  );
}
