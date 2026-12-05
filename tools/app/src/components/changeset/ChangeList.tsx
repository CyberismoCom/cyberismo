// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  useEffect,
  useImperativeHandle,
  useRef,
  type KeyboardEvent,
  type Ref,
} from 'react';
import {
  Box,
  Button,
  Input,
  Link as JoyLink,
  Option,
  Select,
  Stack,
  Typography,
} from '@mui/joy';
import AddOutlinedIcon from '@mui/icons-material/AddOutlined';
import AltRouteIcon from '@mui/icons-material/AltRoute';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlined';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import DriveFileMoveOutlinedIcon from '@mui/icons-material/DriveFileMoveOutlined';
import EditIcon from '@mui/icons-material/Edit';
import HistoryIcon from '@mui/icons-material/History';
import SearchIcon from '@mui/icons-material/Search';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { ActorRef, CardChange, ChangeCounts } from '@cyberismo/model';
import {
  REVIEW_FILTERS,
  actorKey,
  filterCount,
  latestActor,
  moveSelection,
  type ListKey,
  type ReviewFilter,
  type ReviewItem,
} from '@/lib/changeReview';
import { useActorName } from '@/lib/hooks/changeset';
import { Eyebrow } from '../Eyebrow';
import { ActorMark } from './ActorMark';
import { StatusIcon } from './StatusIcon';

/** What the review page can ask of the change list. */
export interface ChangeListHandle {
  /** Moves the focus to the selected row, or to the first one. */
  focusSelected: () => void;
}

/** The search and the filters of the list. */
export interface ChangeListQuery {
  search: string;
  filter: ReviewFilter;
  /** An author as `actorKey` gives it, or null for all. */
  author: string | null;
}

// A list this long gets its filters; a short one is read at a glance. The
// cut-off is provisional: the design shows a list of three changes without
// filters and one of three hundred with them, and no rule between.
const FILTERS_FROM = 10;

const KIND_ICONS: Record<CardChange['kind'], typeof EditIcon> = {
  created: AddOutlinedIcon,
  modified: EditIcon,
  moved: DriveFileMoveOutlinedIcon,
  deleted: DeleteOutlineIcon,
};

const LIST_KEYS = new Set<string>(['ArrowUp', 'ArrowDown', 'Home', 'End']);

/** The marks of a card's review, and whether the project changed its state. */
export function ReviewMarks({ change }: { change: CardChange }) {
  const { t } = useTranslation();
  return (
    <>
      {change.stateChangedInProject && (
        <StatusIcon
          icon={AltRouteIcon}
          color="primary.plainColor"
          label={t('changeset.reviewPage.mark.stateChangedInProject')}
        />
      )}
      {change.review === 'reviewed' && (
        <StatusIcon
          icon={CheckCircleOutlineIcon}
          color="success.plainColor"
          label={t('changeset.reviewPage.mark.reviewed')}
        />
      )}
      {change.review === 'changed-after-review' && (
        <StatusIcon
          icon={HistoryIcon}
          color="warning.plainColor"
          label={t('changeset.reviewPage.mark.changedAfterReview')}
        />
      )}
    </>
  );
}

/**
 * The changes of a changeset in the sidebar of the review page: a search,
 * filters for a long list, and the rows, configuration first. The rows
 * are two listboxes that the keys move through as one: Up and Down, Home
 * and End select, Enter goes to the detail, Space marks the card reviewed
 * or takes the mark away, and N goes to the next card not reviewed.
 */
export function ChangeList({
  ref,
  counts,
  configuration,
  cards,
  total,
  authors,
  query,
  onQueryChange,
  selectedId,
  onSelect,
  onOpen,
  onToggleReviewed,
  nextToReview,
  describe,
  backTo,
  settingsTitle,
}: {
  ref?: Ref<ChangeListHandle>;
  counts: ChangeCounts;
  /** The configuration rows that the search and filters show. */
  configuration: ReviewItem[];
  /** The card rows that the search and filters show. */
  cards: ReviewItem[];
  /** How many rows the list has without the search and filters. */
  total: number;
  authors: ActorRef[];
  query: ChangeListQuery;
  onQueryChange: (query: ChangeListQuery) => void;
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  /** Enter: the detail of the selected row takes the focus. */
  onOpen: () => void;
  onToggleReviewed: (item: ReviewItem) => void;
  /** The next card not reviewed after the selected one, if any. */
  nextToReview: () => string | undefined;
  /** The second line of a row: what changed. */
  describe: (item: ReviewItem) => string;
  /** Where "Back to cards" goes. */
  backTo: string;
  settingsTitle: string;
}) {
  const { t } = useTranslation();
  const actorName = useActorName();
  const options = useRef(new Map<string, HTMLElement>());
  const focusAfterSelect = useRef(false);
  const visible = [...configuration, ...cards];
  const ids = visible.map((item) => item.id);
  // The row that Tab enters the list at.
  const tabStop = selectedId && ids.includes(selectedId) ? selectedId : ids[0];

  const focusRow = (id: string | undefined) => {
    const element = id ? options.current.get(id) : undefined;
    element?.focus();
    element?.scrollIntoView?.({ block: 'nearest' });
  };

  useImperativeHandle(ref, () => ({ focusSelected: () => focusRow(tabStop) }), [
    tabStop,
  ]);

  // A key that selects another row moves the focus with it, once the row
  // shows as selected.
  useEffect(() => {
    if (!focusAfterSelect.current) return;
    focusAfterSelect.current = false;
    focusRow(selectedId);
  }, [selectedId]);

  const select = (id: string | undefined) => {
    if (!id) return;
    if (id === selectedId) {
      focusRow(id);
      return;
    }
    focusAfterSelect.current = true;
    onSelect(id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (LIST_KEYS.has(event.key)) {
      event.preventDefault();
      select(moveSelection(ids, tabStop, event.key as ListKey));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      onOpen();
    } else if (event.key === ' ') {
      event.preventDefault();
      // Space marks the card that the detail shows. On a row that is not
      // selected, it selects the row first.
      const item = visible.find((each) => each.id === tabStop);
      if (item && item.id !== selectedId) select(item.id);
      else if (item) onToggleReviewed(item);
    } else if (event.key === 'n' || event.key === 'N') {
      event.preventDefault();
      select(nextToReview());
    }
  };

  const row = (item: ReviewItem) => {
    const selected = item.id === selectedId;
    const Icon =
      item.type === 'card'
        ? KIND_ICONS[item.change.kind]
        : SettingsOutlinedIcon;
    const title =
      item.type === 'card'
        ? item.change.title || item.change.key
        : item.type === 'resource'
          ? (item.change.name ?? item.change.path)
          : settingsTitle;
    const actor = item.type === 'card' ? latestActor(item.change) : undefined;
    return (
      <Box
        key={item.id}
        role="option"
        aria-selected={selected}
        tabIndex={item.id === tabStop ? 0 : -1}
        data-cy="changeRow"
        data-review={item.type === 'card' ? item.change.review : undefined}
        ref={(element: HTMLElement | null) => {
          if (element) options.current.set(item.id, element);
          else options.current.delete(item.id);
        }}
        onClick={() => select(item.id)}
        sx={(theme) => ({
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          gap: 0.25,
          // A row of a title and one line of what changed.
          minHeight: 52,
          boxSizing: 'border-box',
          px: 1,
          py: 0.75,
          borderRadius: 'sm',
          cursor: 'pointer',
          bgcolor: selected ? 'neutral.softActiveBg' : 'transparent',
          '&:hover': {
            bgcolor: selected ? 'neutral.softActiveBg' : 'neutral.plainHoverBg',
          },
          // The soft active fill of the dark scheme is too light for the
          // tertiary text and the marks of the row.
          ...(selected && {
            [theme.getColorSchemeSelector('dark')]: {
              '&, &:hover': { bgcolor: 'neutral.softHoverBg' },
            },
          }),
          '&:focus-visible': {
            outline: '2px solid',
            outlineColor: 'focusVisible',
            outlineOffset: '-2px',
          },
        })}
      >
        <Stack direction="row" alignItems="center" gap={0.75}>
          <StatusIcon icon={Icon} color="text.icon" />
          <Typography
            level="body-sm"
            fontWeight="md"
            textColor="text.primary"
            noWrap
            // A title line of 20px makes the row 52px high.
            sx={{ flex: 1, minWidth: 0, lineHeight: 'sm' }}
          >
            {title}
          </Typography>
          {item.type === 'card' && <ReviewMarks change={item.change} />}
        </Stack>
        <Stack
          direction="row"
          alignItems="center"
          gap={0.75}
          // Under the title, past the icon and the gap after it.
          sx={{ pl: 2.75 }}
        >
          <Typography
            level="body-xs"
            fontWeight="md"
            textColor="text.tertiary"
            noWrap
            sx={{ flex: 1, minWidth: 0 }}
          >
            {describe(item)}
          </Typography>
          {actor && (
            <Box
              role="img"
              aria-label={actorName(actor)}
              sx={{ display: 'flex' }}
            >
              <ActorMark actor={actor} size="sm" />
            </Box>
          )}
        </Stack>
      </Box>
    );
  };

  const section = (
    label: string,
    eyebrow: string,
    items: ReviewItem[],
    cy: string,
  ) =>
    items.length > 0 && (
      <>
        <Box sx={{ px: 1, pt: 1.5, pb: 0.5 }}>
          <Eyebrow>{eyebrow}</Eyebrow>
        </Box>
        <Stack role="listbox" aria-label={label} gap={0.25} data-cy={cy}>
          {items.map(row)}
        </Stack>
      </>
    );

  const filterLabel = (filter: ReviewFilter) =>
    t('changeset.reviewPage.filter.option', {
      filter: t(`changeset.reviewPage.filter.${filter}`),
      count: filterCount(counts, filter),
    });

  return (
    <Stack
      height="100%"
      bgcolor="background.surface"
      component="nav"
      aria-label={t('changeset.reviewPage.changes')}
    >
      <Box sx={{ px: 2, pt: 1.5 }}>
        <Button
          component={Link}
          to={backTo}
          size="sm"
          variant="plain"
          color="neutral"
          startDecorator={<ArrowBackIcon />}
          // The label lines up with the text below it.
          sx={{ px: 1, ml: -1 }}
        >
          {t('changeset.reviewPage.backToCards')}
        </Button>
      </Box>
      <Typography level="h4" component="h2" sx={{ mx: 2, my: 0.5 }}>
        {t('changeset.reviewPage.changes')}
      </Typography>
      <Box sx={{ px: 2, pb: 0.5 }}>
        <Input
          size="sm"
          type="search"
          value={query.search}
          onChange={(event) =>
            onQueryChange({ ...query, search: event.target.value })
          }
          placeholder={t('changeset.reviewPage.search')}
          aria-label={t('changeset.reviewPage.search')}
          startDecorator={<SearchIcon />}
          data-cy="changeSearch"
          sx={{ bgcolor: 'transparent' }}
        />
      </Box>
      {total >= FILTERS_FROM && (
        <>
          <Stack direction="row" gap={1} sx={{ px: 2, pt: 0.5 }}>
            <Select
              size="sm"
              variant="soft"
              color="neutral"
              value={query.filter}
              onChange={(_, filter) =>
                filter && onQueryChange({ ...query, filter })
              }
              renderValue={(selected) =>
                selected ? filterLabel(selected.value) : ''
              }
              aria-label={t('changeset.reviewPage.filter.label')}
              data-cy="reviewFilter"
              // The filter keeps its count in full; the author gives way.
              sx={{ flex: '1 0 auto', fontWeight: 'md' }}
            >
              {REVIEW_FILTERS.map((filter) => (
                <Option key={filter} value={filter}>
                  {filterLabel(filter)}
                </Option>
              ))}
            </Select>
            <Select
              size="sm"
              variant="soft"
              color="neutral"
              value={query.author ?? ''}
              onChange={(_, author) =>
                onQueryChange({ ...query, author: author || null })
              }
              aria-label={t('changeset.reviewPage.authorLabel')}
              data-cy="authorFilter"
              sx={{
                flex: '0 1 auto',
                minWidth: 0,
                fontWeight: 'md',
                '& .MuiSelect-button': {
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  display: 'block',
                },
              }}
            >
              <Option value="">{t('changeset.reviewPage.allAuthors')}</Option>
              {authors.map((author) => (
                <Option key={actorKey(author)} value={actorKey(author)}>
                  {actorName(author)}
                </Option>
              ))}
            </Select>
          </Stack>
          <Stack
            direction="row"
            justifyContent="space-between"
            gap={1}
            sx={{ px: 2, pt: 1 }}
          >
            <Typography level="body-xs" textColor="text.tertiary" noWrap>
              {t('changeset.reviewPage.progress', {
                reviewed: counts.reviewed,
                count: counts.cards,
              })}
            </Typography>
            {counts.reviewed < counts.cards && (
              <JoyLink
                component="button"
                type="button"
                level="body-xs"
                onClick={() => select(nextToReview())}
                sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
              >
                {t('changeset.reviewPage.nextToReview')}
              </JoyLink>
            )}
          </Stack>
        </>
      )}
      <Box
        onKeyDown={onKeyDown}
        sx={{ flex: 1, minHeight: 0, overflowY: 'auto', px: 1, pb: 2 }}
      >
        {section(
          t('changeset.reviewPage.configurationList'),
          t('changeset.reviewPage.sectionConfiguration', {
            count: counts.configuration,
          }),
          configuration,
          'configurationChanges',
        )}
        {section(
          t('changeset.reviewPage.cardsList'),
          t('changeset.reviewPage.sectionCards', { count: counts.cards }),
          cards,
          'cardChanges',
        )}
        {visible.length === 0 && (
          <Typography
            level="body-sm"
            textColor="text.tertiary"
            sx={{ px: 1, pt: 1.5 }}
          >
            {total === 0
              ? t('changeset.reviewPage.noChanges')
              : t('changeset.reviewPage.noMatches')}
          </Typography>
        )}
      </Box>
    </Stack>
  );
}

export default ChangeList;
