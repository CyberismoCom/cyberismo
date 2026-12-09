// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useState,
} from 'react';
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror';
import CodeMirror from '@uiw/react-codemirror';
import { StreamLanguage } from '@codemirror/language';
import { EditorView, lineNumbers } from '@codemirror/view';
import { asciidoc } from 'codemirror-asciidoc';
import type { CardAttachment } from '@cyberismo/model';
import {
  addAttachment,
  handleAttachmentDragOver,
  handleAttachmentDrop,
  useSaveKeymap,
} from '@/lib/codemirror';
import { useIsDarkMode } from '@/lib/hooks';
import { CODE_MIRROR_BASE_PROPS, CODE_MIRROR_THEMES } from './codeMirrorProps';

const extensions = [
  StreamLanguage.define(asciidoc),
  EditorView.lineWrapping,
  lineNumbers(),
];

export type AsciiDocEditorHandle = {
  insertAttachment: (attachment: CardAttachment) => void;
};

export type AsciiDocEditorProps = {
  value: string;
  onChange: (value: string) => void;
  cardKey: string;
  attachments: CardAttachment[] | undefined;
  /** Runs on Cmd/Ctrl+S and Cmd/Ctrl+Enter when `canSave` is not false. */
  onSave: () => void;
  /** Runs on Escape, when given. */
  onCancel?: () => void;
  canSave?: boolean;
  editable?: boolean;
  /** Gets the editor view once it mounts, and null when it unmounts. */
  onViewChange?: (view: EditorView | null) => void;
};

/** The CodeMirror editor for AsciiDoc card content. */
export const AsciiDocEditor = forwardRef<
  AsciiDocEditorHandle,
  AsciiDocEditorProps
>(function AsciiDocEditor(
  {
    value,
    onChange,
    cardKey,
    attachments,
    onSave,
    onCancel,
    canSave,
    editable = true,
    onViewChange,
  },
  ref,
) {
  const isDarkMode = useIsDarkMode();
  const [view, setView] = useState<EditorView | null>(null);
  const [editor, setEditor] = useState<HTMLDivElement | null>(null);

  const saveExtension = useSaveKeymap(view, { onSave, onCancel, canSave });
  const cmExtensions = useMemo(
    () => [...extensions, saveExtension],
    [saveExtension],
  );

  useEffect(() => {
    onViewChange?.(view);
  }, [view, onViewChange]);
  useEffect(() => () => onViewChange?.(null), [onViewChange]);

  useImperativeHandle(
    ref,
    () => ({
      insertAttachment: (attachment: CardAttachment) => {
        if (view) addAttachment(view, attachment, cardKey);
      },
    }),
    [view, cardKey],
  );

  const setCmRef = useCallback((cmRef: ReactCodeMirrorRef) => {
    if (!cmRef?.view || !cmRef?.editor) {
      setView(null);
      setEditor(null);
      return;
    }
    setView(cmRef.view);
    setEditor(cmRef.editor as HTMLDivElement);
  }, []);

  return (
    <CodeMirror
      {...CODE_MIRROR_BASE_PROPS}
      ref={setCmRef}
      theme={isDarkMode ? CODE_MIRROR_THEMES.dark : CODE_MIRROR_THEMES.light}
      extensions={cmExtensions}
      value={value}
      editable={editable}
      readOnly={!editable}
      onChange={onChange}
      onDragOver={handleAttachmentDragOver}
      onDrop={(e) =>
        handleAttachmentDrop(e, view, editor, attachments, cardKey)
      }
    />
  );
});

export default AsciiDocEditor;
