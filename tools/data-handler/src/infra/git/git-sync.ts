// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { sleep } from '../../shared/utils/common-utils.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import { GitManager } from './git-manager.js';

const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 5000;

/**
 * Pushes autocommitted changes to the project's remote. One per project, so no
 * state is keyed.
 *
 * Scheduling, plus the one precondition that is a normal state rather than a
 * failure: no remote. Everything else is left to git, and a push that keeps
 * failing is retried a bounded number of times and then logged.
 *
 * Push only. Pulling is not the mirror image: a divergent remote is left for a
 * person to resolve rather than merged, since a merge could land under someone
 * mid-edit.
 *
 * A branch named in the options is pushed by name, in place of what it was
 * on the remote when it was last pushed: a changeset's branch, which an
 * update rewrites. A push that failed is then made by the next one, also
 * after a rewrite; a branch that someone else pushed to is not replaced.
 */
export class GitSync {
  private running = false;
  private requestedAgain = false;
  private readonly logger = getChildLogger({ module: 'GitSync' });

  constructor(
    private readonly git: GitManager,
    private readonly options: { retryDelayMs?: number; branch?: string } = {},
  ) {}

  async push(): Promise<void> {
    if (this.running) {
      this.requestedAgain = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.requestedAgain = false;
        await this.pushWithRetries();
      } while (this.requestedAgain);
    } finally {
      this.running = false;
    }
  }

  private async pushWithRetries(): Promise<void> {
    if (!(await this.git.getRemoteUrl(GitManager.DEFAULT_REMOTE))) {
      this.logger.debug('No remote configured; not pushing');
      return;
    }

    for (let attempt = 0; ; attempt += 1) {
      try {
        const remote = GitManager.DEFAULT_REMOTE;
        const { branch } = this.options;
        await (branch
          ? this.git.pushBranch(branch, { remote, forceWithLease: true })
          : this.git.push({ remote }));
        return;
      } catch (error) {
        const err = error instanceof Error ? error.message : String(error);
        if (attempt >= MAX_RETRIES) {
          this.logger.error({ err }, 'Push failed');
          return;
        }
        this.logger.debug(
          { attempt: attempt + 1, err },
          'Push failed; retrying',
        );
        // Unref'd: a pending backoff must not hold the CLI open, since the
        // caller fires this off with `void` and never awaits it.
        await sleep(
          (this.options.retryDelayMs ?? RETRY_DELAY_MS) * (attempt + 1),
          {
            unref: true,
          },
        );
      }
    }
  }
}
