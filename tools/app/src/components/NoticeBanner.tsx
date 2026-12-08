// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Box, Typography } from '@mui/joy';
import { useNotices } from '@/lib/api/notices';
import { noticeBanners } from '@/lib/notices';

/**
 * The notices of the host and of the instance's administrators, one strip
 * per source under the toolbar: who says it, then the whole instance's and
 * the viewed project's texts.
 */
export default function NoticeBanner() {
  const { projectPrefix } = useParams();
  const { data } = useNotices(projectPrefix);
  const { t } = useTranslation();
  const banners = noticeBanners(data ?? [], projectPrefix);
  if (banners.length === 0) return null;
  return banners.map(({ source, texts }) => (
    <Box
      key={source}
      role="status"
      data-cy={`notice-${source}`}
      sx={{
        display: 'flex',
        gap: 1,
        alignItems: 'baseline',
        justifyContent: 'center',
        px: 2,
        py: 1,
        bgcolor: 'warning.softBg',
        color: 'warning.softColor',
        borderBottom: '1px solid',
        borderColor: 'warning.outlinedBorder',
      }}
    >
      <Typography
        level="body-sm"
        fontWeight="lg"
        textColor="inherit"
        sx={{ flex: 'none' }}
      >
        {t(`notices.${source}`)}
      </Typography>
      <Typography
        level="body-sm"
        textColor="inherit"
        sx={{ whiteSpace: 'pre-wrap' }}
      >
        {texts.join('\n')}
      </Typography>
    </Box>
  ));
}
