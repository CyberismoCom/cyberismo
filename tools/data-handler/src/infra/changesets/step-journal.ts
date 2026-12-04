// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { writeJsonFile } from 'write-json-file';

import type { Step } from '@cyberismo/model';
import { readJsonFileIfExists } from '../../shared/utils/json.js';
import { type GitHistory, isObjectId } from '../git/git-history.js';

/** A step whose commit has not been made yet. */
export type PendingStep = Omit<Step, 'commit'>;

const PENDING = 'pending.json';
const STEPS = 'steps';

// A step file is named by a full commit SHA and nothing else.
function assertCommit(sha: string) {
  if (!isObjectId(sha)) {
    throw new Error(`Not a full commit SHA: '${sha}'`);
  }
}

/**
 * The step files of one changeset. A write that recorded ops saves its step
 * as pending before its commit, then files it under the commit's SHA. Step
 * files are written once and never changed.
 *
 * Only the write hooks of the changeset's checkout use the journal, under
 * its lock, so a file never has two writers.
 */
export class StepJournal {
  /**
   * @param dir Folder of the changeset in the store.
   */
  constructor(public readonly dir: string) {}

  private get pendingPath(): string {
    return join(this.dir, PENDING);
  }

  private stepPath(sha: string): string {
    assertCommit(sha);
    return join(this.dir, STEPS, `${sha}.json`);
  }

  /**
   * Saves the step of the write in flight, before its commit. It holds the
   * whole step, so a step whose commit lands but whose file is never
   * written can be adopted.
   * @param step The step, without its commit.
   */
  public async prepare(step: PendingStep): Promise<void> {
    await writeJsonFile(this.pendingPath, step, { indent: 2 });
  }

  /** The step of the write in flight, if one is saved. */
  public async pending(): Promise<PendingStep | undefined> {
    return readJsonFileIfExists<PendingStep>(this.pendingPath);
  }

  /**
   * Files the pending step under the commit the write made, then drops the
   * pending step.
   * @param sha Full SHA of the write's commit.
   * @throws if no step is pending.
   */
  public async commit(sha: string): Promise<void> {
    const pending = await this.pending();
    if (!pending) {
      throw new Error('No pending step to file');
    }
    await writeJsonFile(
      this.stepPath(sha),
      { ...pending, commit: sha },
      { indent: 2 },
    );
    await this.abort();
  }

  /** Drops the pending step, if there is one. */
  public async abort(): Promise<void> {
    await rm(this.pendingPath, { force: true });
  }

  /**
   * The step filed under a commit.
   * @param sha Full SHA of the commit.
   * @returns the step; undefined when the commit has none.
   */
  public async step(sha: string): Promise<Step | undefined> {
    return readJsonFileIfExists<Step>(this.stepPath(sha));
  }

  /** The SHAs of the commits that have a step file, sorted. */
  public async commits(): Promise<string[]> {
    let names: string[];
    try {
      names = await readdir(join(this.dir, STEPS));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw error;
    }
    return names
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -'.json'.length))
      .filter(isObjectId)
      .sort();
  }

  /**
   * Removes the step files of the commits not in `keep`: those of a branch
   * history that a rebuild replaced, or of a rebuild that stopped.
   * @param keep Full SHAs of the commits whose step files stay.
   * @returns the SHAs whose step files were removed, sorted.
   */
  public async prune(keep: Iterable<string>): Promise<string[]> {
    const kept = new Set(keep);
    const removed = (await this.commits()).filter((sha) => !kept.has(sha));
    for (const sha of removed) {
      await rm(this.stepPath(sha), { force: true });
    }
    return removed;
  }

  /**
   * Settles a pending step that a stopped write left. When the commit of
   * the step landed, the step is filed under it, unless that commit has a
   * step file already. A step whose parent is still HEAD is kept: its
   * write may be under way in another process, and the next write here
   * replaces it anyway. Otherwise the pending step is dropped.
   *
   * The landed commit is HEAD, and only a HEAD that the write made: its
   * first parent is the step's parent and its author date is the step's
   * time, which git keeps in whole seconds. A commit made by hand over the
   * files the write left is not the write's.
   * @param head HEAD of the checkout: its full SHA, its first parent, if it
   *   has one, and its author date.
   * @returns whether a step was filed.
   */
  public async adopt(head: {
    commit: string;
    parent?: string;
    date: string;
  }): Promise<boolean> {
    const pending = await this.pending();
    if (!pending || pending.parent === head.commit) {
      return false;
    }
    const seconds = (date: string) => Math.floor(Date.parse(date) / 1000);
    let adopted = false;
    if (
      head.parent !== undefined &&
      pending.parent === head.parent &&
      seconds(pending.at) === seconds(head.date) &&
      !(await this.step(head.commit))
    ) {
      await writeJsonFile(
        this.stepPath(head.commit),
        { ...pending, commit: head.commit },
        { indent: 2 },
      );
      adopted = true;
    }
    await this.abort();
    return adopted;
  }

  /**
   * Settles a pending step that a stopped write left, against the HEAD of
   * the checkout that made it (see adopt).
   * @param history History of the checkout.
   * @returns whether a step was filed.
   */
  public async adoptPending(history: GitHistory): Promise<boolean> {
    if (!(await this.pending())) {
      return false;
    }
    const commit = await history.headCommit();
    const { parent, date } = await history.parentAndDate(commit);
    return this.adopt({ commit, parent, date });
  }
}
