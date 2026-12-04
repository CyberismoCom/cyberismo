// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { appendFile, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { writeJsonFile } from 'write-json-file';

import type {
  ActorRef,
  ChangeSetStatus,
  Notice,
  QuestionId,
  SkipReason,
  SlotValue,
  StopChoice,
} from '@cyberismo/model';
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
const DECISIONS = 'decisions.json';
const DROPPED = 'dropped.jsonl';
const REVIEWED = 'reviewed.json';
const REVIEWS = 'reviews.jsonl';
const NOTICES = 'notices.json';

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

/** An answer to a question of an update, kept between its rounds. */
export interface Decision {
  answer: StopChoice;
  /**
   * What the project had when the question was answered: the slot's value,
   * or the project commit for a question about a failure. The answer holds
   * while the project has it still.
   */
  projectAfter: SlotValue;
  /** Project commit the question was asked on. */
  onto: string;
  /** ISO 8601 time of the answer. */
  at: string;
  by: ActorRef;
}

/** An op that a rebuild left out of a changeset, as the log keeps it. */
export interface DroppedOp {
  op: string;
  why: SkipReason;
  /** The op it depended on, for 'depends-on'. */
  on?: string;
  /** Project commit the changeset was rebuilt onto. */
  onto: string;
  /** ISO 8601 time of the rebuild. */
  at: string;
}

/**
 * A card marked reviewed: the fingerprint of its change when it was
 * marked, or 'deleted' for a deleted card. The mark holds while the card's
 * change has that fingerprint.
 */
export interface ReviewMark {
  fingerprint: string;
  /** ISO 8601 time of the mark. */
  at: string;
  by: ActorRef;
}

/** A review mark given, taken back, or cleared by a revert. */
export interface ReviewEvent {
  card: string;
  action: 'reviewed' | 'unreviewed' | 'cleared';
  /** ISO 8601 time. */
  at: string;
  by: ActorRef;
}

/**
 * What a rebuild under way keeps, so that a crash in it can be recovered:
 * its branch is put back where it was, or the rebuild is finished.
 */
export interface RebuildJournal {
  v: 1;
  /** Head of the branch before the rebuild. */
  oldHead: string;
  /** Commit the changeset's history started from. */
  base: string;
  /** Commit the steps are made again on. */
  onto: string;
  mode: 'update' | 'revert';
  /** ISO 8601 time of the start. */
  startedAt: string;
  /**
   * Set just before the branch moves: what the rebuild left out, whether
   * that has been added to the log of dropped ops, the questions whose
   * answers it used, and what it did differently from the original writes.
   */
  done?: {
    skipped: Omit<DroppedOp, 'onto' | 'at'>[];
    logged?: boolean;
    used?: string[];
    notices?: Notice[];
  };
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

  /**
   * The journal of the changeset's rebuild under way, or cut short.
   * @returns undefined when no rebuild is.
   */
  public async rebuild(id: string): Promise<RebuildJournal | undefined> {
    return readJsonFileIfExists<RebuildJournal>(
      join(this.changeSetDir(id), REBUILD),
    );
  }

  /** Saves the journal of a rebuild. Call inside `serially`. */
  public async saveRebuild(id: string, journal: RebuildJournal): Promise<void> {
    await writeJsonFile(join(this.changeSetDir(id), REBUILD), journal, {
      indent: 2,
    });
  }

  /** Drops the journal of a rebuild that ended. Call inside `serially`. */
  public async removeRebuild(id: string): Promise<void> {
    await rm(join(this.changeSetDir(id), REBUILD), { force: true });
  }

  /** The answers given to the questions of the changeset's update. */
  public async decisions(id: string): Promise<Record<QuestionId, Decision>> {
    return (
      (await readJsonFileIfExists<Record<QuestionId, Decision>>(
        join(this.changeSetDir(id), DECISIONS),
      )) ?? {}
    );
  }

  /**
   * Saves the answers to the questions of the changeset's update; none
   * drops the file. Call inside `serially`.
   */
  public async saveDecisions(
    id: string,
    decisions: Record<QuestionId, Decision>,
  ): Promise<void> {
    const path = join(this.changeSetDir(id), DECISIONS);
    if (Object.keys(decisions).length === 0) {
      await rm(path, { force: true });
      return;
    }
    await writeJsonFile(path, decisions, { indent: 2 });
  }

  /**
   * Adds ops that a rebuild left out to the changeset's log of them, which
   * only grows. Call inside `serially`.
   */
  public async appendDropped(id: string, dropped: DroppedOp[]): Promise<void> {
    if (dropped.length === 0) {
      return;
    }
    const dir = this.changeSetDir(id);
    await mkdir(dir, { recursive: true });
    await appendFile(
      join(dir, DROPPED),
      dropped.map((entry) => `${JSON.stringify(entry)}\n`).join(''),
    );
  }

  /** The ops that rebuilds left out of the changeset, oldest first. */
  public async dropped(id: string): Promise<DroppedOp[]> {
    return this.readLog<DroppedOp>(id, DROPPED);
  }

  /** The changeset's review marks, by card key. */
  public async reviewMarks(id: string): Promise<Record<string, ReviewMark>> {
    return (
      (await readJsonFileIfExists<Record<string, ReviewMark>>(
        join(this.changeSetDir(id), REVIEWED),
      )) ?? {}
    );
  }

  /**
   * Saves the changeset's review marks, and adds `events` to its log of
   * them, which only grows. Call inside `serially`.
   */
  public async saveReviewMarks(
    id: string,
    marks: Record<string, ReviewMark>,
    events: ReviewEvent[],
  ): Promise<void> {
    const dir = this.changeSetDir(id);
    await writeJsonFile(join(dir, REVIEWED), marks, { indent: 2 });
    if (events.length > 0) {
      await appendFile(
        join(dir, REVIEWS),
        events.map((event) => `${JSON.stringify(event)}\n`).join(''),
      );
    }
  }

  /**
   * What the changeset's last update, and the reverts after it, did
   * differently from the original writes, in the order they were found.
   */
  public async notices(id: string): Promise<Notice[]> {
    return (
      (await readJsonFileIfExists<Notice[]>(
        join(this.changeSetDir(id), NOTICES),
      )) ?? []
    );
  }

  /**
   * Saves what the changeset's rebuilds did differently, replacing what was
   * saved; none drops the file. Call inside `serially`.
   */
  public async saveNotices(id: string, notices: Notice[]): Promise<void> {
    const path = join(this.changeSetDir(id), NOTICES);
    if (notices.length === 0) {
      await rm(path, { force: true });
      return;
    }
    await writeJsonFile(path, notices, { indent: 2 });
  }

  /** The review marks given and taken back on the changeset, oldest first. */
  public async reviewEvents(id: string): Promise<ReviewEvent[]> {
    return this.readLog<ReviewEvent>(id, REVIEWS);
  }

  // The entries of a log file of the changeset, one JSON value a line.
  private async readLog<T>(id: string, name: string): Promise<T[]> {
    let text: string;
    try {
      text = await readFile(join(this.changeSetDir(id), name), 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw error;
    }
    return text
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as T);
  }
}
