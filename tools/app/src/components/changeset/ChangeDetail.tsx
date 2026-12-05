// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactNode, Ref } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Link as JoyLink,
  Sheet,
  Stack,
  Typography,
} from '@mui/joy';
import AltRouteIcon from '@mui/icons-material/AltRoute';
import CheckIcon from '@mui/icons-material/Check';
import HistoryIcon from '@mui/icons-material/History';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import UndoIcon from '@mui/icons-material/Undo';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type {
  CardChange,
  CardDiff,
  CardHistoryEntry,
  LinkRef,
} from '@cyberismo/model';
import { changeSetApiPaths } from '@/lib/swr';
import {
  formatDay,
  formatTime,
  lineCounts,
  noticeText,
} from '@/lib/changeReview';
import { useActorName } from '@/lib/hooks/changeset';
import { ChangeHistory } from './ChangeHistory';
import { ContentDiff } from './ContentDiff';
import { DIFF_COLOURS } from './diffColours';
import { FieldDiffTable, type FieldDiffRow } from './FieldDiffTable';

// Attachments that the browser shows as images.
const IMAGE = /\.(png|jpe?g|gif|svg|webp|bmp|avif)$/i;

/** A section of the detail: a bordered box with a title and a note. */
function Section({
  title,
  note,
  children,
  cy,
}: {
  title?: string;
  note?: string;
  children: ReactNode;
  cy?: string;
}) {
  return (
    <Sheet
      variant="outlined"
      component="section"
      data-cy={cy}
      sx={{ borderRadius: 'sm', bgcolor: 'background.body', p: 1.5 }}
    >
      {title && (
        <Stack direction="row" alignItems="baseline" gap={1} sx={{ mb: 1 }}>
          <Typography level="title-md" component="h3">
            {title}
          </Typography>
          {note && (
            <Typography level="body-xs" textColor="text.tertiary">
              {note}
            </Typography>
          )}
        </Stack>
      )}
      {children}
    </Sheet>
  );
}

/** A line of a list of additions and removals, with its sign in a column. */
function DiffItem({
  kind,
  children,
}: {
  kind: 'added' | 'removed' | 'same';
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const colours = DIFF_COLOURS[kind];
  return (
    <Stack
      direction="row"
      alignItems="flex-start"
      gap={0.5}
      sx={{ bgcolor: colours.bg, px: 1, py: 0.5, borderRadius: 'sm' }}
    >
      <Box
        component="span"
        aria-label={t(
          `changeset.reviewPage.detail.${kind === 'same' ? 'changed' : kind}`,
        )}
        sx={{ width: 16, flex: 'none', color: colours.sign, fontWeight: 'lg' }}
      >
        {kind === 'added' ? '+' : kind === 'removed' ? '−' : '~'}
      </Box>
      <Box sx={{ flex: 1, minWidth: 0 }}>{children}</Box>
    </Stack>
  );
}

/** The last review mark that lapsed, and the change that made it lapse. */
function lastLapse(history: CardHistoryEntry[]) {
  const lapses = history.filter(
    (entry): entry is Extract<CardHistoryEntry, { kind: 'review-lapsed' }> =>
      entry.kind === 'review-lapsed',
  );
  const lapse = lapses[lapses.length - 1];
  if (!lapse) return undefined;
  const op = history.find(
    (entry): entry is Extract<CardHistoryEntry, { kind: 'op' }> =>
      entry.kind === 'op' && entry.op.op === lapse.op,
  )?.op;
  return { lapse, op };
}

/**
 * What the changeset does to one card: its heading and actions, the
 * notices about it, its fields, its content line by line, its links and
 * attachments, and its history.
 */
export function CardChangeDetail({
  headingRef,
  changeSetId,
  change,
  diff,
  loadError,
  canEdit,
  readOnly,
  undoBlocked,
  marking,
  userId,
  basePath,
  fieldLabel,
  titleOf,
  onToggleReviewed,
  onUndo,
}: {
  headingRef: Ref<HTMLHeadingElement>;
  changeSetId: string;
  /** The card's change as the list has it. */
  change: CardChange;
  diff: CardDiff | undefined;
  loadError: unknown;
  canEdit: boolean;
  /** Writes wait, such as while an update runs. */
  readOnly: boolean;
  /** Undo waits for changes not made through Cyberismo to be dropped. */
  undoBlocked: boolean;
  /** A review mark is being set or taken away. */
  marking: boolean;
  userId?: string;
  basePath: string;
  fieldLabel: (name: string) => string;
  titleOf: (key: string) => string;
  onToggleReviewed: () => void;
  onUndo: () => void;
}) {
  const { t, i18n } = useTranslation();
  const actorName = useActorName();
  // What is shown is the change that the backend sent with the diff, so
  // that a mark is set on what the user saw.
  const shown = diff?.change ?? change;
  const reviewed = shown.review === 'reviewed';
  const at = (iso: string) => ({
    date: formatDay(iso, i18n.language),
    time: formatTime(iso, i18n.language),
  });

  const lapse =
    shown.review === 'changed-after-review' && diff
      ? lastLapse(diff.history)
      : undefined;
  const ops = diff
    ? diff.history.flatMap((entry) => (entry.kind === 'op' ? [entry.op] : []))
    : shown.ops;

  const placeName = (place: string) =>
    place === 'root' ? t('changeset.reviewPage.atTopLevel') : titleOf(place);

  const fieldRows: FieldDiffRow[] = [
    ...(shown.parent
      ? [
          {
            name: '\u0000parent',
            label: t('changeset.reviewPage.detail.parent'),
            before: placeName(shown.parent.before),
            after: placeName(shown.parent.after),
          },
        ]
      : []),
    ...shown.fields.map((field) => ({
      ...field,
      label: fieldLabel(field.name),
    })),
  ];

  const lines = diff ? lineCounts(diff.content) : undefined;
  const links = shown.links;
  const attachments = diff?.attachments ?? [];
  const noLinks =
    links.added.length + links.removed.length === 0 && attachments.length === 0;
  const attachmentUrl = (oid: string) =>
    changeSetApiPaths().changeAttachment(changeSetId, shown.key, oid);
  const linkText = (link: LinkRef) =>
    t('changeset.reviewPage.detail.link', {
      linkType: link.linkType,
      card: titleOf(link.cardKey),
    }) + (link.linkDescription ? ` (${link.linkDescription})` : '');

  return (
    <Stack direction="row" gap={4} sx={{ pt: 2, pb: 3, minHeight: 0 }}>
      <Stack gap={2} sx={{ flex: 1, minWidth: 0 }}>
        <Stack direction="row" alignItems="flex-start" gap={1.5}>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography
              level="h4"
              component="h2"
              ref={headingRef}
              tabIndex={-1}
              data-cy="changeHeading"
              sx={{
                '&:focus-visible': {
                  outline: '2px solid',
                  outlineColor: 'focusVisible',
                  outlineOffset: '2px',
                  borderRadius: 'sm',
                },
              }}
            >
              {shown.title || shown.key}{' '}
              <Typography
                level="body-sm"
                fontFamily="code"
                fontWeight="sm"
                textColor="text.tertiary"
                letterSpacing={0}
              >
                {shown.key}
              </Typography>
            </Typography>
            <Typography level="body-sm" textColor="text.tertiary">
              {t(`changeset.reviewPage.kind.${shown.kind}`)}
              {shown.kind !== 'deleted' && !shown.template && (
                <>
                  {' · '}
                  <JoyLink
                    component={Link}
                    to={`${basePath}/cards/${shown.key}`}
                  >
                    {t('changeset.reviewPage.detail.openCard')}
                  </JoyLink>
                </>
              )}
            </Typography>
          </Box>
          {canEdit && (
            <Stack direction="row" gap={1}>
              <Button
                size="sm"
                variant={reviewed ? 'plain' : 'soft'}
                color={reviewed ? 'neutral' : 'primary'}
                startDecorator={reviewed ? undefined : <CheckIcon />}
                disabled={readOnly || marking || !diff}
                onClick={onToggleReviewed}
                data-cy="reviewMarkButton"
              >
                {reviewed
                  ? t('changeset.reviewPage.detail.removeMark')
                  : t('changeset.reviewPage.detail.markReviewed')}
              </Button>
              <Button
                size="sm"
                variant="plain"
                color="neutral"
                startDecorator={<UndoIcon />}
                disabled={readOnly || undoBlocked}
                onClick={onUndo}
                data-cy="undoChangesButton"
              >
                {t('changeset.reviewPage.detail.undo')}
              </Button>
            </Stack>
          )}
        </Stack>

        {shown.review === 'changed-after-review' && (
          <Alert
            role="status"
            variant="soft"
            color="warning"
            startDecorator={<HistoryIcon />}
            data-cy="changedAfterReview"
            sx={{ alignItems: 'flex-start', color: 'warning.plainColor' }}
          >
            <div>
              <b>{t('changeset.reviewPage.detail.changedAfterReview')}</b>{' '}
              {lapse?.lapse.cause === 'update'
                ? t(
                    'changeset.reviewPage.detail.lapsedByUpdate',
                    at(lapse.lapse.at),
                  )
                : lapse?.lapse.cause === 'revert'
                  ? t(
                      'changeset.reviewPage.detail.lapsedByRevert',
                      at(lapse.lapse.at),
                    )
                  : lapse?.op
                    ? t('changeset.reviewPage.detail.lapsedByChange', {
                        name: actorName(lapse.op.actor),
                        summary: lapse.op.summary,
                        ...at(lapse.op.at),
                      })
                    : t('changeset.reviewPage.detail.reviewAgain')}
            </div>
          </Alert>
        )}
        {shown.stateChangedInProject && (
          <Alert
            role="status"
            variant="soft"
            color="primary"
            startDecorator={<AltRouteIcon />}
            data-cy="stateChangedInProject"
            sx={{ alignItems: 'flex-start' }}
          >
            <div>
              <b>{t('changeset.reviewPage.detail.stateChanged')}</b>{' '}
              {t('changeset.reviewPage.detail.stateChangedBody')}
            </div>
          </Alert>
        )}
        {shown.notices.map((notice) => (
          <Alert
            key={`${notice.kind}-${notice.opId}`}
            role="status"
            variant="soft"
            color="neutral"
            startDecorator={<InfoOutlinedIcon />}
            sx={{ alignItems: 'flex-start' }}
          >
            {noticeText(
              t,
              notice,
              ops.find((op) => op.op === notice.opId),
              titleOf,
            )}
          </Alert>
        ))}

        {!diff ? (
          loadError ? (
            <Typography level="body-md" color="danger">
              {t('changeset.reviewPage.detail.loadFailed', {
                error:
                  loadError instanceof Error
                    ? loadError.message
                    : String(loadError),
              })}
            </Typography>
          ) : (
            <CircularProgress size="sm" />
          )
        ) : (
          <>
            {fieldRows.length > 0 && (
              <Section
                title={t('changeset.reviewPage.detail.fields')}
                note={t('changeset.reviewPage.detail.fieldsNote', {
                  count: fieldRows.length,
                })}
              >
                <FieldDiffTable rows={fieldRows} />
                {shown.reordered && (
                  <Typography
                    level="body-sm"
                    textColor="text.tertiary"
                    sx={{ mt: 1 }}
                  >
                    {t('changeset.reviewPage.detail.reordered')}
                  </Typography>
                )}
              </Section>
            )}
            {fieldRows.length === 0 && shown.reordered && (
              <Section>
                <Typography level="body-sm" textColor="text.tertiary">
                  {t('changeset.reviewPage.detail.reordered')}
                </Typography>
              </Section>
            )}
            {shown.contentChanged && lines && (
              <Section
                title={t('changeset.reviewPage.detail.content')}
                note={t('changeset.reviewPage.detail.lines', lines)}
                cy="contentDiff"
              >
                <ContentDiff lines={diff.content} />
              </Section>
            )}
            {noLinks ? (
              <Section>
                <Typography level="body-sm" textColor="text.tertiary">
                  {t('changeset.reviewPage.detail.noLinkChanges')}
                </Typography>
              </Section>
            ) : (
              <Section
                title={t('changeset.reviewPage.detail.linksAndAttachments')}
              >
                <Stack gap={0.5}>
                  {links.removed.map((link) => (
                    <DiffItem
                      key={`removed-${link.linkType}-${link.cardKey}-${link.linkDescription ?? ''}`}
                      kind="removed"
                    >
                      <Typography level="body-sm">{linkText(link)}</Typography>
                    </DiffItem>
                  ))}
                  {links.added.map((link) => (
                    <DiffItem
                      key={`added-${link.linkType}-${link.cardKey}-${link.linkDescription ?? ''}`}
                      kind="added"
                    >
                      <Typography level="body-sm">{linkText(link)}</Typography>
                    </DiffItem>
                  ))}
                  {attachments.map((attachment) => {
                    const kind =
                      attachment.before && attachment.after
                        ? 'same'
                        : attachment.after
                          ? 'added'
                          : 'removed';
                    const shownOid = attachment.after ?? attachment.before;
                    return (
                      <DiffItem key={attachment.name} kind={kind}>
                        <Stack gap={0.5} data-cy="attachmentChange">
                          <Typography level="body-sm">
                            {t(
                              `changeset.reviewPage.detail.attachment.${kind}`,
                              {
                                name: attachment.name,
                              },
                            )}
                          </Typography>
                          {shownOid && IMAGE.test(attachment.name) && (
                            <Box
                              component="img"
                              src={attachmentUrl(shownOid)}
                              alt={attachment.name}
                              sx={{
                                maxWidth: 240,
                                maxHeight: 120,
                                objectFit: 'contain',
                                alignSelf: 'flex-start',
                                borderRadius: 'sm',
                              }}
                            />
                          )}
                          <Stack direction="row" gap={1.5}>
                            {attachment.before && (
                              <JoyLink
                                level="body-xs"
                                href={attachmentUrl(attachment.before)}
                                target="_blank"
                                rel="noopener"
                              >
                                {t(
                                  'changeset.reviewPage.detail.attachmentBefore',
                                )}
                              </JoyLink>
                            )}
                            {attachment.after && (
                              <JoyLink
                                level="body-xs"
                                href={attachmentUrl(attachment.after)}
                                target="_blank"
                                rel="noopener"
                              >
                                {t(
                                  'changeset.reviewPage.detail.attachmentAfter',
                                )}
                              </JoyLink>
                            )}
                          </Stack>
                        </Stack>
                      </DiffItem>
                    );
                  })}
                </Stack>
              </Section>
            )}
          </>
        )}
      </Stack>
      {diff && (
        <Box sx={{ width: 300, flex: 'none', pt: 0.5 }}>
          <ChangeHistory
            history={diff.history}
            userId={userId}
            titleOf={titleOf}
          />
        </Box>
      )}
    </Stack>
  );
}

/**
 * What the changeset does to a file of a resource, or to the settings of
 * the project. The change list says which file and how; configuration
 * has no review mark.
 */
export function ConfigurationChangeDetail({
  headingRef,
  title,
  status,
  path,
  previousPath,
  openTo,
}: {
  headingRef: Ref<HTMLHeadingElement>;
  title: string;
  /** Created, modified, deleted or renamed, as words. */
  status: string;
  path?: string;
  previousPath?: string;
  /** Where the resource or the settings open, if they still exist. */
  openTo?: string;
}) {
  const { t } = useTranslation();
  return (
    <Stack gap={2} sx={{ pt: 2, pb: 3 }}>
      <Box>
        <Typography
          level="h4"
          component="h2"
          ref={headingRef}
          tabIndex={-1}
          data-cy="changeHeading"
          sx={{
            '&:focus-visible': {
              outline: '2px solid',
              outlineColor: 'focusVisible',
              outlineOffset: '2px',
              borderRadius: 'sm',
            },
          }}
        >
          {title}
        </Typography>
        <Typography level="body-sm" textColor="text.tertiary">
          {status}
          {openTo && (
            <>
              {' · '}
              <JoyLink component={Link} to={openTo}>
                {t('changeset.reviewPage.detail.openConfiguration')}
              </JoyLink>
            </>
          )}
        </Typography>
      </Box>
      <Section>
        <Stack gap={0.5}>
          {path && (
            <Typography level="body-sm" fontFamily="code">
              {path}
            </Typography>
          )}
          {previousPath && (
            <Typography level="body-sm" textColor="text.tertiary">
              {t('changeset.reviewPage.detail.renamedFrom', {
                path: previousPath,
              })}
            </Typography>
          )}
          <Typography level="body-sm" textColor="text.tertiary">
            {t('changeset.reviewPage.detail.configurationNote')}
          </Typography>
        </Stack>
      </Section>
    </Stack>
  );
}
