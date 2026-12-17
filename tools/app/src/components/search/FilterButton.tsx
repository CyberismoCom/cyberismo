// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Button, Drawer, Sheet, Stack, Typography } from '@mui/joy';
import Popper from '@mui/material/Popper';
import { useTranslation } from 'react-i18next';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { BACKDROP, TAP, useSheets, useVisualViewport } from './touch';

/** Space kept between a dropdown and the edges of the screen. */
const EDGE = 16;

/**
 * A filter bar chip that opens a panel which stays open while you pick: a
 * sheet from the bottom of a small screen, else a dropdown under the chip.
 */
export function FilterButton({
  label,
  active,
  disabled,
  children,
  width = 280,
  defaultOpen = false,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  children: React.ReactNode | ((close: () => void) => React.ReactNode);
  width?: number;
  defaultOpen?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen);
  const [chip, setChip] = useState<HTMLButtonElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const sheets = useSheets();
  const viewport = useVisualViewport();
  // A sheet never gets shorter while it is open, so it does not jump while
  // the list under a find box shrinks.
  const [tallest, setTallest] = useState(0);
  const measure = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const observer = new ResizeObserver(() =>
      setTallest((h) => Math.max(h, node.offsetHeight)),
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      setTallest(0);
    };
  }, []);
  const close = () => {
    setOpen(false);
    chip?.focus();
  };
  const body = typeof children === 'function' ? children(close) : children;

  // A dropdown closes on Escape and on a press outside it and its chip.
  useEffect(() => {
    if (!open || sheets) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (panel.current?.contains(target) || chip?.contains(target)) return;
      // Leave the focused input first, so a value it commits on blur is kept.
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && panel.current?.contains(focused))
        focused.blur();
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      chip?.focus();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, sheets, chip]);

  const cap = Math.min(
    Math.round(window.innerHeight * 0.75),
    viewport.height - EDGE,
  );

  // The dropdown may use the room on the side it opens to.
  const rect = open && !sheets ? chip?.getBoundingClientRect() : null;
  const room = rect
    ? Math.max(window.innerHeight - rect.bottom, rect.top) - EDGE - 4
    : 0;

  return (
    <>
      <Button
        ref={setChip}
        size="sm"
        variant={active ? 'soft' : 'outlined'}
        color={active ? 'primary' : 'neutral'}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        endDecorator={<ExpandMoreIcon />}
        onClick={() => setOpen((o) => !o)}
        sx={{
          // The soft chip gets a border too, so both have one height.
          border: '1px solid',
          borderColor: active ? 'transparent' : undefined,
          maxWidth: 280,
          ...TAP,
        }}
      >
        <Box
          component="span"
          sx={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {label}
        </Box>
      </Button>
      {sheets ? (
        <Drawer
          open={open}
          onClose={close}
          anchor="bottom"
          slotProps={{
            backdrop: BACKDROP,
            content: {
              'aria-label': label,
              sx: {
                // As tall as its content, up to three quarters of the
                // screen; it moves above the keyboard.
                height: 'auto',
                maxHeight: cap,
                minHeight: Math.min(tallest, cap),
                top: 'auto',
                bottom: viewport.bottom,
                borderTopLeftRadius: 'var(--joy-radius-sm)',
                borderTopRightRadius: 'var(--joy-radius-sm)',
              },
            },
          }}
        >
          <Stack ref={measure} sx={{ flex: 1, minHeight: 0 }}>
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
              <Typography level="title-md" noWrap sx={{ flex: 1 }}>
                {label}
              </Typography>
              <Button variant="plain" onClick={close} sx={TAP}>
                {t('search.done')}
              </Button>
            </Stack>
            <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto', p: 1.5 }}>
              {body}
            </Box>
          </Stack>
        </Drawer>
      ) : (
        <Popper
          open={open && !!chip}
          anchorEl={chip}
          // Next to its chip in the page, so Tab moves from the chip into it;
          // fixed, so a scrolling chip row does not clip it.
          disablePortal
          popperOptions={{ strategy: 'fixed' }}
          placement="bottom-start"
          // Above the page, below dialogs.
          sx={{ zIndex: 'var(--joy-zIndex-popup)' }}
          modifiers={[
            { name: 'offset', options: { offset: [0, 4] } },
            {
              name: 'flip',
              options: {
                fallbackPlacements: ['bottom-end', 'top-start', 'top-end'],
              },
            },
            { name: 'preventOverflow', options: { padding: EDGE / 2 } },
          ]}
        >
          <Sheet
            ref={panel}
            role="dialog"
            aria-label={label}
            variant="outlined"
            sx={{
              width: `min(${width}px, calc(100vw - ${EDGE}px))`,
              maxHeight: `min(420px, ${room}px)`,
              overflow: 'auto',
              borderRadius: 'sm',
              boxShadow: 'md',
              p: 1,
            }}
          >
            {body}
          </Sheet>
        </Popper>
      )}
    </>
  );
}
