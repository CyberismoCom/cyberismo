// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Stack } from '@mui/joy';
import { useTheme } from '@mui/material/styles';
import { useMediaQuery } from '@mui/material';
import { useTranslation } from 'react-i18next';

import { useCardMutations, useResourceTree } from '@/lib/api';
import CardToolbar from '@/components/toolbar/CardToolbar';
import { AttachmentPanel } from '@/components/card/AttachmentPanel';
import { useAddAttachmentDialog } from '@/components/card/useAddAttachmentDialog';
import { CardLayout } from '@/components/card/CardLayout';
import type { AnyNode, CardView } from '@/lib/api/types';
import type { RenderedCardContent } from '@cyberismo/model';
import type { MetadataValue } from '@/lib/definitions';
import { findCardParentInResourceTree, metadataValuesEqual } from '@/lib/utils';
import { CardWriteActionContext, useCan } from '@/lib/auth';
import { useAppDispatch, useAppRouter } from '@/lib/hooks';
import { useSavedDraft, useSavedRecordDraft } from '@/lib/hooks/savedDraft';
import { addNotification } from '@/lib/slices/notifications';
import { isEdited } from '@/lib/slices/pageState';
import { parseContent } from '@/lib/api/actions/card';

import { TITLE_KEY, LABELS_KEY, buildDraft } from './draft';
import { TitleEditor } from './TitleEditor';
import { MetadataFields } from './MetadataFields';
import { ContentEditor, type ContentEditorHandle } from './ContentEditor';
import { PreviewToggle } from './PreviewToggle';

/**
 * Edit-first editor for a single template (configuration) card. A working draft
 * held here is the single source of truth for both editing and Preview, so
 * per-field Cancel and tab toggles never desync. Title, labels, each field and
 * the content save independently. Template cards have no links.
 *
 * A template's cards define every card created from it, so writing one
 * changes the configuration: the card's toolbar, menus and panels ask
 * `configuration.write`.
 */
export function TemplateCardEditor(props: { node: AnyNode; card: CardView }) {
  return (
    <CardWriteActionContext.Provider value="configuration.write">
      <TemplateCardEditorBody {...props} />
    </CardWriteActionContext.Provider>
  );
}

function TemplateCardEditorBody({
  node,
  card,
}: {
  node: AnyNode;
  card: CardView;
}) {
  const { updateContent, updateField } = useCardMutations(node.id);
  const { resourceTree } = useResourceTree();
  const router = useAppRouter();
  const dispatch = useAppDispatch();
  const { t } = useTranslation();
  const theme = useTheme();
  const isNarrow = useMediaQuery(theme.breakpoints.down('lg'), {
    noSsr: true,
  });

  const canConfigure = useCan('configuration.write');
  const editable = !node?.readOnly && canConfigure;
  const [isPreview, setIsPreview] = useState(false);
  const addAttachment = useAddAttachmentDialog(card.key);

  const savedDraft = useMemo(() => buildDraft(card), [card]);
  const savedContent = card.rawContent ?? '';

  // Both follow a save made elsewhere (another tab, another user, the CLI): the
  // refetched card is the new saved state, so untouched parts of the draft
  // adopt it instead of showing stale values the navigation guard would then
  // offer to "save" back over it.
  const [draft, setDraft] = useSavedRecordDraft(
    savedDraft,
    metadataValuesEqual,
  );
  const [content, setContent] = useSavedDraft(savedContent);
  const [previewAdoc, setPreviewAdoc] = useState<RenderedCardContent | null>(
    null,
  );
  const [previewError, setPreviewError] = useState<string | null>(null);
  const contentRef = useRef<ContentEditorHandle>(null);
  const titleDenied = (card.deniedOperations.editField ?? [])
    .map((f) => f.fieldName)
    .includes('title');

  const titleDirty = !metadataValuesEqual(
    draft[TITLE_KEY],
    savedDraft[TITLE_KEY],
  );
  const contentDirty = content !== savedContent;
  const anyDirty =
    contentDirty ||
    Object.keys(savedDraft).some(
      (k) => !metadataValuesEqual(draft[k], savedDraft[k]),
    );

  // Surface unsaved state for the navigation guard.
  useEffect(() => {
    dispatch(isEdited(anyDirty));
    return () => {
      dispatch(isEdited(false));
    };
  }, [anyDirty, dispatch]);

  // Parse the (unsaved) content for the Preview tab.
  useEffect(() => {
    if (!isPreview) return;
    let mounted = true;
    parseContent(node.id, content).then(
      (parsed) => {
        if (mounted) setPreviewAdoc(parsed);
      },
      (error: unknown) => {
        if (mounted)
          setPreviewError(error instanceof Error ? error.message : '');
      },
    );
    return () => {
      mounted = false;
    };
  }, [isPreview, content, node.id]);

  const setField = (key: string, value: MetadataValue) =>
    setDraft((d) => ({ ...d, [key]: value }));

  const notifyError = (error: unknown) =>
    dispatch(
      addNotification({
        message: error instanceof Error ? error.message : '',
        type: 'error',
      }),
    );

  const saveMetadata = async (metadataKey: string, value: MetadataValue) => {
    try {
      await updateField(metadataKey, value);
    } catch (error) {
      notifyError(error);
    }
  };

  const saveContent = async () => {
    try {
      await updateContent(content);
      dispatch(
        addNotification({ message: t('saveCard.success'), type: 'success' }),
      );
    } catch (error) {
      notifyError(error);
    }
  };

  const previewCard = useMemo<CardView>(
    () => ({
      ...card,
      title: (draft[TITLE_KEY] as string) ?? card.title,
      labels: (draft[LABELS_KEY] as string[]) ?? card.labels,
      rawContent: content,
      adocContent: previewAdoc?.adocContent ?? '',
      parts: previewAdoc?.parts ?? {},
      fields: (card.fields ?? []).map((f) => ({
        ...f,
        value: draft[f.key] as typeof f.value,
      })),
    }),
    [card, draft, content, previewAdoc],
  );

  const parent = resourceTree
    ? findCardParentInResourceTree(resourceTree, node.id)
    : null;

  // Each Preview parses afresh, so it never shows an earlier draft's render.
  const togglePreview = () => {
    setPreviewAdoc(null);
    setPreviewError(null);
    setIsPreview((p) => !p);
  };
  const previewToggle = (
    <PreviewToggle isPreview={isPreview} onToggle={togglePreview} />
  );

  return (
    <Stack height="100%">
      <CardToolbar
        cardKey={node.id}
        linkButtonDisabled={true}
        afterDelete={() =>
          router.push(
            parent ? `/configuration/${parent.name}` : '/configuration',
          )
        }
        presenceMode={editable && !isPreview ? 'editing' : 'viewing'}
      />
      <Box flexGrow={1} minHeight={0} display="flex" flexDirection="column">
        {isPreview && previewAdoc === null ? (
          <Stack spacing={2} padding={{ xs: 2, sm: 3 }}>
            {previewToggle}
            {previewError !== null ? (
              <Alert color="danger" variant="soft">
                {previewError}
              </Alert>
            ) : (
              <div>{t('loading')}</div>
            )}
          </Stack>
        ) : isPreview ? (
          <CardLayout
            card={previewCard}
            preview
            hideLinks
            header={previewToggle}
            cards={[]}
            linkTypes={[]}
            linkFormState="hidden"
          />
        ) : (
          <Stack
            direction={{ xs: 'column', lg: 'row' }}
            flexGrow={1}
            minHeight={0}
            sx={{
              overflowY: { xs: 'auto', lg: 'hidden' },
              scrollbarWidth: 'thin',
            }}
          >
            <Box
              width="100%"
              flexGrow={1}
              padding={{ xs: 2, sm: 3 }}
              sx={{ overflowY: { lg: 'auto' }, scrollbarWidth: 'thin' }}
            >
              <Stack spacing={2}>
                {previewToggle}
                <TitleEditor
                  value={(draft[TITLE_KEY] as string) ?? ''}
                  dirty={titleDirty}
                  editable={editable && !titleDenied}
                  onChange={(v) => setField(TITLE_KEY, v)}
                  onSave={() => saveMetadata('title', draft[TITLE_KEY])}
                  onCancel={() => setField(TITLE_KEY, savedDraft[TITLE_KEY])}
                />
                <MetadataFields
                  card={card}
                  draft={draft}
                  editable={editable}
                  onChange={setField}
                  onSave={saveMetadata}
                  onCancel={(key, savedValue) => setField(key, savedValue)}
                />
                {isNarrow && editable && (
                  <AttachmentPanel
                    variant="inline"
                    cardKey={card.key}
                    attachments={card.attachments ?? []}
                    onAdd={addAttachment.open}
                    onInsert={(attachment) =>
                      contentRef.current?.insertAttachment(attachment)
                    }
                  />
                )}
                <ContentEditor
                  ref={contentRef}
                  value={content}
                  editable={editable}
                  dirty={contentDirty}
                  cardKey={card.key}
                  attachments={card.attachments ?? []}
                  onChange={setContent}
                  onSave={saveContent}
                  onCancel={() => setContent(savedContent)}
                />
              </Stack>
            </Box>
            {!isNarrow && editable && (
              <Stack
                data-cy="cardSidebar"
                sx={{
                  width: 250,
                  minWidth: 250,
                  flexShrink: 0,
                  my: 2,
                  mr: 3,
                  overflowY: 'auto',
                  scrollbarWidth: 'thin',
                }}
              >
                <AttachmentPanel
                  variant="sidebar"
                  cardKey={card.key}
                  attachments={card.attachments ?? []}
                  initialExpanded
                  onAdd={addAttachment.open}
                  onInsert={(attachment) =>
                    contentRef.current?.insertAttachment(attachment)
                  }
                />
              </Stack>
            )}
          </Stack>
        )}
      </Box>
      {editable && addAttachment.dialog}
    </Stack>
  );
}
