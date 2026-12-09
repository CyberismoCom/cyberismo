// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// CodeMirror, its themes and the AsciiDoc toolbar load only when an editor
// opens, so reading cards does not download them. Import editors from here,
// not from the modules this file loads.

import {
  forwardRef,
  lazy,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
} from 'react';
import { Box, CircularProgress } from '@mui/joy';
import type { EditorView } from '@codemirror/view';
import type { CardAttachment } from '@cyberismo/model';
import { LoadOnDemand } from '@/components/LoadOnDemand';
import type {
  AsciiDocEditorHandle,
  AsciiDocEditorProps,
} from './AsciiDocEditor';

const LazyAsciiDocEditor = lazy(() =>
  import('./asciiDocEditing').then((m) => ({ default: m.AsciiDocEditor })),
);
const LazyAsciiDocToolbar = lazy(() =>
  import('./asciiDocEditing').then((m) => ({ default: m.AsciiDocToolbar })),
);
const LazyCodeEditor = lazy(() => import('./CodeEditor'));

export type { AsciiDocEditorHandle, AsciiDocEditorProps };

function EditorFallback() {
  return (
    <Box display="flex" justifyContent="center" padding={2}>
      <CircularProgress size="sm" />
    </Box>
  );
}

/**
 * The AsciiDoc editor. An attachment inserted before the editor has loaded
 * and mounted is inserted once it has.
 */
export const AsciiDocEditor = forwardRef<
  AsciiDocEditorHandle,
  AsciiDocEditorProps
>(function AsciiDocEditor({ onViewChange, ...props }, ref) {
  const editorRef = useRef<AsciiDocEditorHandle>(null);
  const pending = useRef<CardAttachment[]>([]);
  const [mounted, setMounted] = useState(false);

  const handleViewChange = useCallback(
    (view: EditorView | null) => {
      setMounted(!!view);
      onViewChange?.(view);
    },
    [onViewChange],
  );

  useEffect(() => {
    if (!mounted || !editorRef.current) return;
    for (const attachment of pending.current) {
      editorRef.current.insertAttachment(attachment);
    }
    pending.current = [];
  }, [mounted]);

  useImperativeHandle(
    ref,
    () => ({
      insertAttachment: (attachment: CardAttachment) => {
        if (mounted && editorRef.current) {
          editorRef.current.insertAttachment(attachment);
        } else {
          pending.current.push(attachment);
        }
      },
    }),
    [mounted],
  );

  return (
    <LoadOnDemand fallback={<EditorFallback />}>
      <LazyAsciiDocEditor
        {...props}
        ref={editorRef}
        onViewChange={handleViewChange}
      />
    </LoadOnDemand>
  );
});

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
