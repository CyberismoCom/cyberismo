// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { extendTheme } from '@mui/joy/styles';

const theme = extendTheme({
  colorSchemes: {
    dark: {
      palette: {
        background: {
          body: '#0d1117',
          surface: '#161b22',
          level1: '#1c2128',
          level2: '#22272e',
        },
        neutral: {
          softBg: '#22272e',
        },
        primary: {
          // Lighter blues for better contrast on dark backgrounds
          500: '#58a6ff',
          600: '#79c0ff',
          700: '#a5d6ff',
        },
      },
    },
  },
  // One corner for every rectangle (radius.sm), see Design system in
  // ARCHITECTURE.md. Joy's own defaults round cards and dialogs more than the
  // controls inside them.
  components: {
    JoyCard: {
      styleOverrides: {
        root: ({ theme, ownerState }) => ({
          '--Card-radius': theme.vars.radius.sm,
          // Joy's sm padding (10px) is off the spacing scale.
          ...(ownerState.size === 'sm' && {
            '--Card-padding': theme.spacing(1.5),
          }),
        }),
      },
    },
    JoyCardActions: {
      styleOverrides: {
        // Joy shrinks buttons in a card to the card's nested radius (2.5px).
        root: ({ theme }) => ({
          '--Button-radius': theme.vars.radius.sm,
          '--IconButton-radius': theme.vars.radius.sm,
        }),
      },
    },
    JoyModalDialog: {
      styleOverrides: {
        root: ({ theme }) => ({
          '--Card-radius': theme.vars.radius.sm,
        }),
      },
    },
    JoyDialogActions: {
      styleOverrides: {
        // Joy shrinks buttons in the actions of a dialog to the dialog's
        // nested radius, as in a card.
        root: ({ theme }) => ({
          '--Button-radius': theme.vars.radius.sm,
          '--IconButton-radius': theme.vars.radius.sm,
        }),
      },
    },
    JoyAlert: {
      styleOverrides: {
        // Joy shrinks buttons in an alert to the alert's nested radius (3px).
        root: ({ theme }) => ({
          '--Button-radius': theme.vars.radius.sm,
          '--IconButton-radius': theme.vars.radius.sm,
        }),
      },
    },
  },
});

export default theme;
