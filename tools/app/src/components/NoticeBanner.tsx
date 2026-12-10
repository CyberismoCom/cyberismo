// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useParams } from 'react-router';
import { Box, Typography } from '@mui/joy';
import { useNotices } from '@/lib/api/notices';
import { noticeBanners } from '@/lib/notices';

/**
 * The host's notices, one strip per sender: who says it, as the host
 * labels it, then the whole instance's and the viewed project's texts.
 */
export default function NoticeBanner() {
  const { projectPrefix } = useParams();
  const { data } = useNotices(projectPrefix);
  const banners = noticeBanners(data ?? []);
  if (banners.length === 0) return null;
  return banners.map(({ from, texts }) => (
    <Box
      key={from ?? ''}
      role="status"
      data-cy="notice"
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
      {from && (
        <Typography
          level="body-sm"
          fontWeight="lg"
          textColor="inherit"
          sx={{ flex: 'none' }}
        >
          {from}
        </Typography>
      )}
      <Typography
        level="body-sm"
        textColor="inherit"
        // A long word, such as a URL, wraps rather than widening the strip.
        sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 0 }}
      >
        {texts.join('\n')}
      </Typography>
    </Box>
  ));
}
