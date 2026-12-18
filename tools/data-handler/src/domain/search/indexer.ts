// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ChangeEvent,
  SearchBackend,
  SearchDocument,
  SearchDocumentId,
} from '@cyberismo/model';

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
 * one queue, in order: the first catch-up, then each write's cards as the
 * write's event names them, so a write is indexed before it returns. A
 * write made before the first catch-up has ended does not wait: its cards
 * are indexed after the catch-up. An event that changes
 * anything but cards (a resource, a module, the settings, a reload or a
 * rename) catches the whole project up. Indexing a write never fails it:
 * its cards keep their previous rows, and are indexed again with the
 * project's next write, or by the catch-up of the next start.
 */
export class ProjectIndexer {
  private queue: Promise<void> = Promise.resolve();
  // Whether the index holds the project's cards, but for `retry`.
  private current = false;
  // The prefix the project's rows are under.
  private prefix: string;
  // Cards whose indexing failed.
  private readonly retry = new Set<string>();

  constructor(
    private readonly checkout: Checkout,
    private readonly backend: SearchBackend,
  ) {
    this.prefix = checkout.projectPrefix;
    checkout.changeFeed.setAwaited((event) => this.onChange(event));
  }

  /** Whether the first catch-up has ended, and the last one did not fail. */
  get caughtUp(): boolean {
    return this.current;
  }

  /**
   * Resolves once the index holds the project's cards and every queued
   * write is indexed.
   * @throws when the catch-up fails; the next call tries again.
   */
  ready(): Promise<void> {
    return this.current
      ? this.queue
      : this.enqueue(() => (this.current ? Promise.resolve() : this.catchUp()));
  }

  /** Stops following the checkout's writes, once queued work has ended. */
  async stop() {
    this.checkout.changeFeed.setAwaited(undefined);
    await this.queue;
  }

  // Indexes what the event changed; never rejects. Before the project has
  // caught up, the write does not wait: the work is queued behind the
  // catch-up, and searches meanwhile say they are stale or wait for it.
  private onChange(event: ChangeEvent): Promise<void> {
    const keys = cardsOf(event);
    const indexed = this.enqueue(() =>
      keys && this.current ? this.index(keys) : this.catchUp(),
    ).catch((error) =>
      logger.error(
        { error, project: this.checkout.projectPrefix },
        'Indexing a write failed',
      ),
    );
    return this.current ? indexed : Promise.resolve();
  }

  private enqueue(job: () => Promise<void>): Promise<void> {
    const run = this.queue.then(job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async catchUp() {
    try {
      const prefix = this.checkout.projectPrefix;
      if (prefix !== this.prefix) {
        // A rename: the rows under the old prefix go, and catch-up adds
        // them under the new one.
        const known = await this.backend.knownHashes(this.prefix);
        await this.backend.remove(
          [...known.keys()].map((key) => ({ project: this.prefix, key })),
        );
        this.prefix = prefix;
      }
      await catchUp(this.checkout, this.backend);
      this.retry.clear();
      this.current = true;
    } catch (error) {
      this.current = false;
      throw error;
    }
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
      this.retry.clear();
    } catch (error) {
      for (const key of cards) this.retry.add(key);
      throw error;
    }
  }
}
