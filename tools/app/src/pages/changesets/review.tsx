// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Box, CircularProgress, Typography } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import type { CardChange, ChangeList } from '@cyberismo/model';
import TwoColumnLayout from '@/components/TwoColumnLayout';
import {
  ChangeList as ChangeListPanel,
  type ChangeListHandle,
  type ChangeListQuery,
} from '@/components/changeset/ChangeList';
import {
  CardChangeDetail,
  ConfigurationChangeDetail,
} from '@/components/changeset/ChangeDetail';
import { ReviewHeader } from '@/components/changeset/ReviewHeader';
import { RevertCardModal } from '@/components/changeset/RevertCardModal';
import {
  markCardReviewed,
  useCardDiff,
  useChangeList,
  useChangeSet,
} from '@/lib/api/changesets';
import { useTree } from '@/lib/api/tree';
import { useFieldTypes } from '@/lib/api/fieldTypes';
import { useUser } from '@/lib/api/user';
import { UserRole, useHasMinRole } from '@/lib/auth';
import { useDocumentTitle } from '@/lib/hooks';
import { useAppDispatch } from '@/lib/hooks/redux';
import { useScope } from '@/lib/hooks/changeset';
import { addNotification } from '@/lib/slices/notifications';
import { ApiCallError, revalidateChangeSetSummary } from '@/lib/swr';
import { findCard, findParentCard } from '@/lib/utils';
import {
  authorsOf,
  byAuthor,
  inFilter,
  matchesSearch,
  nextToReview,
  reviewItemId,
  reviewSections,
  shortFieldName,
  type ReviewItem,
} from '@/lib/changeReview';

// The fields that every card has, by their translation key.
const CARD_FIELDS: Record<string, string> = {
  title: 'changeset.reviewPage.field.title',
  cardType: 'changeset.reviewPage.field.cardType',
  workflowState: 'changeset.reviewPage.field.workflowState',
  labels: 'changeset.reviewPage.field.labels',
  templateCardKey: 'changeset.reviewPage.field.templateCardKey',
  lastTransitioned: 'changeset.reviewPage.field.lastTransitioned',
  createdAt: 'changeset.reviewPage.field.createdAt',
  externalLinks: 'changeset.reviewPage.field.externalLinks',
};

// Keys that a text field takes for itself, not the page.
const isTyping = (target: EventTarget) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/** The row that the page opens with: the first card, or the first row. */
function firstItem(sections: ReturnType<typeof reviewSections>) {
  return sections.cards[0] ?? sections.configuration[0];
}

/**
 * The review page of a changeset: what it changes, configuration first,
 * in the sidebar, and the selected change in the main column, with its
 * review mark and a way to undo it.
 */
export default function ReviewPage() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const { projectPrefix, changeSetId, basePath } = useScope();
  const [params, setParams] = useSearchParams();
  const { data: changeSet } = useChangeSet(changeSetId);
  const { data: changes, loadError } = useChangeList(changeSetId);
  const { tree } = useTree();
  const { fieldTypes } = useFieldTypes();
  const { user } = useUser();
  const canEdit = useHasMinRole(UserRole.Editor);
  const [query, setQuery] = useState<ChangeListQuery>({
    search: '',
    filter: 'all',
    author: null,
  });
  const [marking, setMarking] = useState(false);
  const [undoOpen, setUndoOpen] = useState(false);
  const listRef = useRef<ChangeListHandle>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useDocumentTitle(
    changeSet
      ? t('changeset.reviewPage.pageTitle', { title: changeSet.title })
      : t('changeset.reviewPage.changes'),
  );

  const sections = useMemo(
    () =>
      changes ? reviewSections(changes) : { configuration: [], cards: [] },
    [changes],
  );
  const settingsTitle = t('changeset.reviewPage.settings');
  const shows = (item: ReviewItem) =>
    inFilter(item, query.filter) &&
    byAuthor(item, query.author) &&
    matchesSearch(item, query.search, settingsTitle);
  const configuration = sections.configuration.filter(shows);
  const cards = sections.cards.filter(shows);
  const visible = [...configuration, ...cards];
  const all = [...sections.configuration, ...sections.cards];
  const authors = useMemo(() => (changes ? authorsOf(changes) : []), [changes]);

  const asked = params.get('change');
  const selected = all.find((item) => item.id === asked) ?? firstItem(sections);
  const selectedCard = selected?.type === 'card' ? selected.change : undefined;
  const diff = useCardDiff(changeSetId, selectedCard?.key);

  const select = (id: string) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set('change', id);
        return next;
      },
      { replace: true },
    );

  const titleOf = (key: string) =>
    changes?.cards.find((card) => card.key === key)?.title ||
    (tree ? findCard(tree, key)?.title : undefined) ||
    key;

  const fieldLabel = (name: string) =>
    CARD_FIELDS[name]
      ? t(CARD_FIELDS[name])
      : (fieldTypes?.find((type) => type.name === name)?.displayName ??
        shortFieldName(name));

  const describe = (item: ReviewItem): string => {
    if (item.type === 'settings')
      return t('changeset.reviewPage.kind.modified');
    if (item.type === 'resource') {
      const file = item.change.path.split('/').pop() ?? item.change.path;
      return `${t(`changeset.reviewPage.resourceStatus.${item.change.status}`)} · ${file}`;
    }
    return describeCard(item.change, changes);
  };

  function describeCard(change: CardChange, list?: ChangeList): string {
    const kind = t(`changeset.reviewPage.kind.${change.kind}`);
    const under = (parent: string | undefined) =>
      parent === undefined
        ? undefined
        : parent === 'root'
          ? t('changeset.reviewPage.atTopLevel')
          : t('changeset.reviewPage.under', {
              title: list?.cards.find((card) => card.key === parent)
                ? titleOf(parent)
                : tree && findCard(tree, parent)
                  ? titleOf(parent)
                  : parent,
            });
    let detail: string | undefined;
    if (change.kind === 'created') {
      const parent = tree ? findParentCard(tree, change.key) : null;
      detail = parent ? under(parent.key) : undefined;
    } else if (change.kind === 'moved') {
      detail = under(change.parent?.after);
    } else if (change.kind === 'modified') {
      const parts = [
        ...(change.contentChanged
          ? [t('changeset.reviewPage.part.content')]
          : []),
        ...change.fields.map((field) =>
          fieldLabel(field.name).toLocaleLowerCase(),
        ),
        ...(change.links.added.length + change.links.removed.length > 0
          ? [t('changeset.reviewPage.part.links')]
          : []),
        ...(change.attachments.added.length +
          change.attachments.removed.length +
          change.attachments.changed.length >
        0
          ? [t('changeset.reviewPage.part.attachments')]
          : []),
        ...(change.reordered ? [t('changeset.reviewPage.part.order')] : []),
      ];
      detail = parts.join(', ') || undefined;
    }
    return detail ? `${kind} · ${detail}` : kind;
  }

  const readOnly = !!changeSet?.updating;
  const unrecorded = changes?.unrecordedEdits ?? changeSet?.unrecordedEdits;
  const blockedByUnrecorded =
    !!unrecorded && (unrecorded.dirty || unrecorded.commits.length > 0);

  const toggleReviewed = async (item: ReviewItem) => {
    if (item.type !== 'card' || !changeSetId || !projectPrefix) return;
    if (!canEdit || readOnly || marking) return;
    // The mark is set on the change as the user saw it in the detail.
    const shown =
      diff.data?.change.key === item.change.key ? diff.data.change : undefined;
    const change = shown ?? item.change;
    setMarking(true);
    try {
      await markCardReviewed(
        changeSetId,
        change.key,
        change.review === 'reviewed'
          ? { reviewed: false }
          : { reviewed: true, fingerprint: change.fingerprint },
      );
    } catch (error) {
      if (
        error instanceof ApiCallError &&
        error.response.status === 409 &&
        error.code === 'conflict'
      ) {
        // The card changed after it was shown: show it as it is now.
        void revalidateChangeSetSummary(projectPrefix, changeSetId);
        dispatch(
          addNotification({
            message: t('changeset.reviewPage.markStale'),
            type: 'warning',
          }),
        );
      } else {
        dispatch(
          addNotification({
            message: t('changeset.reviewPage.markFailed', {
              error: error instanceof Error ? error.message : String(error),
            }),
            type: 'error',
          }),
        );
      }
    } finally {
      setMarking(false);
    }
  };

  const next = () => nextToReview(visible, selected?.id);

  // Escape goes back to the list from anywhere in the detail but a text
  // field. A dialog of the page is not in the detail, though its keys pass
  // through it, and Escape closes the dialog.
  const onDetailKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || isTyping(event.target)) return;
    if (!event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    listRef.current?.focusSelected();
  };

  if (!changeSetId || !changeSet) return null;

  const detail = () => {
    if (!selected) return null;
    if (selected.type === 'card') {
      return (
        <CardChangeDetail
          key={selected.id}
          headingRef={headingRef}
          changeSetId={changeSetId}
          change={selected.change}
          diff={
            diff.data?.change.key === selected.change.key
              ? diff.data
              : undefined
          }
          loadError={diff.loadError}
          canEdit={canEdit}
          readOnly={readOnly}
          undoBlocked={blockedByUnrecorded}
          marking={marking}
          userId={user?.id}
          basePath={basePath}
          fieldLabel={fieldLabel}
          titleOf={titleOf}
          onToggleReviewed={() => void toggleReviewed(selected)}
          onUndo={() => setUndoOpen(true)}
        />
      );
    }
    if (selected.type === 'settings') {
      return (
        <ConfigurationChangeDetail
          key={selected.id}
          headingRef={headingRef}
          title={settingsTitle}
          status={t('changeset.reviewPage.kind.modified')}
          openTo={`${basePath}/configuration/general`}
        />
      );
    }
    const { change } = selected;
    const name = change.name;
    return (
      <ConfigurationChangeDetail
        key={selected.id}
        headingRef={headingRef}
        title={name ?? change.path}
        status={t(`changeset.reviewPage.resourceStatus.${change.status}`)}
        path={change.path}
        previousPath={change.previousPath}
        openTo={
          name && change.status !== 'D'
            ? `${basePath}/configuration/${name}`
            : undefined
        }
      />
    );
  };

  return (
    <TwoColumnLayout
      leftPanelDefaultSize="288px"
      leftPanelMinSize="240px"
      leftPanelMaxSize="40%"
      leftPanel={
        changes ? (
          <ChangeListPanel
            ref={listRef}
            counts={changes.counts}
            configuration={configuration}
            cards={cards}
            total={all.length}
            authors={authors}
            query={query}
            onQueryChange={setQuery}
            selectedId={selected?.id}
            onSelect={select}
            onOpen={() => headingRef.current?.focus()}
            onToggleReviewed={(item) => void toggleReviewed(item)}
            nextToReview={next}
            describe={describe}
            backTo={`${basePath}/cards`}
            settingsTitle={settingsTitle}
          />
        ) : (
          <Box bgcolor="background.surface" height="100%" />
        )
      }
      rightPanel={
        <Box
          onKeyDown={onDetailKeyDown}
          data-cy="reviewDetail"
          sx={{ height: '100%', overflowY: 'auto', px: 3 }}
        >
          <ReviewHeader
            changeSet={changeSet}
            changes={changes}
            canEdit={canEdit}
            titleOf={titleOf}
            onShowCard={(key) => select(reviewItemId.card(key))}
          />
          {!changes ? (
            loadError ? (
              <Typography level="body-md" color="danger" sx={{ pt: 2 }}>
                {t('changeset.reviewPage.loadFailed', {
                  error:
                    loadError instanceof Error
                      ? loadError.message
                      : String(loadError),
                })}
              </Typography>
            ) : (
              <Box sx={{ pt: 2 }}>
                <CircularProgress size="sm" />
              </Box>
            )
          ) : (
            detail()
          )}
          {selectedCard && (
            <RevertCardModal
              open={undoOpen}
              onClose={() => setUndoOpen(false)}
              changeSetId={changeSetId}
              cardKey={selectedCard.key}
              title={selectedCard.title || selectedCard.key}
              titleOf={titleOf}
            />
          )}
        </Box>
      }
    />
  );
}
