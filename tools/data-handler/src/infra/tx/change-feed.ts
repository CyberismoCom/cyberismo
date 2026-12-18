// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import type { Change, ChangeEvent } from '@cyberismo/model';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import type { RWLock } from './rw-lock.js';
import type { TxRecord } from './tx-record.js';

/**
 * Receives the change events of a checkout. The write resolves once the
 * promise a listener returns has settled.
 */
export type ChangeListener = (event: ChangeEvent) => void | Promise<void>;

/** Records a settings change into the write running on `lock`, if any. */
export function recordSettingsChange(lock: RWLock) {
  const tx = lock.currentTx();
  if (tx) {
    tx.touched.settings = true;
  }
}

/** Whether the write recorded any change. */
export function changedAnything(tx: TxRecord): boolean {
  return tx.cause === 'rename' || changesOf(tx).length > 0;
}

// What a write changed, from what it recorded.
function changesOf({ touched }: TxRecord): Change[] {
  return [
    ...[...touched.cards.updated].map((key): Change => ({
      kind: 'card.updated',
      key,
    })),
    ...[...touched.cards.removed].map((key): Change => ({
      kind: 'card.removed',
      key,
    })),
    ...[...touched.resources].map((name): Change => ({
      kind: 'resource.changed',
      name,
    })),
    ...[...touched.modules].map((name): Change => ({
      kind: 'module.changed',
      name,
    })),
    ...(touched.settings ? [{ kind: 'settings.changed' } as const] : []),
  ];
}

/**
 * The change events of one checkout. A write's event is sealed inside its
 * lock, which numbers it, and published after the lock is released. The
 * write waits for the promises its listeners return.
 */
export class ChangeFeed {
  private readonly epoch = randomUUID();
  private revision = 0;
  private readonly listeners = new Set<ChangeListener>();
  private readonly logger = getChildLogger({ module: 'ChangeFeed' });

  /** Adds a listener; the returned function removes it. */
  public subscribe(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Numbers the write's event, for the project of prefix `project`, and puts
   * it on the record. A write that changed nothing gets none; a rename or a
   * failed write gets a reload.
   */
  public seal(tx: TxRecord, project: string) {
    if (!changedAnything(tx)) {
      return;
    }
    const changes: Change[] =
      (tx.cause ?? 'direct') === 'direct'
        ? changesOf(tx)
        : [{ kind: 'project.reloaded' }];
    tx.event = {
      project,
      workspace: 'main',
      epoch: this.epoch,
      revision: ++this.revision,
      ...(tx.commit && { commit: tx.commit }),
      actor: tx.actor,
      cause: tx.cause ?? 'direct',
      at: new Date().toISOString(),
      changes,
    };
  }

  /**
   * Gives the record's event, if it has one, to every listener, in the
   * order they subscribed. A listener's error is logged and swallowed.
   * @returns Settles once the promises the listeners returned have; never
   *   rejects.
   */
  public async publish(tx: TxRecord): Promise<void> {
    const event = tx.event;
    if (!event) {
      return;
    }
    const results = await Promise.allSettled(
      [...this.listeners].map((listener) => {
        try {
          return listener(event);
        } catch (error) {
          return Promise.reject(error);
        }
      }),
    );
    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.error({ error: result.reason }, 'Change listener failed');
      }
    }
  }
}
