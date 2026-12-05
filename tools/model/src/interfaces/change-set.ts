// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ActorRef, CommitIdentity } from './actor.js';
import type { ErrorBody, ErrorCode } from './errors.js';
import type { CardMetadata } from './project-interfaces.js';

/** A value that JSON can hold. */
export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** Bytes of a recorded argument (an attachment), as a git blob oid. */
export interface BlobArg {
  $blob: string;
}

/** One argument of a recorded op. An unset value is `{ $unset: true }`. */
export type OpArg = JsonValue | BlobArg;

/**
 * A named piece of state that a conflict can be about. Its value is read
 * from git at a commit. One of:
 * - `card:<K>:exists`, `card:<K>:state`, `card:<K>:parent`,
 *   `card:<K>:content`, `card:<K>:field:<F>`, `card:<K>:label:<L>`,
 *   `card:<K>:attachment:<name>`, `card:<K>:subtree`
 * - `link:<src>|<linkType>|<dst>|<desc>`, stored on the source card; the
 *   destination may be `connector:item`
 * - `template:<name>:cards`, `resource:<name>`,
 *   `resource:<name>:<updateKey JSON>`, `settings:<key>`
 */
export type SlotId = string;

/** A slot's value: canonical JSON or a blob oid. Null when it is absent. */
export type SlotValue = string | null;

/** Every kind of op, so that code can check it covers each one. */
export const OP_KINDS = [
  'cards.move',
  'cards.rankAfter',
  'cards.rankFirst',
  'cards.rebalance',
  'cards.rebalanceAll',
  'cards.edit',
  'cards.editField',
  'cards.transition',
  'cards.runAction',
  'cards.remove',
  'cards.addLabel',
  'cards.removeLabel',
  'cards.addLink',
  'cards.removeLink',
  'cards.addAttachment',
  'cards.removeAttachment',
  'cards.renameAttachment',
  'cards.create',
  'cards.importCsv',
  'cards.addToTemplate',
  'changes.apply',
  'settings.setName',
  'settings.setDescription',
  'settings.setCategory',
  'clean.run',
  // Made by a rebuild, never replayed.
  'system.migrate',
] as const;

/** The public write that an op records. */
export type OpKind = (typeof OP_KINDS)[number];

/**
 * The card keys of one key allocation. `hints` are the template card keys
 * the keys were made for; null when the allocation had none.
 */
export interface KeyTapeEntry {
  hints: string[] | null;
  keys: string[];
}

/** One outermost public write call inside a step. */
export interface RecordedOp {
  /** Op format version. */
  v: 1;
  /** Given when the op is first recorded; kept on every rebuild. */
  id: string;
  kind: OpKind;
  /** The arguments, resolved before the call. */
  args: OpArg[];
  /** Primary cards: the guardrail and revert apply to these. */
  cards: string[];
  /** Slots whose change in the project is a conflict for this op. */
  reads: SlotId[];
  /** Slots this op sets itself; what its hooks set is not included. */
  writes: SlotId[];
  /** Card keys the op created, from the key tape. */
  creates: string[];
  keyTape: KeyTapeEntry[];
  /** Cards the op changed, including through hooks, cascades and links. */
  observed: { updated: string[]; removed: string[] };
  /** What the call returned, for review only. */
  result?: JsonValue;
}

/** One outermost write on a changeset, and so one commit, with its ops. */
export interface Step {
  v: 1;
  /** Kept on every rebuild. */
  id: string;
  /** SHA of the step's commit on the changeset branch. */
  commit: string;
  /** HEAD before the commit. */
  parent: string;
  actor: ActorRef;
  identity?: CommitIdentity;
  /** ISO 8601 time of the original write; kept on every rebuild. */
  at: string;
  /**
   * IANA time zone of the original write, in which @today gave its date;
   * kept on every rebuild.
   */
  timeZone: string;
  message: string;
  schemaVersion: number;
  ops: RecordedOp[];
}

/** Whether a changeset is open, or how it was closed. */
export type ChangeSetStatus = 'active' | 'merged' | 'discarded';

/** What holds a changeset, so that writes on it wait. */
export type ChangeSetActivity = 'update' | 'revert' | 'merge' | 'discard';

/** A changeset, as the asking actor sees it. */
export interface ChangeSetInfo {
  /** Eight characters from `[a-z0-9]`. */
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
  /** Whether it is the asking actor's active changeset. */
  active: boolean;
  /**
   * Whether the project has moved on from `base`: its last commit is
   * another, or, when it does not commit its writes, it has changes that
   * are not committed, which an update or a merge commits first. A merge
   * check refuses a changeset that is behind as `changeset-behind`.
   */
  behind: boolean;
  /** Whether an update or a revert is running. */
  updating: boolean;
  /** How far the running update or revert is; set while `updating`. */
  progress?: UpdateProgress;
  /** Changes made outside the API, which block update, merge and revert. */
  unrecordedEdits?: UnrecordedEdits;
  /**
   * What the worktree had when a recovery after a crash, or an update that
   * stopped while it migrated the changeset, put it back on its branch,
   * saved in git; set until it is dropped.
   */
  recoveredEdits?: RecoveredEdits;
  reviewProgress: { reviewed: number; cards: number };
}

/**
 * The files that the worktree of a changeset had different from its HEAD
 * when a recovery after a crash, or an update that stopped while it
 * migrated the changeset, put the worktree back on its branch, saved in
 * git: edits made by hand, and files that a rebuild cut short had half
 * made, which cannot be told apart. They are not part of the
 * changeset. Read them with git, and drop them when they are not needed.
 */
export interface RecoveredEdits {
  /** The ref that keeps them: `refs/cyberismo/changesets/<id>/recovered`. */
  ref: string;
  /** The commit that holds the project's files as the worktree had them. */
  commit: string;
  /** ISO 8601 time they were saved. */
  at: string;
  /**
   * The files that differ from the commit's parent, relative to the
   * project, sorted.
   */
  files: string[];
}

/** How far a running update or revert is. */
export interface UpdateProgress {
  /** Steps made again so far. */
  step: number;
  /** Steps to make again in all. */
  steps: number;
  /** The change being made again now. */
  op?: OpSummary;
}

/**
 * Changes on a changeset that no step records: edits in its worktree, and
 * commits made with plain git.
 */
export interface UnrecordedEdits {
  dirty: boolean;
  /** The files with edits, relative to the project, sorted. */
  files: string[];
  commits: string[];
}

/** One op as the review and the questions show it. */
export interface OpSummary {
  op: string;
  step: string;
  commit: string;
  kind: OpKind;
  /** The op's first primary card, with its title, if it has one. */
  card?: { key: string; title: string };
  /** What the op does, for the user, such as "Set Owner to Ann". */
  summary: string;
  /** Who made it; an agent's actor names the agent and whom it acts for. */
  actor: ActorRef;
  /** ISO 8601 time of the write. */
  at: string;
  /** Set when the card changed through another op's hooks or cascades. */
  via?: { op: string; kind: OpKind; card?: string };
}

/** A link of a card, as the review lists it. */
export interface LinkRef {
  linkType: string;
  cardKey: string;
  linkDescription?: string;
}

/** What a changeset does to one card, compared with its base. */
export interface CardChange {
  key: string;
  template?: string;
  kind: 'created' | 'modified' | 'moved' | 'deleted';
  title: string;
  /** Project-relative path of the card folder. */
  path: string;
  previousPath?: string;
  parent?: { before: string; after: string };
  /** Changed metadata, without `lastUpdated`, `links` and `rank`. */
  fields: { name: string; before: JsonValue; after: JsonValue }[];
  contentChanged: boolean;
  reordered: boolean;
  links: { added: LinkRef[]; removed: LinkRef[] };
  attachments: { added: string[]; removed: string[]; changed: string[] };
  /** Oldest first. */
  ops: OpSummary[];
  /**
   * Hash of what the changeset does to the card: the change without `ops`,
   * its paths and its review, with the content and attachments it ends
   * with. A review mark holds while it stays the same.
   */
  fingerprint: string;
  /** Whether the card is marked reviewed, as it is now. */
  reviewed: boolean;
  review: ReviewState;
  /**
   * Whether the project transitioned the card after the changeset's base:
   * an update asks about each change made to it.
   */
  stateChangedInProject: boolean;
  /**
   * The notices of the change list that are about the card: of a change
   * made to it, or that name it.
   */
  notices: Notice[];
}

/**
 * Whether a changed card was reviewed: as it is now, before it changed
 * again (the mark lapsed), or not at all.
 */
export type ReviewState = 'reviewed' | 'changed-after-review' | 'not-reviewed';

/**
 * How many changes a change list has, of each kind and review state, so
 * that every view of it shows the same numbers.
 */
export interface ChangeCounts {
  /** Changed cards. */
  cards: number;
  created: number;
  modified: number;
  moved: number;
  deleted: number;
  reviewed: number;
  changedAfterReview: number;
  notReviewed: number;
  stateChangedInProject: number;
  /** Changed resource files, and the settings when they changed. */
  configuration: number;
}

/** A changed file of a resource, or of the project's settings. */
export interface ResourceChange {
  /** Project-relative path of the file. */
  path: string;
  status: 'A' | 'M' | 'D' | 'R';
  /** Path before a rename. */
  previousPath?: string;
  /** Name of the resource the file belongs to, if it belongs to one. */
  name?: string;
}

/**
 * What a changeset changes compared with its base: the configuration first,
 * then the cards, each sorted by path.
 */
export interface ChangeList {
  base: string;
  head: string;
  /** Whether the project has moved on from `base`, as ChangeSetInfo says. */
  behind: boolean;
  updating: boolean;
  unrecordedEdits?: UnrecordedEdits;
  /** Changed files of resources, template cards excepted. */
  resources: ResourceChange[];
  settingsChanged: boolean;
  /** Changed cards, template cards included, by path. */
  cards: CardChange[];
  steps: number;
  /** Cards marked reviewed as they are now; the same as `counts.reviewed`. */
  reviewed: number;
  counts: ChangeCounts;
  /**
   * What the last update, and the reverts after it, did differently from
   * the original writes, for the changes the changeset still has. They are
   * kept until the next update replaces them.
   */
  notices: Notice[];
}

/** One side of a card diff. */
export interface CardSnapshot {
  metadata: CardMetadata;
  /** Card content, with LF line ends. */
  content: string;
}

/** A line of a card's content, in a diff of its content. */
export interface ContentLine {
  kind: 'same' | 'added' | 'removed';
  text: string;
  /** Line number at the base, from 1; unset for an added line. */
  before?: number;
  /** Line number at the head, from 1; unset for a removed line. */
  after?: number;
}

/** Something that happened to a changed card, for its history. */
export type CardHistoryEntry =
  /** A change made to the card, or through another card (`via`). */
  | { kind: 'op'; op: OpSummary }
  /** The card was marked reviewed, or the mark taken back. */
  | { kind: 'reviewed' | 'unreviewed'; at: string; by: ActorRef }
  /**
   * The card changed after it was marked reviewed: by the change `op`, by
   * an update when the project changed what the changeset changes, or by
   * the revert of another card that had changed this one too.
   */
  | {
      kind: 'review-lapsed';
      at: string;
      cause: 'change' | 'update' | 'revert';
      op?: string;
    }
  /** A revert of the card took its review mark away. */
  | { kind: 'review-cleared'; at: string; by: ActorRef };

/**
 * A changed card at the changeset's base and at its head; null where it
 * does not exist. Attachments are blob oids, never their bytes.
 */
export interface CardDiff {
  /** What the changeset does to the card: its fields, links and review. */
  change: CardChange;
  before: CardSnapshot | null;
  after: CardSnapshot | null;
  /** The card's content, line by line, with what was added and removed. */
  content: ContentLine[];
  attachments: { name: string; before?: string; after?: string }[];
  /** Oldest first: the changes made to the card and its review marks. */
  history: CardHistoryEntry[];
}

/** Identifies a question; it stays the same across update calls. */
export type QuestionId = string;

/** An answer to a question. Not calling the update again cancels it. */
export type StopChoice = 'apply' | 'skip';

/** Why an update stopped to ask. */
export type StopReason =
  | 'transitioned'
  | 'changed-in-project'
  | 'missing'
  | 'not-allowed'
  | 'key-taken';

/** A commit of the project that made the change a question is about. */
export interface ProjectCommit {
  sha: string;
  /** Name of the commit's author. */
  author: string;
  /** ISO 8601 author date. */
  at: string;
}

/**
 * Where a card is: under which card, in the project or in which template.
 * `card` is unset at the root, `template` in the project.
 */
export interface CardPlace {
  card?: string;
  template?: string;
}

/** What the stop dialog shows of a question, by its reason. */
export interface StopDetails {
  /**
   * The card's workflow state at the changeset's base, in the changeset
   * and in the project (transitioned). Null where the card does not exist.
   */
  state?: { base: string | null; mine: string | null; project: string | null };
  /** A field's value at the base, in the changeset and in the project. */
  field?: {
    name: string;
    base: JsonValue;
    mine: JsonValue;
    project: JsonValue;
  };
  /**
   * The parts of a card's content that both the changeset and the project
   * changed, as the lines of each side.
   */
  content?: { base: string[]; mine: string[]; project: string[] }[];
  /**
   * A label of a card: whether the card has it at the base, in the
   * changeset and in the project.
   */
  label?: { name: string; base: boolean; mine: boolean; project: boolean };
  /**
   * A link: whether it is there at the base, in the changeset and in the
   * project. An external item at either end is `connector:itemKey`.
   */
  link?: {
    from: string;
    linkType: string;
    to: string;
    description?: string;
    base: boolean;
    mine: boolean;
    project: boolean;
  };
  /**
   * An attachment of a card, as blob object ids at the base, in the
   * changeset and in the project; null where it does not exist.
   */
  attachment?: {
    name: string;
    base: string | null;
    mine: string | null;
    project: string | null;
  };
  /**
   * Where a card is at the base, in the changeset and in the project; null
   * where it does not exist.
   */
  parent?: {
    base: CardPlace | null;
    mine: CardPlace | null;
    project: CardPlace | null;
  };
  /**
   * The cards under a card, the card itself included, that the project
   * added, changed or removed after the base, sorted.
   */
  subtree?: { added: string[]; changed: string[]; removed: string[] };
  /**
   * A resource, or one of its keys, at the base, in the changeset and in
   * the project; null where it does not exist. `key` is the key, or
   * `key/subKey`; the values of a whole resource, of its cards (key
   * `cards`) and of a file of its content (key `content/<file>`) are
   * version ids, to compare and not to show.
   */
  resource?: {
    name: string;
    key?: string;
    base: JsonValue;
    mine: JsonValue;
    project: JsonValue;
  };
  /** A project setting at the base, in the changeset and in the project. */
  setting?: {
    name: string;
    base: JsonValue;
    mine: JsonValue;
    project: JsonValue;
  };
  /**
   * What no longer exists in the project (missing): a card, an attachment
   * of a card, or a resource; and the project commit that removed it, as
   * far as git tells.
   */
  missing?: {
    card?: string;
    title?: string;
    attachment?: string;
    resource?: string;
    removed?: ProjectCommit;
  };
  /** The transition that a workflow rule refuses now (not-allowed). */
  transition?: { name: string; from: string; to: string };
}

/** A question about one slot or card that an update needs answered. */
export interface StopQuestion {
  /**
   * `<reason>:<slot>`, `<reason>:card:<K>`, `<reason>:op:<opId>`, or
   * `<reason>:step:<stepId>` for a step refused as a whole.
   */
  id: QuestionId;
  reason: StopReason;
  card?: string;
  slot?: SlotId;
  /** The ops the answer covers, oldest first. */
  ops: OpSummary[];
  /** Later ops that skipping this question skips with it. */
  dependents: OpSummary[];
  project: {
    before: SlotValue;
    after: SlotValue;
    /** Project commits that changed it, newest first, as far as git tells. */
    commits?: ProjectCommit[];
  };
  mine?: SlotValue;
  details: StopDetails;
  choices: StopChoice[];
  /** Whether 'apply' is offered: nothing refuses it. */
  canApply: boolean;
  /** Why 'apply' is not offered: a rule or validation message. */
  refusedBy?: string;
  /** Where its first op is: the step's number, from 1, of all steps. */
  position: { step: number; steps: number };
  /** For the user; holds no paths. */
  message: string;
}

/** Something an update did differently from the original writes. */
export interface Notice {
  kind: 'hooks-diverged' | 'fresh-key' | 'unused-key';
  opId: string;
  cards: string[];
}

/** Why an op was left out of a rebuild. */
export type SkipReason = 'chosen' | 'depends-on' | 'reverted';

/** What an update or a revert did. A stop is a result, not an error. */
export type UpdateResult =
  | { status: 'up-to-date' }
  | {
      status: 'stopped';
      questions: StopQuestion[];
      progress: { steps: number; ops: number };
    }
  | {
      status: 'updated';
      base: string;
      head: string;
      replayed: number;
      skipped: { op: string; why: SkipReason; on?: string }[];
      /** Ops left out because the project made the same change. */
      alreadyInProject: string[];
      notices: Notice[];
      /** What the report after an update counts. */
      counts: UpdateCounts;
      problems: { validation: string[]; logic: string[] };
      /** Policy checks that fail now and passed before the update. */
      policyChecks: PolicyCheckFailure[];
    }
  // An op failed in a way no question covers; the branch did not move.
  | { status: 'failed'; message: string };

/** The ops of an update, by what became of them. */
export interface UpdateCounts {
  /** Made again. */
  replayed: number;
  /** Made again without a question. */
  asRecorded: number;
  /** Left out: the project has the same change. */
  alreadyInProject: number;
  /** Made again because a question was answered 'apply'. */
  applied: number;
  /** Left out because a question was answered 'skip', or depends on one. */
  skipped: number;
}

/** A policy check that a card fails. */
export interface PolicyCheckFailure {
  card: string;
  category: string;
  title: string;
}

/** The ops a revert of one card drops, and what else it undoes. */
export interface RevertPlan {
  /** Pass back to the revert; a plan made before a later write is refused. */
  planId: string;
  drop: OpSummary[];
  /** Other cards that the dropped ops changed. */
  collateral: string[];
  dependents: OpSummary[];
}

/** What a merge brought into the project. */
export interface MergeResult {
  commit: string;
  cards: { updated: string[]; removed: string[] };
  /**
   * Policy checks that fail in the changeset and do not in the project;
   * they do not stop a merge.
   */
  warnings: PolicyCheckFailure[];
}

/** The code of the error that a merge throws for a cause that refuses it. */
export type MergeRefusalCode = Extract<
  ErrorCode,
  | 'changeset-busy'
  | 'changeset-unrecorded'
  | 'changeset-behind'
  | 'project-uncommitted'
  | 'changeset-invalid'
  | 'changeset-logic-failed'
>;

/**
 * A cause that refuses a merge now, as the error a merge throws for it.
 * Each code has one action: `changeset-busy` wait for the update, revert,
 * merge or discard to end; `changeset-unrecorded` drop the changes not made
 * through Cyberismo; `changeset-behind` update the changeset;
 * `project-uncommitted` commit or undo the changes made by hand in the
 * project; `changeset-invalid` and `changeset-logic-failed` fix the
 * changeset. The message is for the user, and holds no paths.
 */
export interface MergeRefusal extends Pick<ErrorBody, 'message'> {
  code: MergeRefusalCode;
  /** What the error's details hold, such as the files or the errors. */
  details: Record<string, unknown>;
}

/** What a merge of a changeset would meet now, found without merging it. */
export interface MergeCheck {
  /** The changeset's head that was checked. */
  head: string;
  /** The project's last commit that it was checked against. */
  projectHead: string;
  /** Whether a merge now would go ahead: nothing refuses it. */
  canMerge: boolean;
  /**
   * Every cause that refuses a merge now, in the order a merge meets them:
   * a merge throws the first.
   */
  refusals: MergeRefusal[];
  /**
   * Whether the changeset was validated and its logic programs and policy
   * checks were run. They are not while it is busy or has changes not made
   * through Cyberismo: what a merge would take is not known then.
   */
  contentChecked: boolean;
  /** The policy checks that a merge would warn of; they do not refuse it. */
  warnings: PolicyCheckFailure[];
}

/** What happened to a changeset. */
export type ChangeSetLifecycleAction =
  | 'started'
  | 'activated'
  | 'deactivated'
  | 'updating'
  | 'updated'
  | 'stopped'
  | 'reviewed'
  | 'reverted'
  | 'merged'
  | 'discarded'
  | 'closed';

/** A change to a changeset itself, rather than to its cards. */
export interface ChangeSetLifecycleEvent {
  /** Prefix of the project. */
  project: string;
  id: string;
  action: ChangeSetLifecycleAction;
  actor: ActorRef;
  /** ISO 8601 time. */
  at: string;
  /** How far the update is; set on 'updating'. */
  progress?: UpdateProgress;
}
