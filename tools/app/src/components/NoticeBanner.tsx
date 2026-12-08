// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Alert, Stack, Typography } from '@mui/joy';
import CampaignOutlined from '@mui/icons-material/CampaignOutlined';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
import { useNotices } from '@/lib/api/notices';
import { noticeBanners } from '@/lib/notices';

/**
 * The notices of the host and of the instance's administrators, one banner
 * per source: the whole instance's and those of the project being viewed.
 */
export default function NoticeBanner() {
  const { projectPrefix } = useParams();
  const { data } = useNotices(projectPrefix);
  const { t } = useTranslation();
  const banners = noticeBanners(data ?? [], projectPrefix);
  if (banners.length === 0) return null;
  return (
    <Stack>
      {banners.map(({ source, texts }) => (
        <Alert
          key={source}
          role="status"
          data-cy={`notice-${source}`}
          color={source === 'host' ? 'warning' : 'primary'}
          variant="soft"
          startDecorator={
            source === 'host' ? <InfoOutlined /> : <CampaignOutlined />
          }
          // A full-width strip under the toolbar, which has no corners either.
          sx={{ borderRadius: 0, alignItems: 'flex-start' }}
        >
          <Stack>
            <Typography level="title-sm" textColor="inherit">
              {t(`notices.${source}`)}
            </Typography>
            {texts.map((text, index) => (
              <Typography
                key={index}
                level="body-sm"
                textColor="inherit"
                sx={{ whiteSpace: 'pre-line' }}
              >
                {text}
              </Typography>
            ))}
          </Stack>
        </Alert>
      ))}
    </Stack>
  );
}
