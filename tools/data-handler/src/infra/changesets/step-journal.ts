// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { Step } from '@cyberismo/model';
import { readJson, removeFile, writeJsonAtomic } from './json-files.js';

/** A step whose commit has not been made yet. */
export type PendingStep = Omit<Step, 'commit'>;

// A full commit SHA (SHA-1 or SHA-256), the only thing a step file is named by.
const COMMIT_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const PENDING = 'pending.json';
const STEPS = 'steps';

function assertCommit(sha: string) {
  if (!COMMIT_SHA.test(sha)) {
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
    await writeJsonAtomic(this.pendingPath, step);
  }

  /** The step of the write in flight, if one is saved. */
  public async pending(): Promise<PendingStep | undefined> {
    return readJson<PendingStep>(this.pendingPath);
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
    await writeJsonAtomic(this.stepPath(sha), { ...pending, commit: sha });
    await this.abort();
  }

  /** Drops the pending step, if there is one. */
  public async abort(): Promise<void> {
    await removeFile(this.pendingPath);
  }

  /**
   * The step filed under a commit.
   * @param sha Full SHA of the commit.
   * @returns the step; undefined when the commit has none.
   */
  public async step(sha: string): Promise<Step | undefined> {
    return readJson<Step>(this.stepPath(sha));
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
      .filter((sha) => COMMIT_SHA.test(sha))
      .sort();
  }

  /**
   * Settles a pending step that a stopped process left. When the commit of
   * the step landed, that is HEAD is a child of the step's parent and has no
   * step file, the step is filed under HEAD. The pending step is dropped in
   * every case.
   * @param head Full SHA of the checkout's HEAD.
   * @param headParent Full SHA of HEAD's first parent, if it has one.
   * @returns whether a step was filed.
   */
  public async adopt(head: string, headParent?: string): Promise<boolean> {
    const pending = await this.pending();
    if (!pending) {
      return false;
    }
    let adopted = false;
    if (
      headParent !== undefined &&
      pending.parent === headParent &&
      !(await this.step(head))
    ) {
      await writeJsonAtomic(this.stepPath(head), { ...pending, commit: head });
      adopted = true;
    }
    await this.abort();
    return adopted;
  }
}
