// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import { Box, Stack, Typography } from '@mui/joy';
import NoticeBanner from '@/components/NoticeBanner';
import { useTranslation } from 'react-i18next';
import { ProjectSelectionModal } from '@/components/modals/ProjectSelectionModal';

export default function ProjectSelectionPage() {
  const { t } = useTranslation();
  const [open] = useState(true);

  return (
    <Stack sx={{ height: '100vh', bgcolor: 'background.body' }}>
      <Box
        sx={{
          display: 'flex',
          flex: 1,
          justifyContent: 'center',
          alignItems: 'center',
        }}
      >
        <Typography level="h3" color="neutral">
          {t('projectDialog.selectProject')}
        </Typography>
        <ProjectSelectionModal
          open={open}
          onClose={() => {
            /* non-dismissable on this page */
          }}
          dismissable={false}
          // The whole instance's notices, as there is no project yet; inside
          // the dialog, which hides the page behind it from screen readers.
          header={<NoticeBanner />}
        />
      </Box>
    </Stack>
  );
}
