// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The search results page. Everything that changes the results is in the
// URL (url.ts): typing replaces the history entry, a filter change pushes
// one, and Back or a shared link load the same list again.

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Button,
  Divider,
  IconButton,
  Input,
  List,
  ListDivider,
  ListItem,
  ListItemButton,
  Stack,
  Typography,
} from '@mui/joy';
import CloseIcon from '@mui/icons-material/Close';
import ErrorOutline from '@mui/icons-material/ErrorOutlineOutlined';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
import SearchIcon from '@mui/icons-material/Search';
import {
  Link,
  useLocation,
  useNavigationType,
  useParams,
  useSearchParams,
} from 'react-router';
import { useTranslation } from 'react-i18next';
import type { CardSearchHit } from '@cyberismo/model';
import { ApiCallError } from '@/lib/swr';
import { useAvailableProjects } from '@/lib/api/projects';
import { useSearchFilters, useSearchPages } from '@/lib/api/search';
import { loadSearchNow, useSearchLoading } from '@/lib/search/static-search';
import { useDocumentTitle, useSlow } from '@/lib/hooks';
import { Highlighted, HitKey, StateDot } from '@/components/search/Highlighted';
import { useSheets } from '@/components/search/touch';
import {
  MAX_SEARCH_TERMS,
  MAX_SEARCH_TEXT,
  wordsFit,
} from '@/components/search/limits';
import { FilterBar } from './filter-bar';
import { fieldFilterLabel } from './labels';
import { PAGE_SIZE, mergePages, pageRanges } from './paging';
import { categoriesToNames, hasCategory } from './state-menu';
import {
  CLEARED,
  MAX_LOADED,
  parseSearchParams,
  scopeProjects,
  severalProjects,
  toRequest,
  toSearchParams,
  type SearchState,
} from './url';

/** How long typing must pause before the URL, and the search, follow. */
const TYPING_PAUSE_MS = 250;
/** The widest the results run, for readable rows. */
const READABLE_WIDTH = 1080;

/** One line with an ellipsis, but on a phone long titles wrap. */
const titleWrap = {
  whiteSpace: { xs: 'normal', sm: 'nowrap' },
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  overflowWrap: 'anywhere',
} as const;

/**
 * Every row has the same shape: the state dot and the title, with matches
 * tinted, then "<label>: snippet". The type, state and key sit in columns on
 * the right when there is room, else on a line under the title.
 */
function ResultRow({
  hit,
  project,
}: {
  hit: CardSearchHit;
  /** The project's name, when several projects are in scope. */
  project?: string;
}) {
  const fact = (text: React.ReactNode, width: number, tertiary?: boolean) => (
    <Typography
      level="body-xs"
      noWrap
      sx={{
        width,
        flexShrink: 0,
        textAlign: 'right',
        color: tertiary ? 'text.tertiary' : 'text.secondary',
      }}
    >
      {text}
    </Typography>
  );
  return (
    <ListItem>
      {/* A link, so it opens in a new tab and its address can be copied. */}
      <ListItemButton
        data-row
        component={Link}
        to={`/projects/${hit.project}/cards/${hit.key}`}
        sx={{ py: 1.5, px: 1.5, borderRadius: 0 }}
      >
        <Stack spacing={0.5} sx={{ minWidth: 0, width: '100%' }}>
          <Stack direction="row" spacing={2} alignItems="center">
            <Stack
              direction="row"
              spacing={1}
              alignItems="center"
              sx={{ flex: 1, minWidth: 0 }}
            >
              <StateDot category={hit.stateCategory} />
              <Typography
                level="title-md"
                sx={{ minWidth: 0, fontWeight: 'md', ...titleWrap }}
              >
                <Highlighted
                  text={hit.title}
                  highlights={hit.titleHighlights}
                />
              </Typography>
            </Stack>
            <Stack
              direction="row"
              spacing={2}
              sx={{ display: { xs: 'none', md: 'flex' } }}
            >
              {project !== undefined && fact(project, 130)}
              {fact(hit.cardTypeLabel, 120)}
              {fact(hit.workflowState, 100)}
              {fact(<HitKey hit={hit} />, 110, true)}
            </Stack>
          </Stack>
          <Typography
            level="body-xs"
            noWrap
            sx={{
              color: 'text.secondary',
              pl: 2.25,
              display: { xs: 'block', md: 'none' },
            }}
          >
            {hit.workflowState} · {hit.cardTypeLabel} · <HitKey hit={hit} />
            {project !== undefined && ` · ${project}`}
          </Typography>
          {hit.snippet && (
            <Typography
              level="body-sm"
              sx={{
                pl: 2.25,
                maxWidth: 760,
                color: 'text.secondary',
                display: '-webkit-box',
                WebkitLineClamp: 1,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
                overflowWrap: 'anywhere',
              }}
            >
              <Box component="span" sx={{ color: 'text.tertiary' }}>
                {hit.snippet.label}:{' '}
              </Box>
              <Highlighted
                text={hit.snippet.text}
                highlights={hit.snippet.highlights}
              />
            </Typography>
          )}
        </Stack>
      </ListItemButton>
    </ListItem>
  );
}

/** The words, editable on the page; the URL follows when typing pauses. */
function PageSearchBox({
  q,
  onCommit,
  prefix,
}: {
  q: string;
  onCommit: (q: string) => void;
  /** The project whose index a static site loads. */
  prefix: string;
}) {
  const { t } = useTranslation();
  const loading = useSearchLoading(prefix);
  const [text, setText] = useState(q);
  // Back or forward changes the words in the URL.
  const [shownQ, setShownQ] = useState(q);
  if (shownQ !== q) {
    setShownQ(q);
    setText(q);
  }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // Back or forward drops words that were not sent yet.
  const { key } = useLocation();
  const navigation = useNavigationType();
  useEffect(() => {
    if (navigation === 'POP') clearTimeout(timer.current);
  }, [key, navigation]);
  const commit = (value: string) => {
    clearTimeout(timer.current);
    if (value !== q) onCommit(value);
  };
  // The typing pause ends with the latest render's commit, which writes into
  // the URL as it is then, not as it was when the typing started.
  const latestCommit = useRef(commit);
  useEffect(() => {
    latestCommit.current = commit;
  });
  return (
    <Input
      size="md"
      autoFocus={!q}
      startDecorator={<SearchIcon />}
      placeholder={loading ? t('search.loadingSearch') : t('searchCards')}
      value={text}
      onFocus={() => loadSearchNow(prefix)}
      slotProps={{
        input: { 'aria-label': t('searchCards'), maxLength: MAX_SEARCH_TEXT },
      }}
      onChange={(e) => {
        const value = e.target.value;
        setText(value);
        clearTimeout(timer.current);
        timer.current = setTimeout(
          () => latestCommit.current(value),
          TYPING_PAUSE_MS,
        );
      }}
      onKeyDown={(e) => e.key === 'Enter' && commit(text)}
      endDecorator={
        text && (
          <IconButton
            size="sm"
            variant="plain"
            aria-label={t('clear')}
            onClick={() => {
              setText('');
              commit('');
            }}
          >
            <CloseIcon />
          </IconButton>
        )
      }
    />
  );
}

function Problem({
  text,
  action,
  onAction,
}: {
  text: string;
  action: string;
  onAction: () => void;
}) {
  return (
    <Stack
      role="alert"
      direction="row"
      spacing={1.5}
      alignItems="center"
      flexWrap="wrap"
      useFlexGap
      sx={{
        my: 2,
        px: 1.5,
        py: 1.5,
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 'sm',
      }}
    >
      <ErrorOutline color="error" fontSize="small" />
      <Typography level="body-sm" sx={{ flex: 1, minWidth: 160 }}>
        {text}
      </Typography>
      <Button size="sm" variant="outlined" color="neutral" onClick={onAction}>
        {action}
      </Button>
    </Stack>
  );
}

const status = (error: unknown) =>
  error instanceof ApiCallError ? error.response.status : undefined;

export default function SearchPage() {
  const { t } = useTranslation();
  const { projectPrefix = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const state = useMemo(() => parseSearchParams(params), [params]);
  const { data: projectList } = useAvailableProjects();
  const projects = projectList?.projects ?? [];
  const projectName = (prefix: string) =>
    projects.find((p) => p.prefix === prefix)?.name ?? prefix;
  const several = severalProjects(state.projects);
  useDocumentTitle(`${t('search.title')} - Cyberismo`);

  // From the URL as it is when the change lands, so a late change, such as
  // the words after a typing pause, keeps the changes made since.
  const set = (next: Partial<SearchState>, replace = false) =>
    setParams(
      (current) =>
        toSearchParams({
          ...parseSearchParams(current),
          n: PAGE_SIZE,
          ...next,
        }),
      { replace },
    );

  // The menus follow the projects and card types, not the words.
  const filtersRequest = {
    projects: scopeProjects(state.projects, projectPrefix),
    ...(state.types.length && { cardTypes: state.types }),
  };
  const {
    data: options,
    error: optionsError,
    mutate: retryOptions,
  } = useSearchFilters(filtersRequest);
  const optionsFresh =
    JSON.stringify(options?.request) === JSON.stringify(filtersRequest);

  // Categories are offered with several projects only. In one project they
  // become its state names in the category, so the results do not change.
  // A card type narrows the menus' states, so they are not rewritten then.
  const names =
    !several &&
    !state.types.length &&
    hasCategory(state.states) &&
    optionsFresh &&
    options
      ? categoriesToNames(state.states, options.result.states)
      : undefined;
  const toNames =
    names && names.join('\n') !== state.states.join('\n') ? names : undefined;
  useEffect(() => {
    if (toNames)
      setParams(toSearchParams({ ...state, states: toNames }), {
        replace: true,
      });
  });

  const filterCount =
    state.types.length +
    state.states.length +
    state.labels.length +
    state.fields.length;
  const empty = !state.q.trim() && filterCount === 0;
  const fits = wordsFit(state.q);
  const request =
    empty || state.malformed || !fits ? null : toRequest(state, projectPrefix);
  const requestKey = JSON.stringify(request);

  // The hits the list opened with load in big requests; Show more adds pages.
  const [opened, setOpened] = useState({ key: requestKey, base: state.n });
  let base = opened.base;
  if (opened.key !== requestKey) {
    setOpened({ key: requestKey, base: state.n });
    base = state.n;
  }
  const ranges = useMemo(() => pageRanges(base, state.n), [base, state.n]);
  const pages = useSearchPages(request, ranges);
  const replies = pages.data ?? [];
  const fresh =
    replies.length > 0 &&
    (() => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { offset, limit, ...asked } = replies[0].request;
      return JSON.stringify(asked) === requestKey;
    })();
  const hits = mergePages(replies.map((reply) => reply.result.hits));
  // The latest page's total counts, offers Show more and ends the list.
  const total = replies.at(-1)?.result.total ?? 0;
  const stale = replies.some((reply) => reply.result.stale);
  const last = ranges[replies.length - 1];
  const loadedEnd = last ? last.offset + last.limit : 0;
  const done = loadedEnd >= total;
  const capped = state.n >= MAX_LOADED;
  const failed = !!pages.error;
  const loading = !!request && !fresh && !failed;
  const slow = useSlow(loading);
  const sheets = useSheets();
  const loadingMore =
    fresh && !failed && !done && replies.length < ranges.length;

  // What the no-match view offers to drop.
  const drops: { label: string; next: Partial<SearchState> }[] = [
    ...(state.types.length
      ? [{ label: t('search.cardType'), next: { types: [], fields: [] } }]
      : []),
    ...(state.states.length
      ? [{ label: t('search.state'), next: { states: [] } }]
      : []),
    ...(state.labels.length
      ? [{ label: t('search.labels'), next: { labels: [] } }]
      : []),
    ...state.fields.map((filter) => ({
      label: fieldFilterLabel(
        t,
        filter,
        options?.result.fields?.find(
          (f) => f.value === filter.name && f.dataType === filter.dataType,
        ),
      ),
      next: { fields: state.fields.filter((f) => f !== filter) },
    })),
  ];
  const clearFilters = () => set(CLEARED);

  let body: React.ReactNode;
  if (!fits)
    body = (
      <Problem
        text={t('search.tooManyWords', {
          count: MAX_SEARCH_TERMS,
          max: MAX_SEARCH_TEXT,
        })}
        action={t('search.clearWords')}
        onAction={() => set({ q: '' }, true)}
      />
    );
  else if (state.malformed || (failed && !fresh && status(pages.error) === 400))
    body = (
      <Problem
        text={t('search.malformed')}
        action={t('search.clearFilters')}
        onAction={clearFilters}
      />
    );
  else if (empty)
    body = (
      <Typography level="body-md" sx={{ p: 2 }}>
        {t('search.typeToSearch')}
      </Typography>
    );
  else if (failed && !fresh)
    body = (
      <Problem
        text={t('search.unavailable')}
        action={t('search.retry')}
        onAction={() => void pages.mutate()}
      />
    );
  else if (fresh && total === 0)
    body = (
      <Stack spacing={1.5} sx={{ p: 2, maxWidth: 560 }}>
        <Typography level="title-lg">{t('search.noMatch')}</Typography>
        {(drops.length > 0 || state.projects !== 'this') && (
          <Typography level="body-sm">{t('search.dropHint')}</Typography>
        )}
        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
          {[
            ...drops,
            ...(drops.length > 1 || state.projects !== 'this'
              ? [{ label: t('search.clearFilters'), next: CLEARED }]
              : []),
          ].map((drop) => (
            <Button
              key={drop.label}
              size="sm"
              variant="outlined"
              color="neutral"
              onClick={() => set(drop.next)}
            >
              {drop.label}
            </Button>
          ))}
        </Stack>
      </Stack>
    );
  else if (replies.length)
    body = (
      // The previous list stays, dimmed, until the reply comes.
      <Box sx={{ opacity: fresh ? 1 : 0.5, transition: 'opacity 150ms' }}>
        <List
          size="sm"
          sx={{
            p: 0,
            '--ListItem-paddingX': '0px',
            // The square hover fill meets the dividers, with no gap.
            '--ListDivider-gap': '0px',
          }}
        >
          {hits.flatMap((hit, i) => {
            const id = `${hit.project}/${hit.key}`;
            const row = (
              <ResultRow
                key={id}
                hit={hit}
                project={several ? projectName(hit.project) : undefined}
              />
            );
            return i ? [<ListDivider key={`${id}-divider`} />, row] : [row];
          })}
        </List>
        {fresh && failed ? (
          <Problem
            text={t('search.loadFailed')}
            action={t('search.retry')}
            onAction={() => void pages.setSize(ranges.length)}
          />
        ) : (
          fresh &&
          !done && (
            <Stack
              direction={{ xs: 'column', sm: 'row' }}
              spacing={{ xs: 1, sm: 2 }}
              alignItems={{ xs: 'stretch', sm: 'center' }}
              sx={{ pt: 2, pb: 3, px: { xs: 0, sm: 1.5 } }}
              aria-busy={loadingMore}
            >
              <Box sx={{ flex: 1, minWidth: 0 }}>
                {capped ? (
                  // A link may load at most MAX_LOADED hits.
                  <Typography level="body-sm">
                    {t('search.capped', { count: MAX_LOADED })}
                  </Typography>
                ) : (
                  <Button
                    size="sm"
                    variant="outlined"
                    color="neutral"
                    fullWidth
                    loading={loadingMore}
                    loadingPosition="start"
                    onClick={() =>
                      set({ n: loadedEnd + PAGE_SIZE }, /* replace */ true)
                    }
                    sx={{ minHeight: { xs: 40, sm: 32 } }}
                  >
                    {loadingMore
                      ? t('search.loadingMore')
                      : t('search.showMore')}
                  </Button>
                )}
              </Box>
              <Typography
                level="body-sm"
                sx={{ color: 'text.tertiary', textAlign: 'center' }}
              >
                {t('search.showingOf', { shown: hits.length, total })}
              </Typography>
            </Stack>
          )
        )}
      </Box>
    );

  const column = { width: '100%', maxWidth: READABLE_WIDTH, mx: 'auto' };
  return (
    <Stack sx={{ height: '100%' }}>
      <Stack
        spacing={1.5}
        sx={{
          px: { xs: 2, sm: 4 },
          pt: 2,
          pb: 1.5,
          ...column,
          // Lines the box up with the row text, which sits 12px into its row.
          maxWidth: READABLE_WIDTH + 40,
        }}
      >
        {/* The filter bar ends where the search box does. */}
        <Stack spacing={1.5} sx={{ maxWidth: 960 }}>
          <PageSearchBox
            q={state.q}
            onCommit={(q) => set({ q }, true)}
            prefix={projectPrefix}
          />
          <FilterBar
            state={state}
            onChange={(next) => set(next)}
            options={optionsFresh ? options?.result : undefined}
            optionsFailed={!optionsFresh && !!optionsError}
            onRetryOptions={() => void retryOptions()}
            projects={projects}
            prefix={projectPrefix}
            projectName={projectName}
            several={several}
            total={fresh ? total : undefined}
          />
        </Stack>
        {/* On a phone the filter bar shows the count. */}
        {fresh && total > 0 && !sheets && (
          <Typography level="body-sm">
            {t('search.cardCount', { count: total })}
          </Typography>
        )}
        {slow && (
          <Typography level="body-sm" sx={{ color: 'text.tertiary' }}>
            {t('search.preparing')}
          </Typography>
        )}
        {fresh && stale && (
          <Typography
            level="body-xs"
            startDecorator={<InfoOutlined fontSize="small" />}
            sx={{ color: 'text.tertiary' }}
          >
            {t('search.stale')}
          </Typography>
        )}
      </Stack>
      <Divider />
      <Box
        // A new search starts at the top.
        key={requestKey}
        sx={{
          flex: 1,
          minWidth: 0,
          overflow: 'auto',
          overflowX: 'hidden',
          px: { xs: 1, sm: 3 },
          py: 1,
        }}
      >
        <Box sx={column}>{body}</Box>
      </Box>
    </Stack>
  );
}
