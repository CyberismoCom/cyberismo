// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Box, Button, Stack } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import type { EditorView } from '@codemirror/view';
import {
  AsciiDocEditor,
  AsciiDocToolbar,
  type AsciiDocEditorHandle,
} from '@/components/code-editor';
import type { CardView } from '@/lib/api/types';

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
  const [view, setView] = useState<EditorView | null>(null);
  const editorRef = useRef<AsciiDocEditorHandle>(null);

  useImperativeHandle(
    ref,
    () => ({
      insertAttachment: (attachment: Attachment) => {
        editorRef.current?.insertAttachment(attachment);
      },
    }),
    [],
  );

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
        {/* Cmd/Ctrl+S (and Cmd/Ctrl+Enter) saves the content when dirty. */}
        <AsciiDocEditor
          ref={editorRef}
          value={value}
          editable={editable}
          cardKey={cardKey}
          attachments={attachments}
          onChange={onChange}
          onSave={onSave}
          canSave={dirty}
          onViewChange={setView}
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
              {t('save')}
            </Button>
          </Stack>
        )}
      </Stack>
    </Box>
  );
});
