// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useMemo,
  useState,
} from 'react';
import { Box, Button, Stack } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import { useWriteLabel } from '@/lib/hooks/changeset';
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror';
import CodeMirror from '@uiw/react-codemirror';
import { StreamLanguage } from '@codemirror/language';
import { EditorView, lineNumbers } from '@codemirror/view';
import { asciidoc } from 'codemirror-asciidoc';
import AsciiDocToolbar from '@/components/AsciiDocToolbar';
import {
  addAttachment,
  handleAttachmentDrop,
  useSaveKeymap,
} from '@/lib/codemirror';
import { useIsDarkMode } from '@/lib/hooks';
import { CODE_MIRROR_BASE_PROPS, CODE_MIRROR_THEMES } from '@/lib/constants';
import type { CardView } from '@/lib/api/types';

const extensions = [
  StreamLanguage.define(asciidoc),
  EditorView.lineWrapping,
  lineNumbers(),
];

type Attachment = CardView['attachments'][number];

export type ContentEditorHandle = {
  insertAttachment: (attachment: Attachment) => void;
};

export const ContentEditor = forwardRef<
  ContentEditorHandle,
  {
    value: string;
    editable: boolean;
    dirty: boolean;
    cardKey: string;
    attachments: Attachment[];
    onChange: (value: string) => void;
    onSave: () => void;
    onCancel: () => void;
  }
>(function ContentEditor(
  { value, editable, dirty, cardKey, attachments, onChange, onSave, onCancel },
  ref,
) {
  const { t } = useTranslation();
  const writeLabel = useWriteLabel();
  const isDarkMode = useIsDarkMode();
  const [view, setView] = useState<EditorView | null>(null);
  const [editor, setEditor] = useState<HTMLDivElement | null>(null);

  // Cmd/Ctrl+S (and Cmd/Ctrl+Enter) saves the content when dirty.
  const saveExtension = useSaveKeymap(view, { onSave, canSave: dirty });
  const cmExtensions = useMemo(
    () => [...extensions, saveExtension],
    [saveExtension],
  );

  useImperativeHandle(
    ref,
    () => ({
      insertAttachment: (attachment: Attachment) => {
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
    <Box
      data-cy="contentEditor"
      border="1px solid"
      borderColor={dirty ? 'primary.outlinedBorder' : 'neutral.outlinedBorder'}
      borderRadius="sm"
      padding={{ xs: 1, sm: 1.5 }}
      sx={{ '& .cm-gutters': { bgcolor: 'background.level1' } }}
    >
      <Stack spacing={1}>
        {editable && <AsciiDocToolbar view={view} cardKey={cardKey} />}
        <CodeMirror
          {...CODE_MIRROR_BASE_PROPS}
          ref={setCmRef}
          theme={
            isDarkMode ? CODE_MIRROR_THEMES.dark : CODE_MIRROR_THEMES.light
          }
          extensions={cmExtensions}
          value={value}
          editable={editable}
          readOnly={!editable}
          onChange={onChange}
          onDrop={(e) =>
            handleAttachmentDrop(e, view, editor, attachments, cardKey)
          }
        />
        {editable && (
          <Stack direction="row" spacing={0.5} justifyContent="flex-end">
            <Button
              size="sm"
              variant="plain"
              color="neutral"
              data-cy="contentCancelButton"
              disabled={!dirty}
              onClick={onCancel}
            >
              {t('cancel')}
            </Button>
            <Button
              size="sm"
              variant="soft"
              color="primary"
              data-cy="contentSaveButton"
              disabled={!dirty}
              onClick={onSave}
            >
              {writeLabel('save')}
            </Button>
          </Stack>
        )}
      </Stack>
    </Box>
  );
});
