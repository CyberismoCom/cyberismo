// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactCodeMirrorProps } from '@uiw/react-codemirror';
import { vscodeDark } from '@uiw/codemirror-theme-vscode';
import { githubLight } from '@uiw/codemirror-theme-github';

export const CODE_MIRROR_BASE_PROPS: ReactCodeMirrorProps = {
  basicSetup: {
    lineNumbers: false,
  },
  style: {
    border: '1px solid',
    borderColor: 'rgba(0,0,0,0.23)',
    borderRadius: 'var(--joy-radius-sm)',
  },
};

export const CODE_MIRROR_CONFIG_PROPS: ReactCodeMirrorProps = Object.assign(
  {},
  CODE_MIRROR_BASE_PROPS,
  {
    basicSetup: {
      lineNumbers: true,
    },
  },
);

export const CODE_MIRROR_THEMES = {
  light: githubLight,
  dark: vscodeDark,
};
