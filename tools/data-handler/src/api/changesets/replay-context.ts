// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { AsyncLocalStorage } from 'node:async_hooks';

import type { KeyTapeEntry, RecordedOp } from '@cyberismo/model';

/** One op that a rebuild makes again, and what the replay of it did. */
export interface ReplayedOp {
  /** The op as it was recorded before. */
  original: RecordedOp;
  /** The op as the replay recorded it; set once the call has run. */
  replayed?: RecordedOp;
  /** Card keys that the key tape had none for, and so were made new. */
  fresh: string[];
  /** Keys of the key tape that no allocation took. */
  unused: KeyTapeEntry[];
}

interface Replay {
  /** Id of the step being made again. */
  stepId: string;
  op: ReplayedOp;
}

const context = new AsyncLocalStorage<Replay>();

/**
 * The op that a rebuild is making again in this async context. The recorder
 * reads it: it gives the op its original id and plays the op's key tape,
 * gives the write the id of the original step, and leaves what the replay
 * did on the context.
 */
export const ReplayContext = {
  /**
   * Runs `fn`, the public write call of an op, as the replay of that op.
   * @param stepId Id of the step the op is in.
   * @param op The op, and where its replay is left.
   * @param fn The call.
   */
  run<T>(stepId: string, op: ReplayedOp, fn: () => Promise<T>): Promise<T> {
    return context.run({ stepId, op }, fn);
  },

  /** The op being made again here, if any. */
  current(): Replay | undefined {
    return context.getStore();
  },
};
