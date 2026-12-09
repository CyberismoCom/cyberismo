// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// CodeMirror, its themes and the AsciiDoc toolbar load only when an editor
// opens, so reading cards does not download them. Import editors from here,
// not from the modules this file loads.

import { lazy, type ComponentProps } from 'react';
import { Box, CircularProgress } from '@mui/joy';
import { LoadOnDemand } from '@/components/LoadOnDemand';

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
    <LoadOnDemand fallback={<EditorFallback />}>
      <LazyAsciiDocEditor {...props} />
    </LoadOnDemand>
  );
}

export function CodeEditor(props: ComponentProps<typeof LazyCodeEditor>) {
  return (
    <LoadOnDemand fallback={<EditorFallback />}>
      <LazyCodeEditor {...props} />
    </LoadOnDemand>
  );
}

export function AsciiDocToolbar(
  props: ComponentProps<typeof LazyAsciiDocToolbar>,
) {
  return (
    <LoadOnDemand fallback={null}>
      <LazyAsciiDocToolbar {...props} />
    </LoadOnDemand>
  );
}
