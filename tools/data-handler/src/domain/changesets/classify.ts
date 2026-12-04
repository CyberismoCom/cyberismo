// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { SCHEMA_VERSION } from '@cyberismo/migrations';
import type {
  ActorRef,
  JsonValue,
  OpKind,
  ProjectCommit,
  QuestionId,
  RecordedOp,
  SkipReason,
  SlotId,
  SlotValue,
  Step,
  StopChoice,
  StopDetails,
  StopQuestion,
  StopReason,
} from '@cyberismo/model';
import type { Decision } from '../../infra/changesets/store.js';
import type { CommitInfo, GitHistory } from '../../infra/git/git-history.js';
import { CONFIGURATION_FILE } from '../../infra/paths/project-paths.js';
import {
  ATTACHMENT_FOLDER,
  CARD_CONTENT_FILE,
  CARD_METADATA_FILE,
} from '../../state/cards/card-tree-scan.js';
import { closure, Dependencies, hasEffects } from './dependencies.js';
import { describeOp, opSummary } from './describe.js';
import {
  cardSlot,
  parseCardSlot,
  parseLinkSlot,
  parseResourceSlot,
  parseTemplateSlot,
  resourceSlot,
} from './slot-ids.js';
import {
  loadSlotTitles,
  resourceText,
  slotDetails,
  slotMessage,
  type SlotSides,
} from './slot-questions.js';
import { slotCards, type SlotReader } from './slots.js';

/** What a rebuild does with one op. */
export type OpStatus =
  /** Made again; `applied` when a question was answered 'apply' for it. */
  | { kind: 'run'; applied: boolean }
  /** Made again as if its question were answered 'apply', to learn whether
   * that works; the round stops for the question all the same. */
  | { kind: 'probe' }
  /** Left out: the project has the same change. */
  | { kind: 'converged' }
  | { kind: 'skip'; why: SkipReason; on?: string }
  /** Left out until its question is answered. */
  | { kind: 'hold' };

/** Why an op, or a whole step, failed when it was made again. */
export interface Failure {
  reason: StopReason;
  /** For the user; holds no paths. */
  message: string;
  /** The transition the op made, for a refused transition. */
  transition?: { name: string; from: string; to: string };
  /** What the op did not find: a card, an attachment of it, a resource. */
  missing?: Missing;
}

/** What a replayed op did not find. */
export interface Missing {
  card?: string;
  attachment?: string;
  resource?: string;
}

/** What a classification works from. */
export interface ClassifyInput {
  /** Every step to make again, in log order. */
  steps: Step[];
  /** The slots at the changeset's base, at the commit it is rebuilt onto,
   * and at its head. */
  base: SlotReader;
  onto: SlotReader;
  head: SlotReader;
  /** Ids of ops to leave out (a revert). */
  drop: ReadonlySet<string>;
  /** Answers given with this call, by question id. */
  given: Readonly<Record<QuestionId, StopChoice>>;
  /** Answers kept from earlier rounds. */
  saved: Readonly<Record<QuestionId, Decision>>;
  /** Who answers with this call. */
  actor: ActorRef;
}

// An op, where it is in the log.
interface Placed {
  step: Step;
  stepIndex: number;
  index: number;
  op: RecordedOp;
}

interface Question {
  id: QuestionId;
  reason: StopReason;
  card?: string;
  slot?: SlotId;
  /** What the project has, which an answer holds for. */
  value: SlotValue;
  ops: Placed[];
  failure?: Failure;
}

// Op kinds that run no hooks but are made again even when the project made
// the same change: a move or a rank places a card among siblings that the
// project may have changed, and adding or renaming an attachment makes a
// file.
const NOT_CONVERGING = new Set<OpKind>([
  'cards.move',
  'cards.rankAfter',
  'cards.rankFirst',
  'cards.rebalance',
  'cards.rebalanceAll',
  'cards.addAttachment',
  'cards.renameAttachment',
]);

// Whether ops of a kind have nothing left to do when the project made the
// same change: those that run no hooks, but for the ones above.
function converging(kind: OpKind): boolean {
  return !hasEffects(kind) && !NOT_CONVERGING.has(kind);
}

// The questions that 'apply' can answer: the others are about what cannot
// be made.
function choicesOf(reason: StopReason): StopChoice[] {
  return reason === 'transitioned' || reason === 'changed-in-project'
    ? ['apply', 'skip']
    : ['skip'];
}

// The state of a slot value 'state@lastTransitioned'.
function stateName(value: SlotValue): string | null {
  return value === null ? null : value.slice(0, value.lastIndexOf('@'));
}

// The slot value of a card's state, from its metadata as JSON text.
function stateOf(text: string | null): SlotValue {
  if (text === null) {
    return null;
  }
  const metadata = JSON.parse(text) as Record<string, JsonValue>;
  return `${metadata.workflowState}@${metadata.lastTransitioned ?? ''}`;
}

/**
 * Decides, op by op in log order, what a rebuild does with each op of a
 * changeset, from git alone: the slots at the changeset's base, at the
 * commit it is rebuilt onto and at its head. The changeset's own ops and
 * hooks never raise a question; only what the project changed does.
 *
 * - An op that builds on a skipped op is skipped too, without a question.
 * - A card the op needs that the project deleted is asked about (missing,
 *   skip only).
 * - An op whose change the project made too is left out (converged).
 * - A card the project transitioned is asked about once, for every op on it
 *   (transitioned: the mandatory guardrail).
 * - A slot the project changed is asked about at the first op on it; later
 *   ops on it follow the answer (changed-in-project).
 *
 * The rebuild classifies a step, makes it, and then commits or, when an op
 * failed, rolls back the step's classification, records the failure and
 * classifies the step again.
 */
export class Classifier {
  private readonly dependencies = new Dependencies();
  private readonly questions = new Map<QuestionId, Question>();
  // Failures of ops whose questions were answered, or probed, as 'apply':
  // they make those questions ask again, with 'skip' only.
  private readonly refused = new Map<string, Failure>();
  // Failures of ops that no question covered, and of whole steps.
  private readonly failedOps = new Map<string, Failure>();
  private readonly failedSteps = new Map<string, Failure>();
  private undo: (() => void)[] = [];
  // Ops made again, as if 'apply' or as recorded, in steps that succeeded:
  // 'apply' is offered only for questions whose ops all were.
  private readonly ran = new Set<string>();
  // What the classification of the last step made again.
  private running: string[] = [];
  /** The answers this round used, by question id. */
  public readonly used: Record<QuestionId, Decision> = {};

  constructor(private readonly input: ClassifyInput) {}

  /** What to do with each op of a step, by op id. */
  public classifyStep(step: Step, stepIndex: number): Map<string, OpStatus> {
    const statuses = new Map<string, OpStatus>();
    step.ops.forEach((op, index) => {
      statuses.set(op.id, this.classifyOp({ step, stepIndex, index, op }));
    });
    const failure = this.failedSteps.get(step.id);
    if (failure) {
      const running = step.ops.filter((op) => {
        const kind = statuses.get(op.id)!.kind;
        return kind === 'run' || kind === 'probe';
      });
      const question = this.question({
        id: `not-allowed:step:${step.id}`,
        reason: 'not-allowed',
        value: this.input.onto.ref,
        failure,
      });
      for (const op of running) {
        this.addOp(question, {
          step,
          stepIndex,
          index: step.ops.indexOf(op),
          op,
        });
      }
      const answer = this.decide(question);
      for (const op of running) {
        this.poison(op, op.id);
        statuses.set(
          op.id,
          answer === 'skip'
            ? { kind: 'skip', why: 'chosen' }
            : { kind: 'hold' },
        );
      }
    }
    this.running = [...statuses]
      .filter(([, status]) => status.kind === 'run' || status.kind === 'probe')
      .map(([id]) => id);
    return statuses;
  }

  /**
   * Keeps what the classification of the last step found: the step was
   * made with the ops it said to make.
   */
  public commit(): void {
    for (const id of this.running) this.ran.add(id);
    this.running = [];
    this.undo = [];
  }

  /** Forgets what the classification of the last step found. */
  public rollback(): void {
    for (const undo of this.undo.reverse()) undo();
    this.running = [];
    this.undo = [];
  }

  /**
   * Records that an op failed when made again. An op made as if 'apply'
   * answered its questions makes them ask again, with 'skip' only; another
   * op gets a question of its own.
   * @param status What the op was classified as.
   */
  public fail(op: RecordedOp, status: OpStatus, failure: Failure): void {
    if (status.kind === 'probe' || (status.kind === 'run' && status.applied)) {
      this.refused.set(op.id, failure);
    } else {
      this.failedOps.set(op.id, failure);
    }
  }

  /** Records that a step's ops ran, but its result was refused. */
  public failStep(step: Step, failure: Failure): void {
    this.failedSteps.set(step.id, failure);
  }

  /** Whether a question is still to be answered. */
  private open(question: Question): boolean {
    const answer = this.decide(question);
    return (
      answer === undefined ||
      (answer === 'apply' &&
        question.ops.some(({ op }) => this.refused.has(op.id)))
    );
  }

  /** Whether a question of this round is still to be answered. */
  public get stopped(): boolean {
    return [...this.questions.values()].some(
      (question) => question.ops.length > 0 && this.open(question),
    );
  }

  private classifyOp(placed: Placed): OpStatus {
    const { step, op } = placed;
    const { drop, base, onto } = this.input;
    if (drop.has(op.id)) {
      this.poison(op, op.id);
      return { kind: 'skip', why: 'reverted' };
    }
    const root = this.dependencies.rootOf(op);
    if (root) {
      this.poison(op, root);
      return { kind: 'skip', why: 'depends-on', on: root };
    }
    const failure =
      this.failedOps.get(op.id) ??
      (op.v !== 1 || step.schemaVersion > SCHEMA_VERSION
        ? {
            reason: 'not-allowed' as const,
            message: 'The change was made by a newer version of Cyberismo',
          }
        : undefined);
    if (failure) {
      const question = this.question({
        id: `${failure.reason}:op:${op.id}`,
        reason: failure.reason,
        ...(op.cards[0] !== undefined && { card: op.cards[0] }),
        value: onto.ref,
        failure,
      });
      this.addOp(question, placed);
      this.poison(op, op.id);
      return this.decide(question) === 'skip'
        ? { kind: 'skip', why: 'chosen' }
        : { kind: 'hold' };
    }

    // The cards the op needs, or is made on, that the project deleted. Such
    // an op can only be skipped: the questions about the state or the
    // content of a card that is gone are not asked.
    const gone = new Set<string>();
    for (const slot of op.reads) {
      const card = parseCardSlot(slot);
      if (card?.part === 'exists') gone.add(card.key);
    }
    for (const key of op.cards) gone.add(key);
    const missing = [...gone]
      .filter((key) => base.has(key) && !onto.has(key))
      .map((key) =>
        this.question({
          id: `missing:card:${key}`,
          reason: 'missing',
          card: key,
          slot: cardSlot(key, 'exists'),
          value: null,
        }),
      );
    if (missing.length > 0) {
      for (const question of missing) this.addOp(question, placed);
      this.poison(op, op.id);
      return missing.some((question) => this.decide(question) === 'skip')
        ? { kind: 'skip', why: 'chosen' }
        : { kind: 'hold' };
    }
    if (this.converges(op)) {
      return { kind: 'converged' };
    }
    const questions: Question[] = [];
    for (const key of op.cards) {
      const slot = cardSlot(key, 'state');
      if (base.has(key) && this.changed(slot)) {
        questions.push(
          this.question({
            id: `transitioned:card:${key}`,
            reason: 'transitioned',
            card: key,
            slot,
            value: onto.value(slot),
          }),
        );
      }
    }
    for (const slot of new Set([...op.reads, ...op.writes])) {
      const part = parseCardSlot(slot)?.part;
      if (part === 'exists' || part === 'state' || !this.changed(slot)) {
        continue;
      }
      const [card] = slotCards(slot);
      questions.push(
        this.question({
          id: `changed-in-project:${slot}`,
          reason: 'changed-in-project',
          ...(card !== undefined && { card }),
          slot,
          value: onto.value(slot),
        }),
      );
    }
    for (const question of questions) this.addOp(question, placed);
    if (questions.length === 0) {
      return { kind: 'run', applied: false };
    }
    const answers = questions.map((question) => this.decide(question));
    if (answers.includes('skip')) {
      // The other questions about it are moot now
      questions
        .filter((_question, at) => answers[at] !== 'skip')
        .forEach((question) => this.removeOp(question, placed));
      this.poison(op, op.id);
      return { kind: 'skip', why: 'chosen' };
    }
    if (this.refused.has(op.id)) {
      this.poison(op, op.id);
      return { kind: 'hold' };
    }
    if (answers.every((answer) => answer === 'apply')) {
      return { kind: 'run', applied: true };
    }
    return { kind: 'probe' };
  }

  // Whether the project changed a slot after the changeset's base.
  private changed(slot: SlotId): boolean {
    return this.input.base.value(slot) !== this.input.onto.value(slot);
  }

  // Whether the project made the change an op makes, and the op runs no
  // hooks: what it would write, the project has, and the changeset ends with.
  private converges(op: RecordedOp): boolean {
    const { onto, head } = this.input;
    const edit =
      op.kind === 'changes.apply' &&
      (op.args[0] as { kind?: string } | null)?.kind === 'edit';
    if ((!converging(op.kind) && !edit) || op.writes.length === 0) {
      return false;
    }
    return op.writes.every(
      (slot) => this.changed(slot) && onto.value(slot) === head.value(slot),
    );
  }

  private poison(op: RecordedOp, root: string) {
    this.undo.push(this.dependencies.poison(op, root));
  }

  // The question with this id, made if this round has none yet.
  private question(fields: Omit<Question, 'ops'>): Question {
    const known = this.questions.get(fields.id);
    if (known) {
      return known;
    }
    const question: Question = { ...fields, ops: [] };
    this.questions.set(question.id, question);
    this.undo.push(() => this.questions.delete(question.id));
    return question;
  }

  private addOp(question: Question, placed: Placed) {
    if (question.ops.some(({ op }) => op.id === placed.op.id)) {
      return;
    }
    question.ops.push(placed);
    this.undo.push(() => {
      question.ops = question.ops.filter((each) => each !== placed);
    });
  }

  private removeOp(question: Question, placed: Placed) {
    const at = question.ops.indexOf(placed);
    if (at < 0) {
      return;
    }
    question.ops.splice(at, 1);
    this.undo.push(() => question.ops.splice(at, 0, placed));
  }

  // The answer that holds for a question: one given with this call, else
  // one kept from a round in which the project had what it has now.
  private decide(question: Question): StopChoice | undefined {
    const choices = choicesOf(question.reason);
    const given = this.input.given[question.id];
    if (given && choices.includes(given)) {
      this.used[question.id] ??= {
        answer: given,
        projectAfter: question.value,
        onto: this.input.onto.ref,
        at: new Date().toISOString(),
        by: this.input.actor,
      };
      return given;
    }
    const saved = this.input.saved[question.id];
    if (
      saved &&
      saved.projectAfter === question.value &&
      choices.includes(saved.answer)
    ) {
      this.used[question.id] = saved;
      return saved.answer;
    }
    return undefined;
  }

  /**
   * The questions of the round still to be answered, as the stop dialog
   * shows them, in log order.
   * @param history Git history of the project, for content and commits.
   */
  public async openQuestions(history: GitHistory): Promise<StopQuestion[]> {
    const open = [...this.questions.values()]
      .filter((question) => question.ops.length > 0 && this.open(question))
      .sort((a, b) => {
        const [x, y] = [a.ops[0], b.ops[0]];
        return x.stepIndex - y.stepIndex || x.index - y.index;
      });
    if (open.length === 0) {
      return [];
    }
    const { base, onto } = this.input;
    const projectLog =
      base.ref === onto.ref ? [] : await history.log(base.ref, onto.ref);
    const questions: StopQuestion[] = [];
    for (const question of open) {
      questions.push(await this.stopQuestion(question, history, projectLog));
    }
    return questions;
  }

  /** Title of a card: in the changeset, else in the project or at the base. */
  public titleOf = (cardKey: string): string | undefined =>
    this.input.head.titleOf(cardKey) ??
    this.input.onto.titleOf(cardKey) ??
    this.input.base.titleOf(cardKey);

  // A card for the user, with its title where known.
  private cardText = (key: string): string => {
    const title = this.titleOf(key);
    return `card ${title ? `"${title}" (${key})` : key}`;
  };

  // The slots at the base, in the changeset and in the project.
  private sides(history: GitHistory): SlotSides {
    const { base, onto, head } = this.input;
    return {
      base,
      mine: head,
      project: onto,
      history,
      cardText: this.cardText,
    };
  }

  private async stopQuestion(
    question: Question,
    history: GitHistory,
    projectLog: CommitInfo[],
  ): Promise<StopQuestion> {
    const { steps, base, onto, head } = this.input;
    const stepOf = new Map<string, Step>();
    for (const step of steps) {
      for (const op of step.ops) stepOf.set(op.id, step);
    }
    const covered = question.ops.map(({ op }) => op.id);
    const dependents = closure(
      steps.flatMap((step) => step.ops),
      covered,
    );
    const refusal =
      question.failure ??
      question.ops
        .map(({ op }) => this.refused.get(op.id))
        .find((each) => each !== undefined);
    // Apply is offered only when every op it covers was made as if it were
    // answered so, and nothing refused it
    const canApply =
      choicesOf(question.reason).includes('apply') &&
      question.ops.every(
        ({ op }) => this.ran.has(op.id) && !this.refused.has(op.id),
      );
    const slot = question.slot;
    const missing = this.missingOf(question);
    if (missing?.card) {
      // The titles of the cards that a step did not find
      await base.load([], [missing.card]);
    }
    const commits =
      slot !== undefined
        ? await this.commitsOf(slot, projectLog, history)
        : missing && (await this.removalsOf(missing, projectLog));
    const details = await this.details(question, history, refusal, commits);
    const first = question.ops[0];
    return {
      id: question.id,
      reason: question.reason,
      ...(question.card !== undefined && { card: question.card }),
      ...(slot !== undefined && { slot }),
      ops: question.ops.map(({ step, op }) =>
        opSummary(step, op, this.titleOf),
      ),
      dependents: dependents.map((op) =>
        opSummary(stepOf.get(op.id)!, op, this.titleOf),
      ),
      project: {
        before: slot === undefined ? null : base.value(slot),
        after: slot === undefined ? null : onto.value(slot),
        ...(commits !== undefined && { commits }),
      },
      ...(slot !== undefined && { mine: head.value(slot) }),
      details,
      choices: canApply ? ['apply', 'skip'] : ['skip'],
      canApply,
      ...(refusal && { refusedBy: refusal.message }),
      position: { step: first.stepIndex + 1, steps: steps.length },
      message: this.messageOf(question, history, refusal),
    };
  }

  // What a question is about that the project no longer has: a card that
  // it deleted, or what a step did not find when it was made again.
  private missingOf(question: Question): Missing | undefined {
    if (question.reason !== 'missing') {
      return undefined;
    }
    if (question.failure) {
      return question.failure.missing;
    }
    return question.card !== undefined ? { card: question.card } : undefined;
  }

  // What the dialog shows for a question's reason.
  private async details(
    question: Question,
    history: GitHistory,
    refusal: Failure | undefined,
    commits: ProjectCommit[] | undefined,
  ): Promise<StopDetails> {
    const { base, onto, head } = this.input;
    const details: StopDetails = {};
    const slot = question.slot;
    if (question.reason === 'transitioned' && slot) {
      details.state = {
        base: stateName(base.value(slot)),
        mine: stateName(head.value(slot)),
        project: stateName(onto.value(slot)),
      };
    }
    const missing = this.missingOf(question);
    if (missing) {
      const title = missing.card && base.titleOf(missing.card);
      // The newest commit that changed it: the one that removed it, when
      // the project did
      const [removed] = commits ?? [];
      details.missing = {
        ...missing,
        ...(title && { title }),
        ...(removed && { removed }),
      };
    }
    if (question.reason === 'changed-in-project' && slot) {
      const sides = this.sides(history);
      await loadSlotTitles(slot, sides);
      Object.assign(details, await slotDetails(slot, sides));
    }
    if (refusal?.transition) {
      details.transition = refusal.transition;
    }
    return details;
  }

  // The project commits after the base that changed a slot, newest first:
  // those that changed its files, and of a card's state, only those that
  // changed the state.
  private async commitsOf(
    slot: SlotId,
    projectLog: CommitInfo[],
    history: GitHistory,
  ): Promise<ProjectCommit[]> {
    const paths = this.pathsOf(slot);
    let commits = touching(projectLog, paths);
    const card = parseCardSlot(slot);
    if (card?.part === 'state') {
      commits = await this.transitions(card.key, commits, history);
    }
    return commits.map(projectCommit);
  }

  // The project commits that removed what a step did not find, newest
  // first; none when the project still has it.
  private async removalsOf(
    missing: Missing,
    projectLog: CommitInfo[],
  ): Promise<ProjectCommit[]> {
    const { onto } = this.input;
    const slot =
      missing.card !== undefined
        ? cardSlot(
            missing.card,
            missing.attachment !== undefined
              ? `attachment:${missing.attachment}`
              : 'exists',
          )
        : missing.resource !== undefined
          ? resourceSlot(missing.resource)
          : undefined;
    if (slot === undefined) {
      return [];
    }
    const gone =
      missing.attachment === undefined && missing.card !== undefined
        ? !onto.has(missing.card)
        : onto.value(slot) === null;
    return gone
      ? touching(projectLog, this.pathsOf(slot)).map(projectCommit)
      : [];
  }

  // The commits, of those given, that changed the workflow state of a
  // card: its metadata differs in state from that of the commit before.
  private async transitions(
    key: string,
    commits: CommitInfo[],
    history: GitHistory,
  ): Promise<CommitInfo[]> {
    const { base, onto } = this.input;
    const files = [
      ...new Set(
        [base.folderOf(key), onto.folderOf(key)]
          .filter((folder): folder is string => folder !== undefined)
          .map((folder) => `${folder}/${CARD_METADATA_FILE}`),
      ),
    ];
    const reads = commits.flatMap((commit) =>
      [commit.hash, `${commit.hash}^`].flatMap((ref) =>
        files.map((path) => ({ ref, path })),
      ),
    );
    const texts = await history.readFiles(reads);
    // The state at a commit, from the first of the files it has
    const stateAt = (at: number) =>
      stateOf(texts.slice(at, at + files.length).find((text) => text) ?? null);
    return commits.filter((_commit, index) => {
      const at = index * 2 * files.length;
      return stateAt(at) !== stateAt(at + files.length);
    });
  }

  // The files and folders of the project that hold a slot.
  private pathsOf(slot: SlotId): string[] {
    const { base, onto } = this.input;
    const folders = (key: string) =>
      [base.folderOf(key), onto.folderOf(key)].filter(
        (folder): folder is string => folder !== undefined,
      );
    const card = parseCardSlot(slot);
    if (card) {
      const file =
        card.part === 'exists' ||
        card.part === 'subtree' ||
        card.part === 'parent'
          ? ''
          : card.part === 'content'
            ? `/${CARD_CONTENT_FILE}`
            : card.part.startsWith('attachment:')
              ? `/${ATTACHMENT_FOLDER}/${card.part.slice('attachment:'.length)}`
              : `/${CARD_METADATA_FILE}`;
      return folders(card.key).map((folder) => `${folder}${file}`);
    }
    const link = parseLinkSlot(slot);
    if (link) {
      return slotCards(slot).flatMap((key) =>
        folders(key).map((folder) => `${folder}/${CARD_METADATA_FILE}`),
      );
    }
    const name = parseResourceSlot(slot)?.name ?? parseTemplateSlot(slot);
    if (name) {
      return [base.resourceFolderOf(name), onto.resourceFolderOf(name)]
        .filter((folder): folder is string => folder !== undefined)
        .flatMap((folder) => [folder, `${folder}.json`]);
    }
    return slot.startsWith('settings:') ? [CONFIGURATION_FILE] : [];
  }

  private messageOf(
    question: Question,
    history: GitHistory,
    refusal?: Failure,
  ): string {
    const { base, onto } = this.input;
    const first = question.ops[0];
    switch (question.reason) {
      case 'transitioned': {
        const slot = question.slot!;
        const from = stateName(base.value(slot));
        const to = stateName(onto.value(slot));
        const card = this.cardText(question.card!);
        return from && to && from !== to
          ? `The project moved ${card} from ${from} to ${to} after the changeset started`
          : `The project transitioned ${card} after the changeset started`;
      }
      case 'changed-in-project':
        return slotMessage(question.slot!, this.sides(history));
      case 'missing': {
        const missing = this.missingOf(question);
        if (!missing) {
          break;
        }
        const what =
          missing.card !== undefined
            ? missing.attachment !== undefined
              ? `attachment "${missing.attachment}" of ${this.cardText(missing.card)}`
              : this.cardText(missing.card)
            : resourceText(missing.resource!);
        const text = `${what.charAt(0).toUpperCase()}${what.slice(1)} no longer exists in the project`;
        return question.failure
          ? `${describeOp(first.op, this.titleOf)} cannot be made again: ${text}`
          : text;
      }
    }
    if (question.id.startsWith('not-allowed:step:')) {
      return `The changes of "${first.step.message}" cannot be made again: ${refusal?.message}`;
    }
    return `${describeOp(first.op, this.titleOf)} cannot be made again: ${refusal?.message}`;
  }
}

// The project commits of a log that changed any of the files or folders.
function touching(log: CommitInfo[], paths: string[]): CommitInfo[] {
  return log.filter((commit) =>
    commit.files.some((file) =>
      paths.some((path) => file === path || file.startsWith(`${path}/`)),
    ),
  );
}

// A commit as a question shows it.
function projectCommit(commit: CommitInfo): ProjectCommit {
  return { sha: commit.hash, author: commit.author.name, at: commit.date };
}
