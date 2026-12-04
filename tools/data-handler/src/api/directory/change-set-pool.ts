// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Checkout } from '../../state/checkout/checkout.js';
import { WorkspaceDisposedError } from '../../shared/exceptions/index.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';

/** How many changeset checkouts a pool keeps open, and for how long. */
export interface ChangeSetPoolOptions {
  /** How many to keep open; one in use stays open beyond it. */
  maxOpen: number;
  /**
   * How long a checkout counts as in use after it was handed out, in
   * milliseconds; 10 seconds by default.
   */
  graceMs?: number;
  /**
   * How long a checkout that nothing uses stays open, in milliseconds; 15
   * minutes by default.
   */
  idleMs?: number;
}

const GRACE_MS = 10_000;
const IDLE_MS = 15 * 60_000;
// Unused checkouts are looked for this often, or at the idle time if it is
// shorter.
const SWEEP_MS = 60_000;

interface Entry {
  checkout: Checkout;
  lastHandedOut: number;
}

/**
 * The open checkouts of changesets, for one directory: the limit is per
 * server, whichever project they are of. A checkout is opened once however
 * many ask for it at the same time, since two checkouts of one worktree
 * would have two locks. Checkouts beyond the limit, and those left unused,
 * are closed when nothing uses them; their worktrees stay.
 */
export class ChangeSetPool {
  // Least recently handed out first
  private readonly entries = new Map<string, Entry>();
  private readonly opening = new Map<string, Promise<Checkout>>();
  // Keys that a close holds, with what refuses them meanwhile
  private readonly closing = new Map<string, () => Error>();
  private readonly closedListeners = new Set<(key: string) => void>();
  private timer?: ReturnType<typeof setInterval>;
  private disposed = false;
  private readonly graceMs: number;
  private readonly idleMs: number;
  private readonly logger = getChildLogger({ module: 'ChangeSetPool' });

  constructor(private readonly options: ChangeSetPoolOptions) {
    this.graceMs = options.graceMs ?? GRACE_MS;
    this.idleMs = options.idleMs ?? IDLE_MS;
  }

  /**
   * The open checkout under `key`, opened with `open` if there is none.
   * @param key `<commonDir>#<pathInRepo>#<id>`.
   * @param open Opens the checkout.
   * @throws WorkspaceDisposedError once the pool is disposed.
   */
  public async acquire(
    key: string,
    open: () => Promise<Checkout>,
  ): Promise<Checkout> {
    if (this.disposed) {
      throw new WorkspaceDisposedError('The changesets have been closed');
    }
    const refusal = this.closing.get(key);
    if (refusal) {
      throw refusal();
    }
    const entry = this.entries.get(key);
    if (entry && !entry.checkout.disposed) {
      this.handOut(key, entry.checkout);
      return entry.checkout;
    }
    let opening = this.opening.get(key);
    if (!opening) {
      opening = open()
        .then((checkout) => {
          this.handOut(key, checkout);
          this.startSweeping();
          return checkout;
        })
        .finally(() => this.opening.delete(key));
      this.opening.set(key, opening);
      const opened = await opening;
      await this.trim();
      return opened;
    }
    return opening;
  }

  /**
   * The open checkout under `key`, without handing it out.
   * @returns undefined when it is not open.
   */
  public peek(key: string): Checkout | undefined {
    return this.entries.get(key)?.checkout;
  }

  /**
   * Runs `fn` while the checkout under `key` is handed out to no one:
   * `acquire` of the key throws what `refusal` makes. An open of the key
   * that is under way ends first, so whoever asked for it before has it,
   * and `fn` sees it.
   * @param fn Gets the checkout under `key`; undefined when it is not open.
   * @throws what `refusal` makes, if a close holds the key already.
   */
  public async whileClosing<T>(
    key: string,
    refusal: () => Error,
    fn: (checkout: Checkout | undefined) => Promise<T>,
  ): Promise<T> {
    const held = this.closing.get(key);
    if (held) {
      throw held();
    }
    this.closing.set(key, refusal);
    try {
      await this.opening.get(key)?.catch(() => undefined);
      return await fn(this.peek(key));
    } finally {
      this.closing.delete(key);
    }
  }

  /**
   * Closes the checkout under `key`, once its reads and writes have ended.
   * Does nothing when it is not open.
   */
  public async evict(key: string): Promise<void> {
    await this.opening.get(key)?.catch(() => undefined);
    const entry = this.entries.get(key);
    if (!entry) {
      return;
    }
    this.entries.delete(key);
    await entry.checkout.dispose();
    this.stopSweepingIfEmpty();
    for (const listener of this.closedListeners) {
      try {
        listener(key);
      } catch (error) {
        this.logger.error({ error, key }, 'Closed listener failed');
      }
    }
  }

  /**
   * Closes the checkouts of every changeset of one project.
   * @param projectKey `<commonDir>#<pathInRepo>`.
   */
  public async evictProject(projectKey: string): Promise<void> {
    await this.evictWhere((key) => key.startsWith(`${projectKey}#`));
  }

  /**
   * Closes every checkout, once its reads and writes have ended, and those
   * still opening once they have opened. Opens none from then on.
   */
  public async dispose(): Promise<void> {
    this.disposed = true;
    await this.evictWhere(() => true);
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * Calls `listener` with the key of each checkout the pool closes.
   * @returns a function that removes the listener.
   */
  public onClosed(listener: (key: string) => void): () => void {
    this.closedListeners.add(listener);
    return () => this.closedListeners.delete(listener);
  }

  // Closes the checkouts left unused for longer than the idle time, and
  // those beyond the limit that nothing uses. Runs every minute while a
  // checkout is open.
  // Closes the checkouts open or opening under the keys that `match`
  private async evictWhere(match: (key: string) => boolean): Promise<void> {
    const keys = [...this.entries.keys(), ...this.opening.keys()];
    for (const key of new Set(keys.filter(match))) {
      await this.evict(key);
    }
  }

  private async closeIdle(): Promise<void> {
    for (const [key, entry] of [...this.entries]) {
      if (
        Date.now() - entry.lastHandedOut > this.idleMs &&
        this.unused(entry.checkout, entry.lastHandedOut, 0)
      ) {
        await this.evict(key);
      }
    }
    await this.trim();
  }

  // Most recently handed out last.
  private handOut(key: string, checkout: Checkout) {
    this.entries.delete(key);
    this.entries.set(key, { checkout, lastHandedOut: Date.now() });
  }

  // Whether nothing uses a checkout: no read or write runs or waits on it,
  // nothing holds its changeset, and it was not handed out a moment ago.
  private unused(checkout: Checkout, lastHandedOut: number, graceMs: number) {
    const binding = checkout.changeSet;
    return (
      checkout.lock.isIdle() &&
      Date.now() - lastHandedOut > graceMs &&
      !binding?.gate &&
      !binding?.rebuilding
    );
  }

  // Closes the least recently handed out checkouts beyond the limit, of
  // those that nothing uses.
  private async trim() {
    for (const [key, entry] of [...this.entries]) {
      if (this.entries.size <= this.options.maxOpen) {
        return;
      }
      if (this.unused(entry.checkout, entry.lastHandedOut, this.graceMs)) {
        await this.evict(key);
      }
    }
  }

  private startSweeping() {
    if (this.timer || this.disposed) {
      return;
    }
    this.timer = setInterval(
      () => {
        this.closeIdle().catch((error: unknown) =>
          this.logger.error({ error }, 'Closing unused changesets failed'),
        );
      },
      Math.min(SWEEP_MS, this.idleMs),
    );
    this.timer.unref();
  }

  private stopSweepingIfEmpty() {
    if (this.entries.size === 0 && this.opening.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
