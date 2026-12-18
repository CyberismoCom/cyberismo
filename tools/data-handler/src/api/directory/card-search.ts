// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  CardSearchHit,
  CardSearchResult,
  SearchBackend,
  SearchDocumentId,
  SearchFilterOptions,
  SearchFiltersRequest,
  SearchRequest,
} from '@cyberismo/model';
import { buildHit, type HitPart } from '@cyberismo/model/search/match';
import { parseQuery, type ParsedQuery } from '@cyberismo/model/search/query';
import {
  parseSearchRequest,
  searchFiltersSchema,
} from '@cyberismo/model/search/request';
import { z } from 'zod';

import {
  cardDocument,
  filterOptions,
  onMidnight,
  ProjectIndexer,
  type CardDocument,
} from '../../domain/search/index.js';
import type {
  RenderStore,
  RenderStoreFactory,
  StoredRender,
} from '../../infra/render/render-store.js';
import {
  DHValidationError,
  SearchUnavailableError,
} from '../../shared/exceptions/index.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import { allows, type Permits } from '../authorization.js';

/**
 * Card search over the projects of a directory. Both calls see only the
 * projects the caller may read ('project.read'), as `list` does: a project
 * it may not read is left out silently.
 */
export interface CardSearch {
  /**
   * A page of the cards that match the request's words and filters.
   * @throws DHValidationError when the request does not pass the model's
   *   searchRequestSchema.
   * @throws SearchUnavailableError when the search backend cannot answer.
   */
  query(
    request: SearchRequest,
    permitsFor: (prefix: string) => Permits,
  ): Promise<CardSearchResult>;
  /**
   * What the filter menus offer for these projects.
   * @throws DHValidationError when the request does not pass the model's
   *   searchFiltersSchema.
   */
  filters(
    request: SearchFiltersRequest,
    permitsFor: (prefix: string) => Permits,
  ): Promise<SearchFilterOptions>;
  /**
   * Starts catching up every project, without waiting for it. From then
   * on a search does not wait for a project's catch-up: it answers from
   * what is indexed so far, with `stale` set. The text the cards' macros
   * put on the page, and their calculated values and links, are made in
   * the background after every change and at midnight, and `stale` is set
   * until they are. For a long-running host; without it, a search waits
   * for the catch-ups it needs, and takes the rendered text and calculated
   * values from what a host that renders has stored.
   */
  catchUpInBackground(): void;
  /**
   * Resolves once every queued indexing, catch-up and background pass has
   * ended; a pass waiting for the project to go quiet starts at once. For
   * tests.
   */
  idle(): Promise<void>;
}

const logger = getChildLogger({ module: 'search' });

// The request as the model's schema makes it, or a validation error.
function parsed<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (error instanceof z.ZodError)
      throw new DHValidationError(
        `Malformed search: ${z.prettifyError(error)}`,
      );
    throw error;
  }
}

// A card's parts in the snippet rule's order: the fields shown (in the
// card type's order), content, link text, rendered text.
function partsOf({ document, fieldLabels }: CardDocument): HitPart[] {
  return [
    ...document.fields
      .filter((field) => field.text)
      .map((field) => ({
        from: { field: field.name },
        label: fieldLabels.get(field.name) ?? field.name,
        text: field.text,
      })),
    { from: 'content', label: 'Content', text: document.content },
    { from: 'links', label: 'Links', text: document.links },
    { from: 'rendered', label: 'On the page', text: document.rendered },
  ];
}

/** What a directory searches with: the index, and the stored renders. */
interface SearchStores {
  search: SearchBackend;
  renders: RenderStoreFactory;
}

// A backend whose every failure is a SearchUnavailableError.
function guarded(backend: SearchBackend): SearchBackend {
  const guard =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    (...args: A) =>
      unavailable(() => call(...args));
  return {
    upsert: guard(backend.upsert.bind(backend)),
    remove: guard(backend.remove.bind(backend)),
    reconcile: guard(backend.reconcile.bind(backend)),
    knownHashes: guard(backend.knownHashes.bind(backend)),
    search: guard(backend.search.bind(backend)),
  };
}

// Render stores whose every failure is a SearchUnavailableError.
function guardedRenders(renders: RenderStoreFactory): RenderStoreFactory {
  return (project) => {
    const store = renders(project);
    const guard =
      <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
      (...args: A) =>
        unavailable(() => call(...args));
    return {
      get: guard(store.get.bind(store)),
      all: guard(store.all.bind(store)),
      put: guard(store.put.bind(store)),
      remove: guard(store.remove.bind(store)),
      clear: guard(store.clear.bind(store)),
    } satisfies RenderStore;
  };
}

async function unavailable<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    logger.error({ error }, 'The search backend failed');
    throw new SearchUnavailableError('Search is not available', {
      cause: error,
    });
  }
}

/**
 * The search of a directory, on one backend for all its projects. When
 * the backend opens, and when a project leaves, the rows of projects the
 * directory no longer holds are dropped. A project is brought up to its
 * cards the first time a search covers it, and again once it is reopened;
 * the search waits for it. From then on its writes are indexed before
 * they return (ProjectIndexer).
 */
export class DirectorySearch implements CardSearch {
  private backend?: Promise<SearchStores>;
  // Counts the closes: work started before one leaves the indexers alone.
  private generation = 0;
  // The indexer of each checkout a search has covered.
  private readonly indexers = new Map<Checkout, ProjectIndexer>();
  // The stops of the indexers of checkouts that left, by prefix: a new
  // checkout of the prefix starts its work once they have ended.
  private readonly stopping = new Map<string, Promise<void>>();
  // Whether searches answer during a catch-up instead of waiting for it,
  // and renders are made in the background.
  private background = false;
  // Stops the midnight timer of background rendering.
  private stopMidnight?: () => void;
  // The start of the background catch-ups.
  private starting?: Promise<void>;

  /**
   * @param projects The directory's projects now, by prefix.
   * @param makeBackend Opens the backend and the render stores; called on
   *   first use, and again after close().
   */
  constructor(
    private readonly projects: () => ReadonlyMap<string, Checkout>,
    private readonly makeBackend: () => Promise<SearchStores>,
  ) {}

  /** Stops indexing writes and lets go of the backend; the next search opens it again. */
  async close() {
    const indexers = [...this.indexers.values()];
    this.generation++;
    this.backend = undefined;
    this.indexers.clear();
    this.stopMidnight?.();
    this.stopMidnight = undefined;
    await Promise.allSettled([
      ...indexers.map((indexer) => indexer.stop()),
      ...this.stopping.values(),
    ]);
  }

  private opened(): Promise<SearchStores> {
    this.backend ??= (async () => {
      const made = await unavailable(this.makeBackend);
      const search = guarded(made.search);
      await search.reconcile([...this.projects().keys()]);
      return { search, renders: guardedRenders(made.renders) };
    })().catch((error) => {
      this.backend = undefined;
      throw error;
    });
    return this.backend;
  }

  // The backend, with the projects that left forgotten; undefined when
  // the search was closed meanwhile.
  private async openedSince(
    generation: number,
  ): Promise<SearchStores | undefined> {
    const stores = await this.opened();
    if (generation !== this.generation) return undefined;
    this.forgetGone(stores.search);
    return stores;
  }

  // Stops the indexers of checkouts the directory no longer holds (gone,
  // or reopened), then drops the rows of projects that left.
  private forgetGone(backend: SearchBackend) {
    const held = new Set(this.projects().values());
    for (const [checkout, indexer] of this.indexers) {
      if (held.has(checkout)) continue;
      this.indexers.delete(checkout);
      const prefix = checkout.projectPrefix;
      const stopped = Promise.all([
        this.stopping.get(prefix),
        indexer.stop(),
      ]).then(() => backend.reconcile([...this.projects().keys()]));
      const settled = stopped.then(
        () => undefined,
        () => undefined,
      );
      this.stopping.set(prefix, settled);
      void settled.then(() => {
        if (this.stopping.get(prefix) === settled) this.stopping.delete(prefix);
      });
    }
  }

  // The checkout's indexer, which follows its writes from then on.
  private indexerOf(checkout: Checkout, stores: SearchStores) {
    let indexer = this.indexers.get(checkout);
    if (!indexer) {
      indexer = new ProjectIndexer(
        checkout,
        stores.search,
        stores.renders,
        this.stopping.get(checkout.projectPrefix),
      );
      this.indexers.set(checkout, indexer);
    }
    if (this.background) {
      indexer.renderInBackground();
      this.stopMidnight ??= onMidnight(() => {
        for (const each of this.indexers.values()) each.midnight();
      });
    }
    return indexer;
  }

  catchUpInBackground(): void {
    this.background = true;
    // Failures are logged where they happen; the next search tries again.
    this.starting = this.catchUpAll().catch(() => undefined);
  }

  async idle() {
    await this.starting;
    await Promise.all(
      [...this.indexers.values()].map((indexer) => indexer.idle()),
    );
  }

  private async catchUpAll() {
    const stores = await this.openedSince(this.generation);
    if (!stores) return;
    for (const checkout of this.projects().values())
      this.indexerOf(checkout, stores)
        .ready()
        .catch(() => undefined);
  }

  // The projects the caller may read, narrowed to `projects` when given.
  private scope(
    permitsFor: (prefix: string) => Permits,
    projects?: string[],
  ): Map<string, Checkout> {
    return new Map(
      [...this.projects()].filter(
        ([prefix]) =>
          (projects === undefined || projects.includes(prefix)) &&
          allows(permitsFor(prefix), { action: 'project.read' }),
      ),
    );
  }

  async query(
    request: SearchRequest,
    permitsFor: (prefix: string) => Permits,
  ): Promise<CardSearchResult> {
    const { projects, ...query } = parsed(() => parseSearchRequest(request));
    const scope = this.scope(permitsFor, projects);
    if (scope.size === 0) return { hits: [], total: 0, stale: false };
    const stores = await this.openedSince(this.generation);
    if (!stores) throw new SearchUnavailableError('Search was closed');
    // In the background, a project still catching up is searched as far
    // as it is indexed, and the result is stale; so is one whose
    // background pass is pending or running.
    let stale = false;
    const indexers = new Map<string, ProjectIndexer>();
    await Promise.all(
      [...scope].map(([prefix, checkout]) => {
        const indexer = this.indexerOf(checkout, stores);
        indexers.set(prefix, indexer);
        if (indexer.rendering) stale = true;
        const ready = indexer.ready();
        if (!this.background || indexer.caughtUp) return ready;
        stale = true;
        ready.catch(() => undefined);
      }),
    );
    const found = await stores.search.search({
      ...query,
      projects: [...scope.keys()],
    });
    const words = parseQuery(query.text, query.prefix);
    const hits: CardSearchHit[] = [];
    for (const id of found.hits) {
      const checkout = scope.get(id.project)!;
      const render = await indexers.get(id.project)!.store.get(id.key);
      const hit = await checkout.lock.read(() =>
        this.hitOf(checkout, id, words, render),
      );
      if (hit) hits.push(hit);
    }
    return { hits, total: found.total, stale };
  }

  async filters(
    request: SearchFiltersRequest,
    permitsFor: (prefix: string) => Permits,
  ): Promise<SearchFilterOptions> {
    const { projects, cardTypes } = parsed(() =>
      searchFiltersSchema.parse(request),
    );
    const scope = this.scope(permitsFor, projects);
    return filterOptions([...scope.values()], cardTypes);
  }

  // The hit as callers see it, from the card as the project holds it now;
  // undefined when the card is gone.
  private async hitOf(
    checkout: Checkout,
    { project, key }: SearchDocumentId,
    query: ParsedQuery,
    render: StoredRender | undefined,
  ): Promise<CardSearchHit | undefined> {
    if (!checkout.cardTree.has(key)) return undefined;
    const card = await cardDocument(
      checkout,
      checkout.cardTree.card(key),
      render,
    );
    const { document } = card;
    return {
      project,
      key,
      title: document.title,
      cardType: document.cardType,
      cardTypeLabel: card.cardTypeLabel,
      workflowState: document.workflowState,
      stateCategory: document.stateCategory,
      ...buildHit(query, key, document.title, partsOf(card)),
    };
  }
}
