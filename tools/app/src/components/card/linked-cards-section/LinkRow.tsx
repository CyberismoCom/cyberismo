// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Box, Divider, Link, Stack, Tooltip, Typography } from '@mui/joy';
import { Link as RouterLink } from 'react-router';
import { useTranslation } from 'react-i18next';
import LockOutlined from '@mui/icons-material/LockOutlined';
import type { CalculationLink } from '@cyberismo/model';
import { useScopedPath } from '@/lib/hooks/changeset';

type LinkRowProps = {
  link: CalculationLink;
  locked?: boolean;
  /** False when the linked card is not part of a static export: no link then. */
  exported?: boolean;
};

export function LinkRow({
  link,
  locked = false,
  exported = true,
}: LinkRowProps) {
  const { t } = useTranslation();
  const scoped = useScopedPath();
  const keyText = (
    <Typography
      data-cy="cardLink"
      level="body-xs"
      component="span"
      sx={{ fontFamily: 'inherit' }}
    >
      {link.key}
    </Typography>
  );
  return (
    <Stack
      direction={{ xs: 'column', md: 'row' }}
      alignItems={{ xs: 'stretch', md: 'center' }}
      sx={{
        borderLeft: '3px solid',
        borderColor: 'neutral.300',
        paddingX: 0.5,
        marginY: 0.5,
      }}
    >
      <Typography
        data-cy="cardLinkType"
        level="body-xs"
        sx={{
          width: { xs: '100%', md: '40%' },
          maxWidth: { md: 150 },
          flexShrink: 0,
          whiteSpace: 'normal',
          position: 'relative',
        }}
      >
        {link.displayName}
      </Typography>
      <Stack direction="row" alignItems="center" gap={1} flexGrow={1}>
        <Box
          sx={{
            width: 110,
            flexShrink: 0,
            fontFamily: 'code',
            fontSize: 'xs',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {link.connector ? (
            link.url ? (
              <Link
                data-cy="cardLink"
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                sx={{
                  display: 'inline',
                  fontFamily: 'inherit',
                  fontSize: 'inherit',
                }}
              >
                {link.key}
              </Link>
            ) : (
              keyText
            )
          ) : !exported ? (
            keyText
          ) : (
            <RouterLink data-cy="cardLink" to={scoped(`/cards/${link.key}`)}>
              <Link
                component="span"
                fontSize="xs"
                fontWeight="bold"
                sx={{ display: 'inline', fontFamily: 'inherit' }}
              >
                {link.key}
              </Link>
            </RouterLink>
          )}
        </Box>
        <Divider orientation="vertical" />
        <Typography data-cy="cardLinkTitle" level="body-xs">
          {link.title}
        </Typography>
        {link.linkDescription && (
          <>
            <Typography level="body-xs" color="neutral">
              —
            </Typography>
            <Typography
              data-cy="cardLinkDescription"
              level="body-xs"
              color="neutral"
            >
              {link.linkDescription}
            </Typography>
          </>
        )}
        {locked && (
          <Tooltip title={t('linkForm.calculatedLink')} disableInteractive>
            <LockOutlined
              data-cy="cardLinkLocked"
              sx={{
                height: 14,
                width: 14,
                ml: 'auto',
                color: 'neutral.500',
              }}
            />
          </Tooltip>
        )}
      </Stack>
    </Stack>
  );
}
