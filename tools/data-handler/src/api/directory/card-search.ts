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
  catchUp,
  cardDocument,
  filterOptions,
  type CardDocument,
} from '../../domain/search/index.js';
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
 * cards the first time a search covers it, and again once it is reopened
 * or renamed; the search waits for it. Later writes reach the index when
 * the project next catches up.
 */
export class DirectorySearch implements CardSearch {
  private backend?: Promise<SearchBackend>;
  // The latest catch-up of each project, with the checkout it was made
  // from; the catch-ups of one prefix run one after another.
  private readonly caughtUp = new Map<
    string,
    { checkout: Checkout; done: Promise<void> }
  >();

  /**
   * @param projects The directory's projects now, by prefix.
   * @param makeBackend Opens the backend; called on first use, and again
   *   after close().
   */
  constructor(
    private readonly projects: () => ReadonlyMap<string, Checkout>,
    private readonly makeBackend: () => Promise<SearchBackend>,
  ) {}

  /** Lets go of the backend; the next search opens it again. */
  async close() {
    const pending = [...this.caughtUp.values()].map(({ done }) => done);
    this.backend = undefined;
    this.caughtUp.clear();
    await Promise.allSettled(pending);
  }

  private opened(): Promise<SearchBackend> {
    this.backend ??= (async () => {
      const backend = guarded(await unavailable(this.makeBackend));
      await backend.reconcile([...this.projects().keys()]);
      return backend;
    })().catch((error) => {
      this.backend = undefined;
      throw error;
    });
    return this.backend;
  }

  // Drops what the index holds of projects that have left the directory,
  // once their catch-ups have ended.
  private async forgetGone(backend: SearchBackend) {
    const projects = this.projects();
    const gone = [...this.caughtUp].filter(([prefix]) => !projects.has(prefix));
    if (gone.length === 0) return;
    for (const [prefix] of gone) this.caughtUp.delete(prefix);
    await Promise.allSettled(gone.map(([, { done }]) => done));
    await backend.reconcile([...this.projects().keys()]);
  }

  // The project caught up from this checkout, once, after any earlier
  // catch-up of the prefix; a failed catch-up is tried again.
  private ready(
    prefix: string,
    checkout: Checkout,
    backend: SearchBackend,
  ): Promise<void> {
    const known = this.caughtUp.get(prefix);
    if (known?.checkout === checkout) return known.done;
    const done = (known?.done ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => catchUp(checkout, backend));
    this.caughtUp.set(prefix, { checkout, done });
    done.catch(() => {
      if (this.caughtUp.get(prefix)?.done === done)
        this.caughtUp.delete(prefix);
    });
    return done;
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
    const backend = await this.opened();
    await this.forgetGone(backend);
    await Promise.all(
      [...scope].map(([prefix, checkout]) =>
        this.ready(prefix, checkout, backend),
      ),
    );
    const found = await backend.search({
      ...query,
      projects: [...scope.keys()],
    });
    const words = parseQuery(query.text, query.prefix);
    const hits: CardSearchHit[] = [];
    for (const id of found.hits) {
      const checkout = scope.get(id.project)!;
      const hit = await checkout.lock.read(() =>
        this.hitOf(checkout, id, words),
      );
      if (hit) hits.push(hit);
    }
    return { hits, total: found.total, stale: false };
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
  ): Promise<CardSearchHit | undefined> {
    if (!checkout.cardTree.has(key)) return undefined;
    const card = await cardDocument(checkout, checkout.cardTree.card(key));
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
