// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ActorRef,
  ChangeCause,
  ChangeEvent,
  CommitIdentity,
  RecordedOp,
} from '@cyberismo/model';
import { localTimeZone } from '../../shared/utils/clock.js';

/** Actor of writes that no user started. */
export const SYSTEM_ACTOR: ActorRef = {
  kind: 'system',
  id: 'cyberismo',
  name: 'Cyberismo Bot',
};

/** Who an outermost write is done for. */
export interface WriteFrame {
  actor: ActorRef;
  /** Git author; unset lets git resolve it (env, config, then the Bot). */
  identity?: CommitIdentity;
  /** Token that admits the write past a gate that refuses other writes. */
  pass?: symbol;
  /**
   * Called once the write has the lock, after the lock's own admission and
   * before the write has its record; throwing refuses the write, and no
   * hook runs. It must not take the lock. A write nested in another runs
   * it first thing, inside the other's record.
   */
  check?: () => Promise<void>;
}

/** Frame of writes that no user started. */
export const SYSTEM_FRAME: WriteFrame = { actor: SYSTEM_ACTOR };

/** Git trailer keys that record who acted. */
export const COMMIT_TRAILERS = {
  agent: 'Cyberismo-Agent',
} as const;

/** What the outermost write did and on whose behalf. */
export interface TxRecord {
  actor: ActorRef;
  /** Git author; unset lets git resolve it (env, config, then the Bot). */
  identity?: CommitIdentity;
  message?: string;
  /** Time of the write; every time the write stamps into the project. */
  at: Date;
  /** IANA time zone of the write, in which @today gives its date. */
  timeZone: string;
  cause?: ChangeCause;
  touched: {
    cards: { updated: Set<string>; removed: Set<string> };
    resources: Set<string>;
    modules: Set<string>;
    settings: boolean;
  };
  /** Ops that the public write calls of this write recorded, in call order. */
  ops: RecordedOp[];
  /** Id of the step that this write makes again, kept from the original. */
  stepId?: string;
  /**
   * Cards changed by the op being recorded, while one is: kept as
   * `touched.cards` is, but for that op alone.
   */
  opCards?: { updated: Set<string>; removed: Set<string> };
  /** Full SHA of the write's commit, if it made one. */
  commit?: string;
  /** Commit to move the checked-out branch back to if the write fails. */
  restoreTo?: string;
  /** Set when the write failed and its branch could not be moved back. */
  restoreFailed?: boolean;
  /** Id of the changeset that a merge brought in. */
  changeSet?: string;
  /** Event to publish once the lock is released. */
  event?: ChangeEvent;
}

/**
 * Creates the record of a new outermost write.
 * @param frame Who the write is done for.
 * @param message Commit message, if one is known yet.
 * @param at Time of the write, if not now, e.g. for a write made again.
 * @param timeZone Time zone of the write, if not the process's.
 */
export function createTxRecord(
  frame: WriteFrame,
  message?: string,
  at?: Date,
  timeZone?: string,
): TxRecord {
  return {
    actor: frame.actor,
    identity: frame.identity,
    message,
    at: new Date(at ?? Date.now()),
    timeZone: timeZone ?? localTimeZone(),
    ops: [],
    touched: {
      cards: { updated: new Set(), removed: new Set() },
      resources: new Set(),
      modules: new Set(),
      settings: false,
    },
  };
}

/**
 * Git trailers that record the agent of a commit, if the actor has one.
 * @param actor Who acted.
 */
export function commitTrailers(actor: ActorRef): Record<string, string> {
  const trailers: Record<string, string> = {};
  if (actor.agent?.name) {
    trailers[COMMIT_TRAILERS.agent] = actor.agent.name;
  }
  return trailers;
}
