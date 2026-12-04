// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import type {
  Change,
  ChangeCause,
  ChangeEvent,
  WorkspaceRef,
} from '@cyberismo/model';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import type { RWLock } from './rw-lock.js';
import type { TxRecord } from './tx-record.js';

/** Receives the change events of a checkout. */
export type ChangeListener = (event: ChangeEvent) => void;

/** Records a settings change into the write running on `lock`, if any. */
export function recordSettingsChange(lock: RWLock) {
  const tx = lock.currentTx();
  if (tx) {
    tx.touched.settings = true;
  }
}

// Causes whose event lists what the write recorded; any other is a reload.
const LISTED_CAUSES: ReadonlySet<ChangeCause> = new Set(['direct', 'merge']);

/** Whether the write recorded any change. A reload always changes. */
export function changedAnything(tx: TxRecord): boolean {
  return !LISTED_CAUSES.has(tx.cause ?? 'direct') || changesOf(tx).length > 0;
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
 * lock, which numbers it, and published after the lock is released.
 */
export class ChangeFeed {
  private readonly epoch = randomUUID();
  private revision = 0;
  private readonly listeners = new Set<ChangeListener>();
  private readonly logger = getChildLogger({ module: 'ChangeFeed' });

  /** @param workspace The workspace of the checkout: main or a changeset. */
  constructor(private readonly workspace: WorkspaceRef) {}

  /** Adds a listener; the returned function removes it. */
  public subscribe(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Numbers the write's event, for the project of prefix `project`, and puts
   * it on the record. A write that changed nothing gets none; a direct write
   * or a merge lists its changes, and any other cause gets a reload.
   */
  public seal(tx: TxRecord, project: string) {
    if (!changedAnything(tx)) {
      return;
    }
    const cause = tx.cause ?? 'direct';
    const changes: Change[] = LISTED_CAUSES.has(cause)
      ? changesOf(tx)
      : [{ kind: 'project.reloaded' }];
    tx.event = {
      project,
      // A copy per event, so that no listener can change another's.
      workspace:
        typeof this.workspace === 'string'
          ? this.workspace
          : { ...this.workspace },
      epoch: this.epoch,
      revision: ++this.revision,
      ...(tx.commit && { commit: tx.commit }),
      actor: tx.actor,
      cause,
      ...(tx.changeSet && { changeSet: tx.changeSet }),
      at: new Date().toISOString(),
      changes,
    };
  }

  /**
   * Gives the record's event, if it has one, to every listener. A listener's
   * error is logged and swallowed.
   */
  public publish(tx: TxRecord) {
    if (!tx.event) {
      return;
    }
    for (const listener of this.listeners) {
      try {
        listener(tx.event);
      } catch (error) {
        this.logger.error({ error }, 'Change listener failed');
      }
    }
  }
}
