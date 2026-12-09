// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import CodeMirror, { type ReactCodeMirrorProps } from '@uiw/react-codemirror';
import { useIsDarkMode } from '@/lib/hooks';
import {
  CODE_MIRROR_CONFIG_PROPS,
  CODE_MIRROR_THEMES,
} from './codeMirrorProps';

/** A plain CodeMirror editor with line numbers, in the app's theme. */
export function CodeEditor(props: ReactCodeMirrorProps) {
  const isDarkMode = useIsDarkMode();
  return (
    <CodeMirror
      {...CODE_MIRROR_CONFIG_PROPS}
      theme={isDarkMode ? CODE_MIRROR_THEMES.dark : CODE_MIRROR_THEMES.light}
      {...props}
    />
  );
}

export default CodeEditor;
