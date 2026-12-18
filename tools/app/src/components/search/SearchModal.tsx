// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Quick search: a field in the toolbar, `/` or Ctrl/Cmd+K open a dialog that
// searches this project as you type and opens a card with Enter.

import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Box,
  Button,
  IconButton,
  Input,
  Link,
  Modal,
  ModalDialog,
  Stack,
  Typography,
} from '@mui/joy';
import { useMediaQuery } from '@mui/material';
import {
  BACKDROP,
  COARSE,
  TAP,
  useCoarsePointer,
  useVisualViewport,
} from './touch';
import { MAX_SEARCH_TERMS, MAX_SEARCH_TEXT, wordsFit } from './limits';
import SearchIcon from '@mui/icons-material/Search';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import { useLocation, useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { CardSearchHit } from '@cyberismo/model';
import { useSearch } from '@/lib/api/search';
import { useTree } from '@/lib/api/tree';
import { useAppSelector, useIsInSearch, useSlow } from '@/lib/hooks';
import { ApiCallError } from '@/lib/swr';
import { flattenTree } from '@/lib/utils';
import {
  loadSearchNow,
  useLoadSearchWhenIdle,
  useSearchLoading,
} from '@/lib/search/static-search';
import { Highlighted, HitKey } from './Highlighted';

/** The modal asks for one page and splits it into two groups. */
const QUICK_LIMIT = 20;
const MAX_TITLE_HITS = 5;
const MAX_OTHER_HITS = 3;
const MAX_RECENTS = 6;
/** How long typing must pause before a search is sent. */
const TYPING_PAUSE_MS = 150;
/** Ctrl on Linux and Windows, ⌘ on a Mac, for shortcut hints. */
const modKey =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
    ? '⌘'
    : 'Ctrl';

const inTitle = (hit: CardSearchHit) =>
  hit.matched.includes('title') || hit.matched.includes('key');

/**
 * While `enabled`, `/` outside a text field, or Ctrl/Cmd+K anywhere, calls
 * `onOpen`. Ctrl+Shift+K and the like stay the browser's. `/` may need
 * Shift on some keyboards, so Shift does not matter for it.
 */
function useSearchShortcut(enabled: boolean, onOpen: () => void) {
  const latest = useRef({ enabled, onOpen });
  useEffect(() => {
    latest.current = { enabled, onOpen };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!latest.current.enabled) return;
      const target = e.target as HTMLElement;
      const typing =
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) ||
        target.isContentEditable;
      const mod = e.ctrlKey || e.metaKey;
      if (
        (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') ||
        (e.key === '/' && !typing && !mod && !e.altKey)
      ) {
        e.preventDefault();
        latest.current.onOpen();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}

/** A key name in a small outlined box, for shortcut hints. */
function Kbd({
  children,
  dark,
}: {
  children: React.ReactNode;
  /** On the dark toolbar. */
  dark?: boolean;
}) {
  return (
    <Box
      component="kbd"
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        height: 18,
        px: 0.5,
        border: '1px solid',
        borderColor: dark ? 'neutral.600' : 'neutral.outlinedBorder',
        borderRadius: 'sm',
        fontFamily: 'body',
        fontSize: 'xs',
        fontWeight: 'md',
        lineHeight: 1,
        color: dark ? 'neutral.400' : 'text.tertiary',
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      {children}
    </Box>
  );
}

const GroupLabel = ({ children }: { children: React.ReactNode }) => (
  <Typography
    level="body-xs"
    sx={{
      px: 1.5,
      pt: 1,
      pb: 0.5,
      fontWeight: 'lg',
      letterSpacing: '0.06em',
      textTransform: 'uppercase',
      color: 'text.tertiary',
    }}
  >
    {children}
  </Typography>
);

const Note = ({ children }: { children: React.ReactNode }) => (
  <Typography level="body-sm" sx={{ px: 2, py: 2, color: 'text.tertiary' }}>
    {children}
  </Typography>
);

const mono = {
  fontFamily: 'code',
  fontSize: 'xs',
  color: 'text.tertiary',
  flexShrink: 0,
} as const;

function Row({
  id,
  selected,
  onHover,
  onClick,
  children,
}: {
  id: string;
  selected: boolean;
  onHover: () => void;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Box
      id={id}
      role="option"
      aria-selected={selected}
      onMouseMove={onHover}
      onClick={onClick}
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1.5,
        px: 1.5,
        py: 0.75,
        [COARSE]: { py: 1, minHeight: 44 },
        borderRadius: 'sm',
        cursor: 'pointer',
        bgcolor: selected ? 'neutral.softBg' : 'transparent',
      }}
    >
      {children}
    </Box>
  );
}

const EnterHint = () => (
  <Box sx={{ display: 'flex', [COARSE]: { display: 'none' } }}>
    <Kbd>↵</Kbd>
  </Box>
);

/** Title and key, the card type on the right; a snippet for other parts. */
function HitRow({
  hit,
  snippet,
  ...row
}: {
  hit: CardSearchHit;
  snippet: boolean;
  id: string;
  selected: boolean;
  onHover: () => void;
  onClick: () => void;
}) {
  return (
    <Row {...row}>
      <Stack sx={{ flex: 1, minWidth: 0 }}>
        <Stack direction="row" spacing={1} alignItems="baseline">
          <Typography level="title-sm" noWrap sx={{ minWidth: 0 }}>
            <Highlighted text={hit.title} highlights={hit.titleHighlights} />
          </Typography>
          <Box component="span" sx={mono}>
            <HitKey hit={hit} />
          </Box>
        </Stack>
        {/* On a phone the card type goes under the title, so it keeps room. */}
        <Typography
          level="body-xs"
          noWrap
          sx={{ color: 'text.tertiary', display: { xs: 'block', sm: 'none' } }}
        >
          {hit.cardTypeLabel}
        </Typography>
        {snippet && hit.snippet && (
          <Typography level="body-xs" noWrap sx={{ color: 'text.tertiary' }}>
            {hit.snippet.label}:{' '}
            <Highlighted
              text={hit.snippet.text}
              highlights={hit.snippet.highlights}
            />
          </Typography>
        )}
      </Stack>
      <Typography
        level="body-xs"
        noWrap
        sx={{
          color: 'text.tertiary',
          flexShrink: 0,
          display: { xs: 'none', sm: 'block' },
        }}
      >
        {hit.cardTypeLabel}
      </Typography>
      {row.selected && <EnterHint />}
    </Row>
  );
}

interface Recent {
  key: string;
  title: string;
}

/** The recently viewed cards of this project, titled from its card tree. */
function useRecents(prefix: string): Recent[] {
  const pages = useAppSelector((s) => s.recentlyViewed.pages);
  const { tree } = useTree();
  return useMemo(() => {
    const titles = new Map(
      flattenTree(tree ?? []).map((node) => [node.key, node.title]),
    );
    return pages
      .filter((page) => page.key.startsWith(`${prefix}_`))
      .flatMap((page) => {
        const title = titles.get(page.key);
        return title === undefined ? [] : [{ key: page.key, title }];
      })
      .slice(0, MAX_RECENTS);
  }, [pages, tree, prefix]);
}

/** The card key that `text` is exactly, in any case, if it names a card. */
function useExactKey(text: string) {
  const { tree } = useTree();
  return useMemo(() => {
    const wanted = text.trim().toLowerCase();
    if (!wanted) return undefined;
    return flattenTree(tree ?? []).find(
      (node) => node.key.toLowerCase() === wanted,
    )?.key;
  }, [tree, text]);
}

/**
 * Key hints on the left, "see all results" on the right. On a touch screen
 * the hints go and "see all" is a full-width row to tap.
 */
function Footer({ text, onSeeAll }: { text: string; onSeeAll: () => void }) {
  const { t } = useTranslation();
  const coarse = useCoarsePointer();
  const q = text.trim();
  if (coarse)
    return q ? (
      <Box
        component="button"
        type="button"
        onClick={onSeeAll}
        sx={{
          all: 'unset',
          boxSizing: 'border-box',
          display: 'flex',
          alignItems: 'center',
          gap: 1.5,
          width: '100%',
          minHeight: 48,
          px: 2,
          borderTop: '1px solid',
          borderColor: 'divider',
          color: 'primary.plainColor',
          cursor: 'pointer',
          '&:active': { bgcolor: 'neutral.softBg' },
        }}
      >
        <SearchIcon fontSize="small" />
        <Typography
          level="body-sm"
          fontWeight="md"
          noWrap
          sx={{ flex: 1, color: 'inherit' }}
        >
          {t('search.seeAll', { query: q })}
        </Typography>
        <ChevronRightIcon fontSize="small" />
      </Box>
    ) : null;
  return (
    <Stack
      direction="row"
      alignItems="center"
      spacing={1.5}
      sx={{ px: 1.5, py: 1, borderTop: '1px solid', borderColor: 'divider' }}
    >
      <Stack
        direction="row"
        spacing={0.75}
        alignItems="center"
        sx={{ color: 'text.tertiary', display: { xs: 'none', sm: 'flex' } }}
      >
        <Kbd>↑</Kbd>
        <Kbd>↓</Kbd>
        <Typography level="body-xs" sx={{ color: 'inherit' }}>
          {t('search.keyMove')}
        </Typography>
        <Kbd>↵</Kbd>
        <Typography level="body-xs" sx={{ color: 'inherit' }}>
          {t('search.keyOpen')}
        </Typography>
        <Kbd>Esc</Kbd>
        <Typography level="body-xs" sx={{ color: 'inherit' }}>
          {t('search.keyClose')}
        </Typography>
      </Stack>
      <Box sx={{ flex: 1 }} />
      {q ? (
        <Link
          component="button"
          level="body-sm"
          fontWeight="md"
          underline="none"
          onClick={onSeeAll}
          endDecorator={<Kbd>{modKey} ↵</Kbd>}
        >
          {t('search.seeAll', { query: q })}
        </Link>
      ) : (
        <Typography level="body-xs" sx={{ color: 'text.tertiary' }}>
          {t('search.searchesWhat')}
        </Typography>
      )}
    </Stack>
  );
}

function SearchDialogBody({
  onClose,
  fullscreen,
}: {
  onClose: () => void;
  fullscreen: boolean;
}) {
  const { t } = useTranslation();
  const { projectPrefix = '' } = useParams();
  const searchLoading = useSearchLoading(projectPrefix);
  const navigate = useNavigate();
  // A touch screen has no Esc key: it gets a Cancel button.
  const coarse = useCoarsePointer();
  const cancel = fullscreen || coarse;
  const input = useRef<HTMLInputElement>(null);
  // What is typed, and what was sent once typing paused.
  const [text, setText] = useState('');
  const [sent, setSent] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The text whose first hit opens when its reply comes (Enter while waiting).
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  // Whether the arrows moved the selection since the text last changed.
  const [moved, setMoved] = useState(false);
  const listId = useId();

  // After the modal's own focus handling, so the input keeps the focus.
  useEffect(() => {
    const id = requestAnimationFrame(() => input.current?.focus());
    // The card tree focuses its selected node when it loads; take it back.
    const keep = (e: FocusEvent) => {
      if (!(e.target as Element).closest?.('[role="dialog"]'))
        input.current?.focus();
    };
    document.addEventListener('focusin', keep);
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener('focusin', keep);
      clearTimeout(timer.current);
    };
  }, []);

  const empty = !text.trim();
  const fits = wordsFit(text);
  const request =
    sent.trim() && wordsFit(sent)
      ? {
          text: sent,
          projects: [projectPrefix],
          prefix: true,
          limit: QUICK_LIMIT,
        }
      : null;
  const { data, error, mutate } = useSearch(request);
  // Too many words, or words the search refused.
  const refused =
    !fits || (error instanceof ApiCallError && error.response.status === 400);
  const fresh = !!data && data.request.text === text && sent === text;
  const loading = !empty && !fresh && !error;
  const slow = useSlow(loading);
  const recents = useRecents(projectPrefix);
  const exactKey = useExactKey(text);

  const hits = data?.result.hits ?? [];
  const titleHits = hits.filter(inTitle).slice(0, MAX_TITLE_HITS);
  const otherHits = hits
    .filter((hit) => !inTitle(hit))
    .slice(0, MAX_OTHER_HITS);
  const shown = [...titleHits, ...otherHits];
  const count = empty ? recents.length : error || refused ? 0 : shown.length;
  const at = count ? Math.min(active, count - 1) : -1;
  const optionId = (i: number) => `${listId}-${i}`;
  useEffect(() => {
    if (at >= 0)
      document
        .getElementById(`${listId}-${at}`)
        ?.scrollIntoView?.({ block: 'nearest' });
  }, [at, listId]);

  const openCard = (project: string, key: string) => {
    onClose();
    navigate(`/projects/${project}/cards/${key}`);
  };
  const seeAll = () => {
    if (empty) return;
    onClose();
    navigate(
      `/projects/${projectPrefix}/search?${new URLSearchParams({ q: text })}`,
    );
  };

  // Enter while waiting: the first hit of the reply opens when it comes.
  useEffect(() => {
    if (openFor !== null && openFor === text && fresh) {
      const first = shown[0];
      if (first) openCard(first.project, first.key);
    }
  });

  const type = (value: string) => {
    setText(value);
    setActive(0);
    setMoved(false);
    setOpenFor(null);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setSent(value), TYPING_PAUSE_MS);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' && count) {
      e.preventDefault();
      setActive((at + 1) % count);
      setMoved(true);
    } else if (e.key === 'ArrowUp' && count) {
      e.preventDefault();
      setActive(at <= 0 ? count - 1 : at - 1);
      setMoved(true);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) seeAll();
      else if (empty) {
        if (at >= 0) openCard(projectPrefix, recents[at].key);
      } else if (refused) {
        // Nothing to open.
      } else if (fresh || (moved && at >= 0)) {
        // A row the arrows picked opens, even from the previous reply.
        if (at >= 0) openCard(shown[at].project, shown[at].key);
      } else if (exactKey) openCard(projectPrefix, exactKey);
      else {
        clearTimeout(timer.current);
        setSent(text);
        setOpenFor(text);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  const row = (i: number) => ({
    id: optionId(i),
    selected: i === at,
    onHover: () => setActive(i),
  });

  let list: React.ReactNode;
  if (empty)
    list = recents.length ? (
      <Box id={listId} role="listbox" sx={{ pb: 0.75 }}>
        <GroupLabel>{t('search.recent')}</GroupLabel>
        <Stack spacing={0.25} sx={{ px: 0.5 }}>
          {recents.map((recent, i) => (
            <Row
              key={recent.key}
              {...row(i)}
              onClick={() => openCard(projectPrefix, recent.key)}
            >
              <Typography level="title-sm" noWrap sx={{ flex: 1, minWidth: 0 }}>
                {recent.title}
              </Typography>
              <Box component="span" sx={mono}>
                {recent.key}
              </Box>
              {i === at && <EnterHint />}
            </Row>
          ))}
        </Stack>
      </Box>
    ) : (
      <Note>{t('search.noRecents')}</Note>
    );
  else if (refused)
    list = (
      <Stack
        role="alert"
        direction="row"
        spacing={1.5}
        alignItems="center"
        sx={{ px: 2, py: 1.5 }}
      >
        <Typography level="body-sm" sx={{ flex: 1 }}>
          {t('search.tooManyWords', {
            count: MAX_SEARCH_TERMS,
            max: MAX_SEARCH_TEXT,
          })}
        </Typography>
        <Button
          size="sm"
          variant="outlined"
          color="neutral"
          onClick={() => {
            type('');
            input.current?.focus();
          }}
        >
          {t('search.clearWords')}
        </Button>
      </Stack>
    );
  else if (error)
    list = (
      <Stack
        role="alert"
        direction="row"
        spacing={1.5}
        alignItems="center"
        sx={{ px: 2, py: 1.5 }}
      >
        <Typography level="body-sm" sx={{ flex: 1 }}>
          {t('search.unavailable')}
        </Typography>
        <Button
          size="sm"
          variant="outlined"
          color="neutral"
          onClick={() => void mutate()}
        >
          {t('search.retry')}
        </Button>
      </Stack>
    );
  else if (shown.length) {
    const groups = [
      { label: t('search.groupTitles'), from: 0, hits: titleHits },
      {
        label: t('search.groupContent'),
        from: titleHits.length,
        hits: otherHits,
      },
    ].filter((group) => group.hits.length);
    list = (
      // The previous reply stays, dimmed, until the new one comes.
      <Box
        id={listId}
        role="listbox"
        sx={{ pb: 0.75, opacity: fresh ? 1 : 0.5, transition: 'opacity 150ms' }}
      >
        {groups.map((group) => (
          <Fragment key={group.label}>
            <GroupLabel>{group.label}</GroupLabel>
            <Stack spacing={0.25} sx={{ px: 0.5 }}>
              {group.hits.map((hit, j) => (
                <HitRow
                  key={`${hit.project}/${hit.key}`}
                  hit={hit}
                  snippet={!inTitle(hit)}
                  {...row(group.from + j)}
                  onClick={() => openCard(hit.project, hit.key)}
                />
              ))}
            </Stack>
          </Fragment>
        ))}
      </Box>
    );
  } else if (fresh) list = <Note>{t('search.noMatch')}</Note>;

  return (
    <>
      <Stack
        direction="row"
        alignItems="center"
        spacing={1}
        sx={{
          px: 1.5,
          py: 1.25,
          borderBottom: '1px solid',
          borderColor: 'divider',
        }}
      >
        <Input
          size="md"
          variant="plain"
          placeholder={
            searchLoading
              ? t('search.loadingSearch')
              : t('search.modalPlaceholder')
          }
          startDecorator={<SearchIcon />}
          endDecorator={
            cancel ? undefined : (
              <Box
                component="button"
                type="button"
                aria-label={t('search.close')}
                onClick={onClose}
                sx={{ all: 'unset', cursor: 'pointer', display: 'flex' }}
              >
                <Kbd>Esc</Kbd>
              </Box>
            )
          }
          slotProps={{
            input: {
              ref: input,
              'aria-label': t('searchCards'),
              maxLength: MAX_SEARCH_TEXT,
              role: 'combobox',
              'aria-autocomplete': 'list',
              'aria-expanded': count > 0,
              'aria-controls': count > 0 ? listId : undefined,
              'aria-activedescendant': at >= 0 ? optionId(at) : undefined,
            },
          }}
          value={text}
          onFocus={() => loadSearchNow(projectPrefix)}
          onChange={(e) => type(e.target.value)}
          onKeyDown={onKeyDown}
          sx={{
            '--Input-focusedThickness': '0px',
            px: 0.5,
            flex: 1,
            minWidth: 0,
            bgcolor: 'transparent',
          }}
        />
        {cancel && (
          <Button variant="plain" color="neutral" onClick={onClose} sx={TAP}>
            {t('cancel')}
          </Button>
        )}
      </Stack>
      <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        {slow && <Note>{t('search.preparing')}</Note>}
        {/* While the index catches up, a reply may miss cards; it is asked
            for again until it does not. */}
        {fresh && !error && data?.result.stale && (
          <Note>{t('search.stale')}</Note>
        )}
        {list}
      </Box>
      <Footer text={text} onSeeAll={seeAll} />
    </>
  );
}

function SearchModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  // A phone-sized or a low screen, such as a phone on its side, gets the
  // whole screen.
  const tiny = useMediaQuery('(max-width: 599.95px), (max-height: 499.95px)', {
    noSsr: true,
  });
  const viewportHeight = useVisualViewport().height;
  return (
    // The input takes the focus, not the dialog.
    <Modal
      open={open}
      onClose={onClose}
      disableAutoFocus
      slotProps={{
        backdrop: BACKDROP,
      }}
    >
      <ModalDialog
        layout={tiny ? 'fullscreen' : 'center'}
        aria-label={t('searchCards')}
        sx={{
          p: 0,
          gap: 0,
          overflow: 'hidden',
          ...(tiny
            ? {
                // Follows the on-screen keyboard, so "see all" stays above it.
                height: viewportHeight,
                maxHeight: viewportHeight,
                bottom: 'auto',
              }
            : {
                top: 88,
                transform: 'translateX(-50%)',
                width: 640,
                maxWidth: 'calc(100vw - 32px)',
                maxHeight: 'calc(100vh - 120px)',
                boxShadow: 'lg',
              }),
        }}
      >
        <SearchDialogBody onClose={onClose} fullscreen={tiny} />
      </ModalDialog>
    </Modal>
  );
}

/**
 * The toolbar's search field, an icon on a narrow screen, and the dialog
 * they open. None on the results page, which has its own box. On a static
 * site, the project's search index loads once the browser is idle.
 */
export default function ToolbarSearch() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const { projectPrefix } = useParams();
  useLoadSearchWhenIdle(projectPrefix);
  const searchLoading = useSearchLoading(projectPrefix);
  // Open on the page it was opened on: a route change, such as a project
  // switch, closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const setOpen = (on: boolean) => setOpenOn(on ? pathname : null);
  const off = useIsInSearch();
  useSearchShortcut(!off, () => setOpen(true));
  if (off) return null;
  return (
    <>
      <Box
        sx={{
          display: { xs: 'none', md: 'block' },
          position: 'absolute',
          left: '50%',
          transform: 'translateX(-50%)',
          width: 480,
        }}
      >
        <Box
          component="button"
          type="button"
          data-cy="toolbarSearch"
          aria-label={t('searchCards')}
          onFocus={() => loadSearchNow(projectPrefix)}
          onClick={() => setOpen(true)}
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            width: '100%',
            // The height of a small Joy input, so the toolbar keeps its height.
            minHeight: 32,
            px: 1,
            border: 'none',
            borderRadius: 'sm',
            cursor: 'pointer',
            font: 'inherit',
            bgcolor: 'neutral.800',
            color: 'neutral.400',
            '&:hover': { bgcolor: 'neutral.700' },
            '&:focus-visible': {
              outline: '2px solid',
              outlineColor: 'primary.400',
            },
          }}
        >
          <SearchIcon fontSize="small" />
          <Typography
            level="body-sm"
            sx={{ flex: 1, textAlign: 'left', color: 'inherit' }}
          >
            {searchLoading ? t('search.loadingSearch') : t('searchCards')}
          </Typography>
          <Kbd dark>{modKey} K</Kbd>
        </Box>
      </Box>
      <IconButton
        variant="plain"
        color="neutral"
        size="sm"
        aria-label={t('searchCards')}
        onClick={() => setOpen(true)}
        // A touch target: at least 40px square.
        sx={{
          display: { xs: 'inline-flex', md: 'none' },
          mr: 1,
          minWidth: 40,
          minHeight: 40,
        }}
      >
        <SearchIcon />
      </IconButton>
      <SearchModal open={open} onClose={() => setOpen(false)} />
    </>
  );
}
