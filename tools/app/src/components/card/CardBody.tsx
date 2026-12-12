// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';

import {
  Box,
  Button,
  CircularProgress,
  IconButton,
  Stack,
  Tooltip,
  Typography,
} from '@mui/joy';
import { useCanWriteCard } from '@/lib/auth';
import EditIcon from '@mui/icons-material/Edit';
import VisibilityIcon from '@mui/icons-material/Visibility';

import { useAppDispatch, useAppSelector } from '@/lib/hooks';
import { isEdited } from '@/lib/slices/pageState';
import { addNotification } from '@/lib/slices/notifications';

import { renderCardHtml } from '@/components/card/renderCardContent';
import type { CardView } from '@/lib/api/types';
import type { CardAttachment, RenderedParts } from '@cyberismo/model';
import type { EditorView } from '@codemirror/view';
import {
  AsciiDocEditor,
  AsciiDocToolbar,
  type AsciiDocEditorHandle,
} from '@/components/code-editor';
import { useTranslation } from 'react-i18next';
import { parseContent } from '@/lib/api/actions/card.js';
import { adocToHtml } from '@/lib/asciidoc';

type CardBodyProps = {
  card: CardView;
  /** The card's content, already converted from AsciiDoc by the owning layout. */
  htmlContent: string;
  preview?: boolean;
  onContentSave?: (content: string) => Promise<void>;
  onEditingChange?: (editing: boolean) => void;
};

export type CardBodyHandle = {
  insertAttachment: (attachment: CardAttachment) => void;
  enterEdit: () => void;
};

export const CardBody = forwardRef<CardBodyHandle, CardBodyProps>(
  function CardBody(
    { card, htmlContent, preview, onContentSave, onEditingChange },
    ref,
  ) {
    const [contentRef, setContentRef] = useState<HTMLDivElement | null>(null);

    const lastTitle = useAppSelector((state) => state.page.title);
    const cardKey = useAppSelector((state) => state.page.cardKey);
    const isEditedValue = useAppSelector((state) => state.page.isEdited);

    const dispatch = useAppDispatch();
    const { t } = useTranslation();
    const canWrite = useCanWriteCard();

    // Inline editing state
    const [editing, setEditing] = useState(false);
    const editContentRef = useRef(card.rawContent || '');
    const [cmView, setCmView] = useState<EditorView | null>(null);
    const editorRef = useRef<AsciiDocEditorHandle>(null);
    const [previewing, setPreviewing] = useState(false);
    const [previewHtml, setPreviewHtml] = useState<{
      html: string;
      parts: RenderedParts;
    } | null>(null);

    const canEdit = !preview && !!onContentSave && canWrite;

    useEffect(() => {
      onEditingChange?.(editing);
    }, [editing, onEditingChange]);

    useImperativeHandle(
      ref,
      () => ({
        insertAttachment: (attachment: CardAttachment) => {
          editorRef.current?.insertAttachment(attachment);
        },
        enterEdit: () => {
          if (!canEdit) return;
          if (editing) return;
          editContentRef.current = card.rawContent || '';
          setEditing(true);
        },
      }),
      [canEdit, editing, card.rawContent],
    );

    const handleEditButtonClick = (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!canEdit) return;
      editContentRef.current = card.rawContent || '';
      setEditing(true);
    };

    const handleSave = async () => {
      if (!onContentSave) return;
      try {
        await onContentSave(editContentRef.current);
        setEditing(false);
        setPreviewing(false);
        setPreviewHtml(null);
        dispatch(isEdited(false));
      } catch (error) {
        dispatch(
          addNotification({
            message: error instanceof Error ? error.message : '',
            type: 'error',
          }),
        );
      }
    };

    const handleCancel = () => {
      editContentRef.current = card.rawContent || '';
      setEditing(false);
      setPreviewing(false);
      setPreviewHtml(null);
      dispatch(isEdited(false));
    };

    const handleTogglePreview = async () => {
      if (previewing) {
        setPreviewing(false);
        setPreviewHtml(null);
        return;
      }
      setPreviewing(true);
      setPreviewHtml(null);
      try {
        const parsed = await parseContent(card.key, editContentRef.current);
        setPreviewHtml({
          html: await adocToHtml(parsed.adocContent, card.key),
          parts: parsed.parts,
        });
      } catch {
        setPreviewing(false);
        dispatch(addNotification({ message: t('error'), type: 'error' }));
      }
    };

    // scroll to last title on first render and when tab is changed
    useEffect(() => {
      if (lastTitle && contentRef && cardKey === card?.key) {
        const header = document.getElementById(lastTitle);
        if (header) {
          header.scrollIntoView();
        }
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [contentRef]);

    const setRef = useCallback((node: HTMLDivElement | null) => {
      setContentRef(node);
    }, []);

    const renderHtml = (html: string, parts: RenderedParts) =>
      renderCardHtml(html, {
        parts,
        macroKey: card.key,
        preview,
        downloadName: card.title,
      });

    const renderedBody = renderHtml(htmlContent, card.parts);
    const isEmpty = !htmlContent.trim();

    return (
      <>
        {editing ? (
          <Box
            border="1px solid"
            borderColor="primary.outlinedBorder"
            borderRadius="sm"
            padding={{ xs: 1, sm: 1.5 }}
            sx={{
              '& .cm-gutters': {
                bgcolor: 'background.level1',
              },
            }}
          >
            <Stack spacing={1}>
              <Box
                sx={{
                  display: 'grid',
                  columnGap: 1,
                  rowGap: 1,
                  alignItems: 'center',
                  gridTemplateColumns: 'auto 1fr auto',
                  gridTemplateAreas: {
                    xs: '"preview . actions" "toolbar toolbar toolbar"',
                    xl: '"preview toolbar actions"',
                  },
                  position: 'sticky',
                  top: 0,
                  zIndex: 2,
                  bgcolor: 'background.surface',
                }}
              >
                <Box sx={{ gridArea: 'preview' }}>
                  <Tooltip title={previewing ? t('edit') : t('preview')}>
                    <IconButton
                      data-cy="contentPreviewButton"
                      size="sm"
                      variant={previewing ? 'solid' : 'soft'}
                      color="primary"
                      onClick={handleTogglePreview}
                    >
                      <VisibilityIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </Box>
                <Box sx={{ gridArea: 'toolbar', minWidth: 0 }}>
                  <AsciiDocToolbar view={cmView} cardKey={card.key} />
                </Box>
                <Stack
                  direction="row"
                  spacing={0.5}
                  sx={{ gridArea: 'actions', justifySelf: 'end' }}
                >
                  <Button
                    size="sm"
                    variant="plain"
                    color="neutral"
                    data-cy="contentCancelButton"
                    onClick={handleCancel}
                  >
                    {t('cancel')}
                  </Button>
                  <Button
                    size="sm"
                    variant="soft"
                    color="primary"
                    data-cy="contentSaveButton"
                    startDecorator={<EditIcon />}
                    onClick={handleSave}
                  >
                    {t('save')}
                  </Button>
                </Stack>
              </Box>
              {previewing ? (
                <Box overflow="auto" padding={1}>
                  {previewHtml === null ? (
                    <Stack alignItems="center" padding={4}>
                      <CircularProgress size="sm" />
                    </Stack>
                  ) : (
                    <div className="doc">
                      {renderHtml(previewHtml.html, previewHtml.parts)}
                    </div>
                  )}
                </Box>
              ) : (
                // Cmd/Ctrl+S (and Cmd/Ctrl+Enter) saves; Escape cancels.
                <AsciiDocEditor
                  ref={editorRef}
                  value={editContentRef.current}
                  cardKey={card.key}
                  attachments={card.attachments}
                  onSave={handleSave}
                  onCancel={handleCancel}
                  onViewChange={setCmView}
                  onChange={(value: string) => {
                    if (!isEditedValue) {
                      dispatch(isEdited(true));
                    }
                    editContentRef.current = value;
                  }}
                />
              )}
            </Stack>
          </Box>
        ) : (
          <Box
            border="1px solid"
            borderColor="neutral.outlinedBorder"
            borderRadius="sm"
            padding={{ xs: 1, sm: 1.5 }}
            position="relative"
            minHeight={56}
          >
            {canEdit && (
              <Box
                sx={{
                  position: 'sticky',
                  top: 8,
                  height: 0,
                  zIndex: 20,
                }}
              >
                <IconButton
                  className="edit-icon-button"
                  data-cy="editBodyButton"
                  aria-label={t('editContent')}
                  size="sm"
                  variant="soft"
                  color="primary"
                  onClick={handleEditButtonClick}
                  sx={{
                    position: 'absolute',
                    top: 0,
                    right: 0,
                    opacity: 1,
                  }}
                >
                  <EditIcon fontSize="small" />
                </IconButton>
              </Box>
            )}
            {isEmpty ? (
              <Typography level="body-sm" sx={{ color: 'text.tertiary' }}>
                {t('emptyCardBody')}
              </Typography>
            ) : (
              <div
                className={canEdit ? 'doc doc--editable' : 'doc'}
                ref={setRef}
              >
                {renderedBody}
              </div>
            )}
          </Box>
        )}
      </>
    );
  },
);
