// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useRef, useState } from 'react';
import { Box, Button, Sheet, Stack, Typography } from '@mui/joy';
import { useMediaQuery } from '@mui/material';
import { useTranslation } from 'react-i18next';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';

/** A filter bar button that opens a panel which stays open while you pick. */
export function FilterButton({
  label,
  active,
  disabled,
  children,
  width = 280,
  defaultOpen = false,
}: {
  label: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  children: React.ReactNode | ((close: () => void) => React.ReactNode);
  width?: number;
  defaultOpen?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen);
  const ref = useRef<HTMLDivElement>(null);
  // On a phone the panel is a sheet from the bottom of the screen; the bar
  // scrolls sideways there, so a dropdown under the button would be cut off.
  const phone = useMediaQuery('(max-width: 599.95px)', { noSsr: true });
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <Box ref={ref} sx={{ position: 'relative' }}>
      <Button
        size="sm"
        variant={active ? 'soft' : 'outlined'}
        color={active ? 'primary' : 'neutral'}
        disabled={disabled}
        endDecorator={<ExpandMoreIcon />}
        onClick={() => setOpen((o) => !o)}
      >
        {label}
      </Button>
      {open && phone && (
        <>
          <Box
            onClick={() => setOpen(false)}
            sx={{
              position: 'fixed',
              inset: 0,
              bgcolor: 'rgba(11 13 14 / 0.45)',
              zIndex: 'modal',
            }}
          />
          <Sheet
            role="dialog"
            aria-label={typeof label === 'string' ? label : undefined}
            sx={{
              position: 'fixed',
              left: 0,
              right: 0,
              bottom: 0,
              maxHeight: '75dvh',
              display: 'flex',
              flexDirection: 'column',
              borderTopLeftRadius: 'var(--joy-radius-sm)',
              borderTopRightRadius: 'var(--joy-radius-sm)',
              boxShadow: 'lg',
              zIndex: 'modal',
            }}
          >
            <Stack
              direction="row"
              alignItems="center"
              sx={{
                px: 2,
                py: 1,
                borderBottom: '1px solid',
                borderColor: 'divider',
              }}
            >
              <Typography level="title-md" sx={{ flex: 1 }}>
                {label}
              </Typography>
              <Button
                variant="plain"
                onClick={() => setOpen(false)}
                sx={{ minHeight: 40 }}
              >
                {t('search.done')}
              </Button>
            </Stack>
            <Box sx={{ overflow: 'auto', p: 1.5 }}>
              {typeof children === 'function'
                ? children(() => setOpen(false))
                : children}
            </Box>
          </Sheet>
        </>
      )}
      {open && !phone && (
        <Sheet
          variant="outlined"
          sx={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            left: 0,
            width,
            maxHeight: 420,
            overflow: 'auto',
            borderRadius: 'sm',
            boxShadow: 'md',
            zIndex: 'tooltip',
            p: 1,
          }}
        >
          {typeof children === 'function'
            ? children(() => setOpen(false))
            : children}
        </Sheet>
      )}
    </Box>
  );
}
