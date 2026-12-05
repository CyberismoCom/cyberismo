// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  MergeCheck,
  MergeRefusalCode,
  PolicyCheckFailure,
} from '@cyberismo/model';
import {
  newLogicErrors,
  newPolicyFailures,
  newValidationErrors,
  policyFailures,
} from '../../domain/changesets/index.js';
import type { StepJournal } from '../../infra/changesets/step-journal.js';
import type { ChangeSetRecord } from '../../infra/changesets/store.js';
import { GitHistory } from '../../infra/git/git-history.js';
import type { RWLock } from '../../infra/tx/rw-lock.js';
import {
  ChangeSetBehindError,
  type ChangeSetBusyError,
  ChangeSetInvalidError,
  ChangeSetLogicError,
  ChangeSetProjectEditedError,
  type DomainError,
} from '../../shared/exceptions/index.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import { scanSteps, unrecordedIn, type StepScan } from './rebuild.js';

/** A cause that refuses a merge: the error the merge throws for it. */
export type MergeRefusalError = DomainError & { code: MergeRefusalCode };

/** What a merge of a changeset meets: what refuses it, and its warnings. */
export interface MergeChecked {
  /** The changeset's head. */
  head: string;
  /** The project's last commit. */
  projectHead: string;
  /** In the order a merge meets them. */
  refusals: MergeRefusalError[];
  /** Whether validation, logic and policy checks ran. */
  contentChecked: boolean;
  warnings: PolicyCheckFailure[];
}

/** What a changeset's content adds to its project. */
export interface ContentChecked {
  validation: string[];
  logic: string[];
  warnings: PolicyCheckFailure[];
}

/**
 * What the content checks of a project's changesets found, by changeset,
 * with the heads they were made on: kept while neither head moves.
 */
export type ContentCache = Map<
  string,
  { key: string; content: ContentChecked }
>;

/** What a merge check works on. */
export interface MergeCheckInput {
  record: ChangeSetRecord;
  /** What holds the changeset: the error a merge would throw for it. */
  busy?: ChangeSetBusyError;
  /**
   * Reads the changeset's steps, and what no step records; not called
   * while something holds it.
   */
  scan: () => Promise<StepScan>;
  /**
   * The changeset's checkout, which is its head, for the content checks;
   * undefined when its worktree is on an older schema, which a checkout
   * cannot open. The content is not checked then, and the changeset is
   * behind: an update migrates it.
   */
  checkout: () => Promise<Checkout | undefined>;
  /** Checkout of the project. */
  main: Checkout;
  /**
   * The project's last commit. A merge commits first what a project that
   * does not commit its writes has not committed.
   */
  projectHead: () => Promise<string>;
  /**
   * Whether to find every cause; else the check ends at the first one, as a
   * merge does.
   */
  all: boolean;
  /** Where content checks are kept by the heads they were made on. */
  cache?: ContentCache;
}

/**
 * Whether a changeset is behind its project: the project moved on from the
 * changeset's base, or, when it does not commit its writes, it has changes
 * that are not committed, which an update or a merge commits first, so
 * that the base is no longer the project's last commit. The one definition
 * of behind, for the changeset's info, its change list and a merge. They
 * also count as behind a changeset whose worktree is on an older schema,
 * which its checkout cannot open until an update migrates it; the manager
 * reads the worktree for that, and only while the checkout is not open.
 * @param main Checkout of the project.
 * @param record The changeset.
 * @param projectHead The project's last commit.
 * @param dirty Whether the project has changes that are not committed,
 *   staged or not. Asked only when the project does not commit its writes
 *   and its last commit is the base, so that a project that commits its
 *   writes pays no git status for it.
 */
export async function isBehind(
  main: Checkout,
  record: ChangeSetRecord,
  projectHead: string,
  dirty: () => Promise<boolean>,
): Promise<boolean> {
  return projectHead !== record.base || (!main.autocommits && (await dirty()));
}

/**
 * The causes on the project's side that refuse a merge: the project moved
 * on from the changeset's base, and, when it commits its writes, it has
 * changes made by hand, which the merge's write would commit in its name.
 * @param main Checkout of the project.
 * @param record The changeset.
 * @param projectHead The project's last commit.
 * @param status What git status says of the project.
 * @param uncommittedIsBehind Whether changes that a project that does not
 *   commit its writes has not committed count as moving on, as isBehind
 *   counts them: a merge commits them first, before it compares the heads.
 */
export async function projectRefusals(
  main: Checkout,
  record: ChangeSetRecord,
  projectHead: string,
  status: { dirty: boolean; files: string[] },
  uncommittedIsBehind: boolean,
): Promise<MergeRefusalError[]> {
  const refusals: MergeRefusalError[] = [];
  if (
    await isBehind(
      main,
      record,
      projectHead,
      async () => uncommittedIsBehind && status.dirty,
    )
  ) {
    refusals.push(
      new ChangeSetBehindError(record.id, record.base, projectHead),
    );
  }
  if (main.autocommits && status.dirty) {
    refusals.push(new ChangeSetProjectEditedError(record.id, status.files));
  }
  return refusals;
}

/**
 * Reads the steps of a changeset, and what no step records, between its
 * writes: a step whose commit landed before its file did is filed first,
 * as a write that failed after its commit leaves it.
 * @param path The project's folder in the changeset's worktree.
 * @param journal The changeset's step files.
 * @param record The changeset.
 * @param lock The lock of the changeset's checkout, when one is open.
 * @param idle Called before the scan, holding the lock when there is one;
 *   throws when something holds the changeset, whose worktree may then be
 *   off its branch or half made between the writes.
 */
export async function scanBetweenWrites(
  path: string,
  journal: StepJournal,
  record: ChangeSetRecord,
  lock?: RWLock,
  idle?: () => void,
): Promise<StepScan> {
  const scan = async () => {
    idle?.();
    await journal.adoptPending(new GitHistory(path));
    return scanSteps(path, journal, record.id, record.base);
  };
  return lock ? lock.exclusive(scan) : scan();
}

/**
 * Checks what a merge of an open changeset checks, in the same order,
 * without merging it: whether something holds the changeset, whether it
 * has changes not made through Cyberismo, whether the project can take it,
 * and what its content adds to the project: validation errors and logic
 * failures, which refuse it, and policy checks that fail, which it warns
 * of. A merge runs this holding the changeset, and throws the first
 * refusal. The content is checked on the changeset's checkout, which is
 * its head, only when nothing holds it, it has nothing unrecorded, and its
 * checkout can be opened; one that cannot, on an older schema, is behind.
 * @throws Error if the changeset's worktree is off its branch.
 */
export async function checkMerge(
  input: MergeCheckInput,
): Promise<MergeChecked> {
  const { record, busy, main, all } = input;
  const history = new GitHistory(main.basePath);
  const refusals: MergeRefusalError[] = [];
  const done = (
    head: string,
    projectHead: string,
    content?: ContentChecked,
  ): MergeChecked => ({
    head,
    projectHead,
    refusals,
    contentChecked: content !== undefined,
    warnings: content?.warnings ?? [],
  });
  let head: string;
  if (busy) {
    refusals.push(busy);
    head = await history.resolveRef(`refs/heads/${record.branch}`);
  } else {
    const scan = await input.scan();
    head = scan.head;
    const unrecorded = unrecordedIn(record.id, scan);
    if (unrecorded) {
      refusals.push(unrecorded);
    }
  }
  // What a merge would take is known only then
  const clean = refusals.length === 0;
  if (!all && !clean) {
    return done(head, record.base);
  }
  const projectHead = await input.projectHead();
  const status = await main.git.worktreeStatus();
  refusals.push(
    ...(await projectRefusals(main, record, projectHead, status, true)),
  );
  if (!clean || (!all && refusals.length > 0)) {
    return done(head, projectHead);
  }
  const checkout = await input.checkout();
  if (!checkout) {
    // It needs an update, which migrates it, also when the project's last
    // commit is its base
    if (!refusals.some((error) => error instanceof ChangeSetBehindError)) {
      refusals.push(
        new ChangeSetBehindError(record.id, record.base, projectHead),
      );
    }
    return done(head, projectHead);
  }
  const content = await contentOf(
    input,
    checkout,
    head,
    projectHead,
    !status.dirty,
  );
  if (content.validation.length > 0) {
    refusals.push(new ChangeSetInvalidError(record.id, content.validation));
  }
  if (content.logic.length > 0) {
    refusals.push(new ChangeSetLogicError(record.id, content.logic));
  }
  return done(head, projectHead, content);
}

// What the changeset's checkout adds to the project: from the cache while
// both heads are those it was found on, and the project has nothing that
// is not committed. A merge gives no cache, and checks afresh.
async function contentOf(
  input: MergeCheckInput,
  checkout: Checkout,
  head: string,
  projectHead: string,
  cacheable: boolean,
): Promise<ContentChecked> {
  const { record, main, cache, all } = input;
  // A rebuild that starts meanwhile changes the checkout, not its branch
  const idle = () =>
    !checkout.changeSet?.gate && !checkout.changeSet?.rebuilding;
  const keep = cacheable && cache !== undefined && idle();
  const key = `${head}#${projectHead}`;
  const cached = keep ? cache.get(record.id) : undefined;
  if (cached?.key === key) {
    return cached.content;
  }
  const validation = await newValidationErrors(checkout, main);
  // A merge refused for its validation errors runs no logic
  const runLogic = all || validation.length === 0;
  const logic = runLogic ? await newLogicErrors(checkout, main) : [];
  const warnings =
    runLogic && logic.length === 0
      ? newPolicyFailures(
          await policyFailures(main),
          await policyFailures(checkout),
        )
      : [];
  const content = { validation, logic, warnings };
  // Kept only when neither head moved while it was found
  const history = new GitHistory(main.basePath);
  if (
    keep &&
    idle() &&
    (await history.resolveRef(`refs/heads/${record.branch}`)) === head &&
    (await history.headCommit()) === projectHead
  ) {
    cache.set(record.id, { key, content });
  }
  return content;
}

/** A merge check as the model has it. */
export function asMergeCheck(checked: MergeChecked): MergeCheck {
  return {
    head: checked.head,
    projectHead: checked.projectHead,
    canMerge: checked.refusals.length === 0,
    refusals: checked.refusals.map((error) => ({
      code: error.code,
      message: error.message,
      details: error.details ?? {},
    })),
    contentChecked: checked.contentChecked,
    warnings: checked.warnings,
  };
}
