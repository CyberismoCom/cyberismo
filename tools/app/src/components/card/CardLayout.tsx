// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  forwardRef,
  useImperativeHandle,
  useState,
  useRef,
  type ReactNode,
} from 'react';
import type { ExpandedLinkType, MetadataValue } from '@/lib/definitions';

import { Box, Stack, Typography } from '@mui/joy';
import { useTheme } from '@mui/material/styles';
import { useMediaQuery } from '@mui/material';
import Toc from '@mui/icons-material/Toc';
import { useTranslation } from 'react-i18next';
import MetadataView from '@/components/card/metadata-section/MetadataSection';
import { CountBadge, LeadingSlot } from '@/components/CountBadge';

import { useAdocHtml, useAppDispatch, useAppSelector } from '@/lib/hooks';
import { viewChanged } from '@/lib/slices/pageState';

import type { QueryResult, CalculationLink } from '@cyberismo/model';
import type { CardView, Connector } from '@/lib/api/types';
import LinkedCardsSection, {
  type LinkFormState,
  type LinkFormSubmitData,
} from '@/components/card/linked-cards-section/LinkedCardsSection';
import { CardNotifications } from './CardNotifications';
import { CardPolicyChecks } from './CardPolicyChecks';
import { TableOfContents } from './TableOfContents';
import { CardBody, type CardBodyHandle } from './CardBody';
import { CardTitle } from './CardTitle';
import { AttachmentPanel } from './AttachmentPanel';
import { useAddAttachmentDialog } from './useAddAttachmentDialog';
import {
  contentChange,
  currentSx,
  fieldChange,
  type TrackedCard,
} from '@/components/changeset/tracked/trackedCard';
import { Del } from '@/components/changeset/tracked/Tracked';
import { CardChangesNav } from '@/components/changeset/tracked/CardChangesNav';
import { TrackedAttachments } from '@/components/changeset/tracked/TrackedAttachments';
import {
  TrackedContent,
  type ContentView,
} from '@/components/changeset/tracked/TrackedContent';
import { SidebarPanelAccordion } from './SidebarPanelAccordion';

type CardLayoutProps = {
  cards: QueryResult<'tree'>[];
  card: CardView;
  linkTypes: ExpandedLinkType[];
  connectors?: Connector[];
  onMetadataUpdate?: (update: {
    metadata: Record<string, MetadataValue>;
  }) => Promise<void>;
  onContentSave?: (content: string) => Promise<void>;
  onLinkFormSubmit?: (data: LinkFormSubmitData) => boolean | Promise<boolean>;
  onDeleteLink?: (data: CalculationLink) => void | Promise<void>;
  preview?: boolean;
  linkFormState: LinkFormState;
  onLinkFormChange?: (state: LinkFormState) => void;
  onEditingChange?: (editing: boolean) => void;
  /** Optional content rendered at the top of the content column (e.g. an Edit/Preview toggle). */
  header?: ReactNode;
  /** Optional alert about the card, rendered between its title and its metadata. */
  notice?: ReactNode;
  /** When true, the linked cards section is not rendered (e.g. for template cards, which have no links). */
  hideLinks?: boolean;
  /**
   * The changes of a changeset to the card, while they are highlighted: the
   * card marks them where they are, and its sidebar lists them.
   */
  tracked?: TrackedCard;
};

export type CardLayoutHandle = {
  enterBodyEdit: () => void;
};

export const CardLayout = forwardRef<CardLayoutHandle, CardLayoutProps>(
  function CardLayout(
    {
      card,
      cards,
      linkTypes,
      connectors,
      onMetadataUpdate,
      onContentSave,
      onLinkFormSubmit,
      preview,
      linkFormState,
      onLinkFormChange,
      onDeleteLink,
      onEditingChange,
      header,
      notice,
      hideLinks,
      tracked,
    },
    ref,
  ) {
    const [visibleHeaderIds, setVisibleHeaderIds] = useState<string[] | null>(
      null,
    );

    const [focusFieldKey, setFocusFieldKey] = useState<string | null>(null);

    const [editingBody, setEditingBody] = useState(false);
    const [tocExpanded, setTocExpanded] = useState(false);
    const [notificationsExpanded, setNotificationsExpanded] = useState(false);
    const bodyRef = useRef<CardBodyHandle>(null);

    // A changed card opens on its source with changes, and goes to it when
    // "Next change" stops at its content. A new or a deleted card is all
    // one change, which the rendered content shows.
    const content = contentChange(tracked);
    const defaultView: ContentView =
      tracked?.change.kind === 'modified' || tracked?.change.kind === 'moved'
        ? 'source'
        : 'rendered';
    const [contentView, setContentView] = useState(defaultView);
    const [viewOf, setViewOf] = useState({
      key: card.key,
      tracked: !!tracked,
      atContent: !!content?.current,
    });
    if (
      viewOf.key !== card.key ||
      viewOf.tracked !== !!tracked ||
      viewOf.atContent !== !!content?.current
    ) {
      setViewOf({
        key: card.key,
        tracked: !!tracked,
        atContent: !!content?.current,
      });
      if (viewOf.key !== card.key || viewOf.tracked !== !!tracked) {
        setContentView(defaultView);
      }
      if (content?.current) setContentView('source');
    }
    const titleChange = fieldChange(tracked, 'title');

    const { t } = useTranslation();
    const theme = useTheme();
    const isNarrow = useMediaQuery(theme.breakpoints.down('lg'), {
      noSsr: true,
    });

    useImperativeHandle(
      ref,
      () => ({
        enterBodyEdit: () => {
          bodyRef.current?.enterEdit();
        },
      }),
      [],
    );

    const dispatch = useAppDispatch();

    const lastTitle = useAppSelector((state) => state.page.title);
    const cardKey = useAppSelector((state) => state.page.cardKey);

    const htmlContent = useAdocHtml(card.adocContent || '', card.key);

    // On scroll, check which document headers are visible and update state accordingly
    const handleScroll = () => {
      const headers = document.querySelectorAll('.doc h1, .doc h2, .doc h3');
      const onScreenHeaderIds: string[] = [];
      headers.forEach((header) => {
        const rect = header.getBoundingClientRect();
        if (
          rect.top >= 0 &&
          rect.bottom <= window.innerHeight &&
          header.id &&
          header.id !== ''
        ) {
          onScreenHeaderIds.push(header.id);
        }
      });

      // If no headers are visible, we are in the middle of a long section and should not update anything
      if (onScreenHeaderIds.length > 0) {
        const firstVisibleHeaderId = onScreenHeaderIds[0];
        const lastVisibleHeaderId =
          onScreenHeaderIds[onScreenHeaderIds.length - 1];
        const lastHeaderVisible =
          lastVisibleHeaderId === headers[headers.length - 1].id;

        // Update table of contents highlight
        // When scrolling to end, highlight all headers on screen
        if (lastHeaderVisible) {
          setVisibleHeaderIds(onScreenHeaderIds);
        } else {
          setVisibleHeaderIds([firstVisibleHeaderId]);
        }

        if (lastTitle === firstVisibleHeaderId && cardKey === card.key) return;

        // Don't scroll upon edit if we are at top of document (first header visible)
        const shouldScroll = !onScreenHeaderIds.includes(headers[0].id);

        // Save current position for switching between edit/view modes
        dispatch(
          viewChanged({
            title: shouldScroll ? firstVisibleHeaderId : null,
            cardKey: card.key,
          }),
        );
      }
    };

    const hasHeaders = /<h[123]\b/i.test(htmlContent);
    const hasNotifications = card.notifications.length > 0;
    const hasPolicyChecks =
      card.policyChecks.successes.length > 0 ||
      card.policyChecks.failures.length > 0;
    const notificationsBadgeCount =
      card.notifications.length + card.policyChecks.failures.length;

    const addAttachment = useAddAttachmentDialog(card.key);
    const attachmentPanel = (variant: 'sidebar' | 'inline') => (
      <AttachmentPanel
        // Fresh expanded state per card and per view/edit mode.
        key={`${card.key}-${editingBody}`}
        variant={variant}
        cardKey={card.key}
        attachments={card.attachments ?? []}
        initialExpanded={editingBody && !isNarrow}
        onAdd={addAttachment.open}
        onInsert={
          editingBody
            ? (attachment) => bodyRef.current?.insertAttachment(attachment)
            : undefined
        }
      />
    );

    const viewSidebarContent = (
      <>
        {tracked && <CardChangesNav tracked={tracked} />}
        <Box sx={{ marginBottom: 1 }}>
          <TableOfContents
            htmlContent={htmlContent}
            visibleHeaderIds={visibleHeaderIds}
          />
        </Box>
        <CardNotifications notifications={card.notifications} />
        <CardPolicyChecks
          policyChecks={card.policyChecks}
          onGoToField={onMetadataUpdate ? setFocusFieldKey : undefined}
        />
        {attachmentPanel('sidebar')}
      </>
    );

    const cardBody = (
      <CardBody
        key={`body-${card.key}`}
        ref={bodyRef}
        card={card}
        htmlContent={htmlContent}
        preview={preview}
        onContentSave={onContentSave}
        onEditingChange={(editing) => {
          setEditingBody(editing);
          onEditingChange?.(editing);
        }}
      />
    );

    return (
      <Stack
        direction={{ xs: 'column', lg: 'row' }}
        height="100%"
        sx={{
          overflowY: { xs: 'auto', lg: 'hidden' },
          scrollbarWidth: 'thin',
        }}
        onScroll={handleScroll}
      >
        <Box
          width="100%"
          padding={{ xs: 2, sm: 3 }}
          flexGrow={1}
          onScroll={handleScroll}
          sx={{
            overflowY: { lg: 'auto' },
            scrollbarWidth: 'thin',
            paddingBottom: 0,
            // Safari stuff
            '&::after': {
              content: '""',
              display: 'block',
              height: (theme) => theme.spacing(3),
            },
          }}
        >
          <Stack spacing={2}>
            {header}
            <CardTitle
              key={`title-${card.key}`}
              title={card.title}
              preview={preview}
              disabled={card.deniedOperations.editField
                .map((f) => f.fieldName)
                .includes('title')}
              onSave={onMetadataUpdate}
            />
            {titleChange && (
              <Typography
                level="body-sm"
                textColor="text.tertiary"
                data-change-stop={titleChange.stop}
                sx={{ pl: 1.5, ...currentSx(titleChange.current) }}
              >
                {t('changeset.tracked.titleBefore')}{' '}
                <Del>{String(titleChange.before ?? '')}</Del>
              </Typography>
            )}
            {notice}
            <MetadataView
              initialExpanded={false}
              card={card}
              onUpdate={onMetadataUpdate}
              focusFieldKey={focusFieldKey}
              onFieldFocused={() => setFocusFieldKey(null)}
              tracked={tracked}
            />
            {!hideLinks && (
              <LinkedCardsSection
                card={card}
                cards={cards}
                linkTypes={linkTypes}
                connectors={connectors}
                preview={preview}
                linkFormState={linkFormState}
                onLinkFormChange={onLinkFormChange}
                onLinkFormSubmit={onLinkFormSubmit}
                onDeleteLink={onDeleteLink}
                tracked={tracked}
              />
            )}
            {tracked && (
              <TrackedAttachments
                tracked={tracked}
                attachments={(card.attachments ?? []).map((a) => a.fileName)}
              />
            )}
            {isNarrow && editingBody && attachmentPanel('inline')}
            {isNarrow &&
              !editingBody &&
              (hasNotifications || hasPolicyChecks) && (
                <SidebarPanelAccordion
                  expanded={notificationsExpanded}
                  onToggle={() =>
                    setNotificationsExpanded(!notificationsExpanded)
                  }
                  leading={<CountBadge count={notificationsBadgeCount} />}
                  title={t('notificationsAndChecks')}
                  dataCy="cardNotificationsPanel"
                >
                  <Stack spacing={2}>
                    <CardNotifications
                      notifications={card.notifications}
                      collapsible={false}
                    />
                    <CardPolicyChecks
                      policyChecks={card.policyChecks}
                      onGoToField={
                        onMetadataUpdate ? setFocusFieldKey : undefined
                      }
                      collapsible={false}
                    />
                  </Stack>
                </SidebarPanelAccordion>
              )}
            {isNarrow && !editingBody && hasHeaders && (
              <SidebarPanelAccordion
                expanded={tocExpanded}
                onToggle={() => setTocExpanded(!tocExpanded)}
                leading={
                  <LeadingSlot>
                    <Toc fontSize="small" />
                  </LeadingSlot>
                }
                title={t('tableOfContents')}
                dataCy="cardTocPanel"
              >
                <TableOfContents
                  htmlContent={htmlContent}
                  visibleHeaderIds={visibleHeaderIds}
                  inline
                />
              </SidebarPanelAccordion>
            )}
            {isNarrow && !editingBody && attachmentPanel('inline')}
            {tracked && (content || tracked.change.kind !== 'modified') ? (
              <TrackedContent
                tracked={tracked}
                view={contentView}
                onViewChange={setContentView}
              >
                {cardBody}
              </TrackedContent>
            ) : (
              cardBody
            )}
          </Stack>
        </Box>
        {!isNarrow && (
          <Stack
            sx={{
              overflowY: 'auto',
              scrollbarWidth: 'thin',
              width: 250,
              minWidth: 250,
              flexShrink: 0,
              my: 2,
              // Gutter between the main column's scrollbar and the sidebar.
              ml: 3,
              mr: 3,
            }}
            data-cy="cardSidebar"
          >
            {editingBody ? attachmentPanel('sidebar') : viewSidebarContent}
          </Stack>
        )}
        {addAttachment.dialog}
      </Stack>
    );
  },
);
