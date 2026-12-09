// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// CodeMirror, its themes and the AsciiDoc toolbar load only when an editor
// opens, so reading cards does not download them. Import editors from here,
// not from the modules this file loads.

import { lazy, Suspense, type ComponentProps } from 'react';
import { Box, CircularProgress } from '@mui/joy';

const LazyAsciiDocEditor = lazy(() =>
  import('./asciiDocEditing').then((m) => ({ default: m.AsciiDocEditor })),
);
const LazyAsciiDocToolbar = lazy(() =>
  import('./asciiDocEditing').then((m) => ({ default: m.AsciiDocToolbar })),
);
const LazyCodeEditor = lazy(() => import('./CodeEditor'));

export type {
  AsciiDocEditorHandle,
  AsciiDocEditorProps,
} from './AsciiDocEditor';

function EditorFallback() {
  return (
    <Box display="flex" justifyContent="center" padding={2}>
      <CircularProgress size="sm" />
    </Box>
  );
}

export function AsciiDocEditor(
  props: ComponentProps<typeof LazyAsciiDocEditor>,
) {
  return (
    <Suspense fallback={<EditorFallback />}>
      <LazyAsciiDocEditor {...props} />
    </Suspense>
  );
}

export function CodeEditor(props: ComponentProps<typeof LazyCodeEditor>) {
  return (
    <Suspense fallback={<EditorFallback />}>
      <LazyCodeEditor {...props} />
    </Suspense>
  );
}

export function AsciiDocToolbar(
  props: ComponentProps<typeof LazyAsciiDocToolbar>,
) {
  return (
    <Suspense fallback={null}>
      <LazyAsciiDocToolbar {...props} />
    </Suspense>
  );
}
