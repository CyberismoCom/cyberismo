// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ActorRef, CommitIdentity } from './actor.js';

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
  /** Whether the project has moved on from `base`. */
  behind: boolean;
  /** Whether an update or a revert is running. */
  updating: boolean;
  /** How far the running update or revert is; set while `updating`. */
  progress?: UpdateProgress;
  /** Changes made outside the API, which block update, merge and revert. */
  unrecordedEdits?: UnrecordedEdits;
  reviewProgress: { reviewed: number; cards: number };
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
  /** Hash of the change without `ops`, `fingerprint` and `reviewed`. */
  fingerprint: string;
  reviewed: boolean;
}

/** What a changeset changes compared with its base. */
export interface ChangeList {
  base: string;
  head: string;
  behind: boolean;
  updating: boolean;
  unrecordedEdits?: UnrecordedEdits;
  cards: CardChange[];
  resources: { path: string; status: 'A' | 'M' | 'D' | 'R' }[];
  settingsChanged: boolean;
  steps: number;
  reviewed: number;
}

/** One side of a card diff. */
export interface CardSnapshot {
  metadata: { [key: string]: JsonValue };
  /** Card content, with LF line ends. */
  content: string;
}

/**
 * A card at the changeset's base and at its head; null where it does not
 * exist. Attachments are blob oids, never their bytes.
 */
export interface CardDiff {
  before: CardSnapshot | null;
  after: CardSnapshot | null;
  attachments: { name: string; before?: string; after?: string }[];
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
  /** The card that no longer exists in the project (missing). */
  missing?: { card: string; title?: string };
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
