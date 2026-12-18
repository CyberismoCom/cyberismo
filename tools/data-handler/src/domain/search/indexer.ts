// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ChangeEvent,
  SearchBackend,
  SearchDocument,
  SearchDocumentId,
} from '@cyberismo/model';

import { SearchUnavailableError } from '../../shared/exceptions/index.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import type { Checkout } from '../../state/checkout/checkout.js';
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
  // The prefix this checkout's rows are under, and their keys.
  private prefix: string;
  private readonly keys = new Set<string>();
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
    await this.queue;
  }

  // Indexes what the event changed. Resolves when the write should return;
  // never rejects.
  private onChange(event: ChangeEvent): Promise<void> {
    const keys = cardsOf(event);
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
      const mine = [...this.keys];
      this.prefix = prefix;
      this.keys.clear();
      await this.backend.remove(mine.map((key) => ({ project: old, key })));
    }
    const seen = await catchUp(this.checkout, this.backend);
    this.keys.clear();
    for (const key of seen) this.keys.add(key);
    this.retry.clear();
  }

  // Upserts the cards the project holds and removes the others, with those
  // whose indexing failed before.
  private async index(keys: string[]) {
    const cards = new Set([...this.retry, ...keys]);
    try {
      const upserted: SearchDocument[] = [];
      const removed: SearchDocumentId[] = [];
      await this.checkout.lock.read(async () => {
        const tree = this.checkout.cardTree;
        for (const key of cards) {
          if (tree.has(key))
            upserted.push(
              (await cardDocument(this.checkout, tree.card(key))).document,
            );
          else removed.push({ project: this.prefix, key });
        }
      });
      if (upserted.length > 0) await this.backend.upsert(upserted);
      if (removed.length > 0) await this.backend.remove(removed);
      for (const { key } of upserted) this.keys.add(key);
      for (const { key } of removed) this.keys.delete(key);
      this.retry.clear();
    } catch (error) {
      for (const key of cards) this.retry.add(key);
      throw error;
    }
  }
}

// Logs a failure once: the search backend's own failures are logged where
// they become SearchUnavailableError.
function logFailure(error: unknown, project: string, message: string) {
  if (!(error instanceof SearchUnavailableError))
    logger.error({ error, project }, message);
}
