// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ChangeEvent,
  SearchBackend,
  SearchDocument,
  SearchDocumentId,
} from '@cyberismo/model';

import type {
  RenderStore,
  RenderStoreFactory,
  StoredRender,
} from '../../infra/render/render-store.js';
import { SearchUnavailableError } from '../../shared/exceptions/index.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import { BackgroundRenders } from './background.js';
import { catchUp } from './catch-up.js';
import { cardDocument } from './documents.js';

const logger = getChildLogger({ module: 'search' });

// The cards an event names, or undefined when it changed anything else, whose
// effect on the documents is unclear.
function cardsOf(event: ChangeEvent): string[] | undefined {
  const keys: string[] = [];
  for (const change of event.changes) {
    if (change.kind !== 'card.updated' && change.kind !== 'card.removed')
      return undefined;
    keys.push(change.key);
  }
  return keys;
}

/**
 * Keeps the index of one opened checkout up to its cards. Its work runs on
 * one queue, in order.
 *
 * - A write that changes only cards waits until they are indexed, once the
 *   project has caught up; until then its cards are indexed after the
 *   catch-up and the write does not wait.
 * - Any other change (a resource, a module, the settings, a reload or a
 *   rename) catches the whole project up in the background; the write does
 *   not wait, and the project is not caught up until it ends.
 * - Callers share one pending catch-up, so failures do not pile up scans.
 * - Indexing a write never fails it: its cards keep their previous rows,
 *   and are indexed again with the project's next write, or by the next
 *   catch-up.
 * - A card's document takes its rendered text, calculated values and
 *   calculated links from its stored render. Once renderInBackground() is
 *   called, the background pass (BackgroundRenders) makes them again after
 *   every change; its results are indexed on the queue too.
 */
export class ProjectIndexer {
  private queue: Promise<void>;
  // Catch-ups asked for, and the last one that ended well; the project is
  // caught up when they are equal.
  private wanted = 0;
  private reached = -1;
  // The catch-up queued and not started yet, which callers share, and the
  // one running, with the catch-up request it covers.
  private pending?: Promise<void>;
  private running?: { target: number; done: Promise<void> };
  // The prefix this checkout's rows are under, and their hashes by key.
  private prefix: string;
  private readonly hashes = new Map<string, string>();
  private background?: BackgroundRenders;
  // Cards whose indexing failed.
  private readonly retry = new Set<string>();
  private readonly unsubscribe: () => void;

  /**
   * @param after Work that must end before this indexer's starts, such as
   *   the stop of the indexer of the checkout this one replaces.
   */
  constructor(
    private readonly checkout: Checkout,
    private readonly backend: SearchBackend,
    private readonly renders: RenderStoreFactory,
    after: Promise<void> = Promise.resolve(),
  ) {
    this.queue = after;
    this.prefix = checkout.projectPrefix;
    this.unsubscribe = checkout.changeFeed.subscribe((event) =>
      this.onChange(event),
    );
  }

  /** Whether the index holds the project's cards: the last catch-up asked for ended well. */
  get caughtUp(): boolean {
    return this.reached === this.wanted;
  }

  /** Whether a background pass is pending or running. */
  get rendering(): boolean {
    return this.background?.stale ?? false;
  }

  /** The stored renders of the project's cards. */
  get store(): RenderStore {
    return this.renders({
      path: this.checkout.basePath,
      prefix: this.prefix,
    });
  }

  /** Starts the background pass, and runs it again after every change. */
  renderInBackground() {
    if (this.background) return;
    this.background = new BackgroundRenders(
      this.checkout,
      () => this.store,
      (key, render, current) =>
        this.enqueue(() => this.applyRender(key, render, current)),
    );
    this.background.changed();
  }

  /** Marks every render and calculated value stale: the date has changed. */
  midnight() {
    this.background?.changed();
  }

  /** Resolves once no indexing, catch-up or background pass is left to do. */
  async idle() {
    do {
      await this.background?.idle();
      await this.queue;
    } while (this.background?.stale);
  }

  /**
   * Resolves once the index holds the project's cards and every queued
   * write is indexed.
   * @throws when the catch-up fails; the next call tries again.
   */
  ready(): Promise<void> {
    return this.caughtUp ? this.queue : this.catchUpShared();
  }

  /** Stops following the checkout's writes, once queued work has ended. */
  async stop() {
    this.unsubscribe();
    await this.background?.stop();
    await this.queue;
  }

  // Indexes what the event changed. Resolves when the write should return;
  // never rejects.
  private onChange(event: ChangeEvent): Promise<void> {
    const keys = cardsOf(event);
    this.background?.changed(keys);
    if (!keys) {
      this.wanted++;
      this.catchUpShared().catch(() => undefined);
      return Promise.resolve();
    }
    const wait = this.caughtUp;
    const indexed = this.enqueue(() => this.index(keys)).catch((error) =>
      logFailure(error, this.checkout.projectPrefix, 'Indexing a write failed'),
    );
    return wait ? indexed : Promise.resolve();
  }

  private enqueue(job: () => Promise<void>): Promise<void> {
    const run = this.queue.then(job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  // A catch-up that covers every change asked for so far: the queued one,
  // or the running one when nothing was asked for since it started.
  private catchUpShared(): Promise<void> {
    if (this.pending) return this.pending;
    if (this.running && this.running.target >= this.wanted)
      return this.running.done;
    const run = this.enqueue(async () => {
      this.pending = undefined;
      const target = this.wanted;
      this.running = { target, done: run };
      try {
        await this.catchUp();
      } catch (error) {
        logFailure(error, this.checkout.projectPrefix, 'Catching up failed');
        throw error;
      } finally {
        this.running = undefined;
      }
      this.reached = Math.max(this.reached, target);
    });
    this.pending = run;
    return run;
  }

  private async catchUp() {
    const prefix = this.checkout.projectPrefix;
    if (prefix !== this.prefix) {
      // A rename: this checkout's rows under the old prefix go, and
      // catch-up adds them under the new one. Rows another project wrote
      // under the old prefix stay.
      const old = this.prefix;
      const oldStore = this.store;
      const mine = [...this.hashes.keys()];
      this.prefix = prefix;
      this.hashes.clear();
      await this.backend.remove(mine.map((key) => ({ project: old, key })));
      await oldStore.clear();
    }
    const seen = await catchUp(this.checkout, this.backend, this.store);
    this.hashes.clear();
    for (const [key, hash] of seen) this.hashes.set(key, hash);
    this.retry.clear();
  }

  // Upserts the cards the project holds and removes the others, with those
  // whose indexing failed before.
  private async index(keys: string[]) {
    const cards = new Set([...this.retry, ...keys]);
    try {
      const upserted: SearchDocument[] = [];
      const removed: SearchDocumentId[] = [];
      const store = this.store;
      const renders = new Map<string, StoredRender | undefined>();
      for (const key of cards) renders.set(key, await store.get(key));
      await this.checkout.lock.read(async () => {
        const tree = this.checkout.cardTree;
        for (const key of cards) {
          if (tree.has(key))
            upserted.push(
              (
                await cardDocument(
                  this.checkout,
                  tree.card(key),
                  renders.get(key),
                )
              ).document,
            );
          else removed.push({ project: this.prefix, key });
        }
      });
      if (upserted.length > 0) await this.backend.upsert(upserted);
      if (removed.length > 0) {
        await this.backend.remove(removed);
        await store.remove(removed.map(({ key }) => key));
      }
      for (const { key, hash } of upserted) this.hashes.set(key, hash);
      for (const { key } of removed) this.hashes.delete(key);
      this.retry.clear();
    } catch (error) {
      for (const key of cards) this.retry.add(key);
      throw error;
    }
  }

  // Stores what the background pass made of a card and indexes the card
  // with it, unless the card was written since or is gone.
  private async applyRender(
    key: string,
    render: StoredRender,
    current: () => boolean,
  ) {
    if (!current()) return;
    const document = await this.checkout.lock.read(async () =>
      this.checkout.cardTree.has(key)
        ? (
            await cardDocument(
              this.checkout,
              this.checkout.cardTree.card(key),
              render,
            )
          ).document
        : undefined,
    );
    if (!document) return;
    await this.store.put(key, render);
    if (this.hashes.get(key) === document.hash) return;
    await this.backend.upsert([document]);
    this.hashes.set(key, document.hash);
  }
}

// Logs a failure once: the search backend's own failures are logged where
// they become SearchUnavailableError.
function logFailure(error: unknown, project: string, message: string) {
  if (!(error instanceof SearchUnavailableError))
    logger.error({ error, project }, message);
}
