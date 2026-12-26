// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useId, useState } from 'react';
import { Box, Button, Drawer, IconButton, Stack, Typography } from '@mui/joy';
import CloseIcon from '@mui/icons-material/Close';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { useTranslation } from 'react-i18next';
import { TAP, useVisualViewport } from './touch';

const blurFocused = () => {
  const focused = document.activeElement;
  if (focused instanceof HTMLElement) focused.blur();
};

/** One filter in the sheet: its name, what it is set to, and its control. */
export interface SheetRow {
  key: string;
  name: string;
  /** What the filter is set to, or what it means when not set. */
  value: string;
  set: boolean;
  content: React.ReactNode;
}

/** A line of text between the rows, such as a heading. */
export interface SheetNote {
  key: string;
  note: string;
}

/**
 * Every filter on one screen, each a row that opens in place. A change
 * applies at once; the button at the bottom only closes the sheet.
 */
export function FilterSheet({
  open,
  onClose,
  rows,
  onClearAll,
  showLabel,
}: {
  open: boolean;
  onClose: () => void;
  rows: (SheetRow | SheetNote)[];
  onClearAll: () => void;
  /** The text of the closing button, such as "Show 4 cards". */
  showLabel: string;
}) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState<string>();
  const id = useId();
  // The sheet stays above the on-screen keyboard.
  const viewport = useVisualViewport();
  // Leave the focused input first, so a value it commits on blur is kept.
  const close = () => {
    blurFocused();
    onClose();
  };
  return (
    <Drawer
      open={open}
      onClose={close}
      anchor="bottom"
      slotProps={{
        content: {
          'aria-label': t('search.filters'),
          sx: {
            height: viewport.height,
            top: 'auto',
            bottom: viewport.bottom,
          },
        },
      }}
    >
      <Stack
        direction="row"
        alignItems="center"
        sx={{
          minHeight: 56,
          pl: 2,
          pr: 1,
          borderBottom: '1px solid',
          borderColor: 'divider',
        }}
      >
        <Typography level="title-lg" sx={{ flex: 1 }}>
          {t('search.filters')}
        </Typography>
        <IconButton
          variant="plain"
          color="neutral"
          aria-label={t('search.closeFilters')}
          onClick={close}
          sx={TAP}
        >
          <CloseIcon />
        </IconButton>
      </Stack>
      <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        {rows.map((row) => {
          if ('note' in row)
            return (
              <Typography
                key={row.key}
                level="body-xs"
                sx={{ px: 2, pt: 2, pb: 1, color: 'text.tertiary' }}
              >
                {row.note}
              </Typography>
            );
          const expanded = opened === row.key;
          const region = `${id}-${row.key}`;
          return (
            <Box
              key={row.key}
              sx={{ borderBottom: '1px solid', borderColor: 'divider' }}
            >
              <Box
                component="button"
                type="button"
                aria-expanded={expanded}
                aria-controls={region}
                onClick={() => {
                  // iOS leaves an input focused when a button is tapped;
                  // leaving it commits what it holds before its row closes.
                  blurFocused();
                  setOpened(expanded ? undefined : row.key);
                }}
                sx={{
                  all: 'unset',
                  boxSizing: 'border-box',
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 1.5,
                  minHeight: 48,
                  px: 2,
                  cursor: 'pointer',
                  '&:focus-visible': {
                    outline: '2px solid',
                    outlineColor: 'var(--joy-palette-focusVisible)',
                    outlineOffset: -2,
                  },
                }}
              >
                <Typography level="title-sm" sx={{ flex: 'none' }}>
                  {row.name}
                </Typography>
                <Typography
                  level="body-sm"
                  noWrap
                  sx={{
                    flex: 1,
                    minWidth: 0,
                    textAlign: 'right',
                    ...(row.set
                      ? { color: 'primary.700', fontWeight: 'md' }
                      : { color: 'text.tertiary' }),
                  }}
                >
                  {row.value}
                </Typography>
                <ExpandMoreIcon
                  aria-hidden
                  sx={{
                    color: 'text.tertiary',
                    transform: expanded ? 'rotate(180deg)' : undefined,
                  }}
                />
              </Box>
              {expanded && (
                <Box id={region} sx={{ px: 2, pb: 1 }}>
                  {row.content}
                </Box>
              )}
            </Box>
          );
        })}
      </Box>
      <Stack
        direction="row"
        spacing={1}
        sx={{ px: 2, py: 1.5, borderTop: '1px solid', borderColor: 'divider' }}
      >
        <Button
          variant="plain"
          color="neutral"
          onClick={() => {
            setOpened(undefined);
            onClearAll();
          }}
          sx={{ minHeight: 44 }}
        >
          {t('search.clearAll')}
        </Button>
        <Button onClick={close} sx={{ flex: 1, minHeight: 44 }}>
          {showLabel}
        </Button>
      </Stack>
    </Drawer>
  );
}
