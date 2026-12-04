// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { writeJsonFile } from 'write-json-file';

import type { ActorRef, ChangeSetStatus } from '@cyberismo/model';
import { ChangeSetNotFoundError } from '../../shared/exceptions/index.js';
import { compareText } from '../../shared/utils/common-utils.js';
import { pathExists } from '../../shared/utils/file-utils.js';
import { readJsonFileIfExists } from '../../shared/utils/json.js';
import { GitManager } from '../git/git-manager.js';
import { GitRepository } from '../git/git-repository.js';
import { StepJournal } from './step-journal.js';

// Eight characters from [a-z0-9]. Checked before any path is built from an
// id, so an id cannot reach outside its folder.
const CHANGESET_ID = /^[a-z0-9]{8}$/;

const ACTIVE = 'active.json';
const CHANGESETS = 'changesets';
const RECORD = 'record.json';
const REBUILD = 'rebuild.json';

/**
 * The branch of a changeset.
 * @param id The changeset.
 * @returns the branch, without 'refs/heads/'.
 */
export function changeSetBranch(id: string): string {
  return `cyberismo/changesets/${id}`;
}

/**
 * The changeset whose branch `branch` is.
 * @param branch A branch, without 'refs/heads/'.
 * @returns the changeset's id; undefined when it is no changeset's branch.
 */
export function changeSetIdOf(branch: string): string | undefined {
  const id = branch.slice(changeSetBranch('').length);
  return branch === changeSetBranch(id) && isChangeSetId(id) ? id : undefined;
}

/** Whether `id` has the form of a changeset id. */
export function isChangeSetId(id: string): boolean {
  return CHANGESET_ID.test(id);
}

/** What the store keeps of one changeset. */
export interface ChangeSetRecord {
  v: 1;
  id: string;
  title: string;
  owner: ActorRef;
  /** ISO 8601 time of the start. */
  created: string;
  /** `cyberismo/changesets/<id>`. */
  branch: string;
  /** Project commit of the start or of the last update. */
  base: string;
  status: ChangeSetStatus;
  /** ISO 8601 time of the last update. */
  updatedAt?: string;
  merged?: { at: string; by: ActorRef; commit: string };
  discarded?: { at: string; by: ActorRef };
}

// The runs of each store, by its folder: management writes of one project
// take turns, whichever object of this process makes them.
const tails = new Map<string, Promise<unknown>>();

/**
 * The files that a project's changesets keep in the repository's shared git
 * folder, outside every worktree and never in history. Knows nothing of
 * projects beyond where their files are: the store is keyed by the
 * project's path in its repository, not by its prefix.
 *
 * Records, the active changesets and the other management files are written
 * only inside `serially`; the step files only by the write hooks of the
 * changeset's checkout. No file has two writers.
 */
export class ChangeSetStore {
  /**
   * @param root The project's folder in the store.
   */
  constructor(public readonly root: string) {}

  /**
   * The store of a project.
   * @param commonDir The repository's shared git folder.
   * @param pathInRepo Path of the project in the repository; '' for the
   *   repository root.
   */
  public static of(commonDir: string, pathInRepo: string): ChangeSetStore {
    return new ChangeSetStore(
      join(
        commonDir,
        'cyberismo',
        'projects',
        encodeURIComponent(pathInRepo || '/'),
      ),
    );
  }

  /**
   * The store of the project at `path`, or of the same project in a
   * worktree.
   * @returns undefined when the project is not in a git repository.
   * @throws if git fails on a repository.
   */
  public static async forProject(
    path: string,
  ): Promise<ChangeSetStore | undefined> {
    if (!(await new GitManager(path).isRepo())) {
      return undefined;
    }
    const repository = new GitRepository(path);
    return ChangeSetStore.of(
      await repository.commonDir(),
      await repository.pathInRepo(),
    );
  }

  /** Whether the project has ever had a changeset. */
  public exists(): boolean {
    return pathExists(join(this.root, CHANGESETS));
  }

  /**
   * Runs `fn` after the management runs of this store that started before
   * it, in this process.
   */
  public serially<T>(fn: () => Promise<T>): Promise<T> {
    const run = (tails.get(this.root) ?? Promise.resolve()).then(fn, fn);
    const tail = run.catch(() => undefined);
    tails.set(this.root, tail);
    // Forget a store that nothing waits on
    void tail.then(() => {
      if (tails.get(this.root) === tail) tails.delete(this.root);
    });
    return run;
  }

  /**
   * Folder of one changeset.
   * @param id The changeset.
   * @throws ChangeSetNotFoundError if `id` is not a changeset id.
   */
  public changeSetDir(id: string): string {
    if (!isChangeSetId(id)) {
      throw new ChangeSetNotFoundError(id);
    }
    return join(this.root, CHANGESETS, id);
  }

  /**
   * The step files of one changeset.
   * @param id The changeset.
   * @throws ChangeSetNotFoundError if `id` is not a changeset id.
   */
  public journal(id: string): StepJournal {
    return new StepJournal(this.changeSetDir(id));
  }

  /**
   * The record of one changeset.
   * @param id The changeset.
   * @returns undefined when there is none.
   * @throws ChangeSetNotFoundError if `id` is not a changeset id.
   */
  public async record(id: string): Promise<ChangeSetRecord | undefined> {
    return readJsonFileIfExists<ChangeSetRecord>(
      join(this.changeSetDir(id), RECORD),
    );
  }

  /** Every record, oldest first. */
  public async records(): Promise<ChangeSetRecord[]> {
    let names: string[];
    try {
      names = await readdir(join(this.root, CHANGESETS));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw error;
    }
    const records: ChangeSetRecord[] = [];
    for (const name of names.filter(isChangeSetId)) {
      const record = await this.record(name);
      if (record) records.push(record);
    }
    // ISO times in UTC sort as text
    return records.sort(
      (a, b) => compareText(a.created, b.created) || compareText(a.id, b.id),
    );
  }

  /** Saves a record, replacing the one there is. Call inside `serially`. */
  public async saveRecord(record: ChangeSetRecord): Promise<void> {
    await writeJsonFile(join(this.changeSetDir(record.id), RECORD), record, {
      indent: 2,
    });
  }

  /** The ids of the changesets that are active, oldest first. */
  public async openIds(): Promise<string[]> {
    return (await this.records())
      .filter((record) => record.status === 'active')
      .map((record) => record.id);
  }

  /** Each actor's active changeset, by actor id. */
  public async active(): Promise<Record<string, string>> {
    return (
      (await readJsonFileIfExists<Record<string, string>>(
        join(this.root, ACTIVE),
      )) ?? {}
    );
  }

  /** Saves each actor's active changeset. Call inside `serially`. */
  public async saveActive(active: Record<string, string>): Promise<void> {
    await writeJsonFile(join(this.root, ACTIVE), active, { indent: 2 });
  }

  /**
   * Whether a rebuild of the changeset is under way, or was cut short and
   * not yet recovered: its worktree may be off its branch.
   * @param id The changeset.
   */
  public hasRebuild(id: string): boolean {
    return pathExists(join(this.changeSetDir(id), REBUILD));
  }
}
