// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import mime from 'mime-types';
import type {
  ActorRef,
  AttachmentContent,
  CardChange,
  CardDiff,
  ChangeList,
  Notice,
  Step,
  UnrecordedEdits,
} from '@cyberismo/model';
import {
  cardHistory,
  cardSlot,
  cardSnapshots,
  changeCounts,
  computeChangeList,
  markFingerprint,
  planRevert,
  reviewed,
  SlotReader,
  type CardChangeCore,
  type ChangeListCore,
  type Rebuilt,
  type RevertPlanned,
} from '../../domain/changesets/index.js';
import type {
  ChangeSetRecord,
  ChangeSetStore,
} from '../../infra/changesets/store.js';
import type { GitHistory } from '../../infra/git/git-history.js';
import {
  AttachmentNotFoundError,
  CardRevertError,
  CardUnchangedError,
  ReviewStaleError,
} from '../../shared/exceptions/index.js';
import { archiveRef } from './retire.js';

/** An attachment of a changed card: its bytes, name and media type. */
export interface ChangedAttachment extends AttachmentContent {
  fileName: string;
}

/** What the review of a project's changesets reads from. */
export interface ReviewContext {
  /** Git history of the project's main checkout. */
  history: GitHistory;
  store: ChangeSetStore;
  /** Prefix of the project now, which owns its local resources. */
  prefix(): string;
}

/** What the change list shows of a changeset that git does not tell. */
export interface LiveState {
  behind: boolean;
  updating: boolean;
  unrecordedEdits?: UnrecordedEdits;
}

/**
 * The review of a project's changesets: what each changes compared with
 * its base, card by card, the review marks of the cards, and the plan of
 * a card's revert. Reads git and the store only, so a changeset under an
 * update shows the branch it had before. The change list of a changeset is
 * made once per base, head and prefix, and kept.
 */
export class ChangeSetReview {
  private readonly lists = new Map<
    string,
    { key: string; list: ChangeListCore }
  >();

  constructor(private readonly context: ReviewContext) {}

  /**
   * The ref that holds the head of a changeset: its branch while it is
   * open, else its archive ref. Undefined for a merged changeset, whose
   * head is the merged commit.
   */
  public refOf(record: ChangeSetRecord): string | undefined {
    if (record.status === 'merged' && record.merged) {
      return undefined;
    }
    return record.status === 'active'
      ? `refs/heads/${record.branch}`
      : archiveRef(record);
  }

  /**
   * The head of a changeset: of its branch while it is open, else the
   * merged commit or the commit its archive ref keeps.
   */
  public async headOf(record: ChangeSetRecord): Promise<string> {
    const ref = this.refOf(record);
    return ref === undefined
      ? record.merged!.commit
      : this.context.history.resolveRef(ref);
  }

  /**
   * What a changeset changes, before its review marks are applied.
   * @param record The changeset.
   * @param checked Its steps and head, read already; else they are read.
   */
  public async list(
    record: ChangeSetRecord,
    checked?: { head: string; steps: Step[] },
  ): Promise<ChangeListCore> {
    const head = checked?.head ?? (await this.headOf(record));
    const prefix = this.context.prefix();
    const key = `${record.base}..${head}#${prefix}`;
    const cached = this.lists.get(record.id);
    if (cached?.key === key && !checked) {
      return cached.list;
    }
    const list = await computeChangeList(
      this.context.history,
      record.base,
      head,
      checked?.steps ?? (await this.stepsOf(record, head)),
      prefix,
    );
    this.lists.set(record.id, { key, list });
    return list;
  }

  // The steps of a changeset from its base to `head` that have a step file,
  // oldest first. A commit without one is not shown with ops.
  private async stepsOf(
    record: ChangeSetRecord,
    head: string,
  ): Promise<Step[]> {
    const journal = this.context.store.journal(record.id);
    const steps: Step[] = [];
    for (const commit of await this.context.history.commits(
      record.base,
      head,
    )) {
      const step = await journal.step(commit);
      if (step) steps.push(step);
    }
    return steps;
  }

  /**
   * The cards of a change list whose workflow state the project changed
   * after the changeset's base, and that an op of the changeset was made
   * on: an update asks about each of them.
   * @param record The changeset.
   * @param cards The changed cards to look at.
   * @param projectHead The project's last commit.
   */
  private async stateChanged(
    record: ChangeSetRecord,
    cards: CardChangeCore[],
    projectHead: string,
  ): Promise<Set<string>> {
    const keys = cards
      .filter((card) => card.ops.some((op) => !op.via))
      .map((card) => card.key);
    if (
      record.status !== 'active' ||
      projectHead === record.base ||
      keys.length === 0
    ) {
      return new Set();
    }
    const slots = keys.map((key) => cardSlot(key, 'state'));
    const { history } = this.context;
    const base = await SlotReader.at(history, record.base);
    const now = await SlotReader.at(history, projectHead);
    await base.load(slots);
    await now.load(slots);
    return new Set(
      keys.filter((key) => {
        const slot = cardSlot(key, 'state');
        return (
          base.has(key) && now.has(key) && base.value(slot) !== now.value(slot)
        );
      }),
    );
  }

  /**
   * The change list of a changeset: its changed configuration and cards,
   * with their review states, and the counts of each.
   * @param record The changeset.
   * @param live What git does not tell of it.
   * @param projectHead The project's last commit.
   */
  public async changeList(
    record: ChangeSetRecord,
    live: LiveState,
    projectHead: string,
  ): Promise<ChangeList> {
    const list = await this.list(record);
    const notices = await this.noticesOf(record, list);
    const cards = await this.reviewedCards(
      record,
      list,
      await this.stateChanged(record, list.cards, projectHead),
      notices,
    );
    const counts = changeCounts(cards, list.resources, list.settingsChanged);
    return {
      base: list.base,
      head: list.head,
      behind: live.behind,
      updating: live.updating,
      ...(live.unrecordedEdits && { unrecordedEdits: live.unrecordedEdits }),
      resources: list.resources,
      settingsChanged: list.settingsChanged,
      cards,
      steps: list.steps.length,
      reviewed: counts.reviewed,
      counts,
      notices,
    };
  }

  // What the changeset's rebuilds did differently, of the ops it still has:
  // a revert takes some away.
  private async noticesOf(
    record: ChangeSetRecord,
    list: ChangeListCore,
  ): Promise<Notice[]> {
    const ops = new Set(
      list.steps.flatMap((step) => step.ops.map((op) => op.id)),
    );
    return (await this.context.store.notices(record.id)).filter((notice) =>
      ops.has(notice.opId),
    );
  }

  /**
   * How many cards a changeset changes, and how many of them are marked
   * reviewed as they are now, counted as the change list counts them.
   */
  public async progress(
    record: ChangeSetRecord,
  ): Promise<{ reviewed: number; cards: number }> {
    const list = await this.list(record);
    const counts = changeCounts(
      await this.reviewedCards(record, list),
      [],
      false,
    );
    return { reviewed: counts.reviewed, cards: counts.cards };
  }

  // The cards of a change list with their review states and notices.
  private async reviewedCards(
    record: ChangeSetRecord,
    list: ChangeListCore,
    flagged: ReadonlySet<string> = new Set(),
    notices: Notice[] = [],
  ): Promise<CardChange[]> {
    const marks = await this.context.store.reviewMarks(record.id);
    return list.cards.map((card) =>
      reviewed(card, marks[card.key], flagged.has(card.key), notices),
    );
  }

  /**
   * A changed card at the changeset's base and at its head, with its
   * change, its content line by line and its history.
   * @throws CardUnchangedError if the changeset does not change the card.
   */
  public async cardDiff(
    record: ChangeSetRecord,
    key: string,
    projectHead: string,
  ): Promise<CardDiff> {
    const list = await this.list(record);
    const core = this.changeOf(record, list, key);
    const { history, store } = this.context;
    const before = await SlotReader.at(history, list.base);
    const after = await SlotReader.at(history, list.head);
    await before.load([], [key]);
    await after.load([], [key]);
    const mark = (await store.reviewMarks(record.id))[key];
    const change = reviewed(
      core,
      mark,
      (await this.stateChanged(record, [core], projectHead)).has(key),
      await this.noticesOf(record, list),
    );
    const events = (await store.reviewEvents(record.id)).filter(
      (event) => event.card === key,
    );
    return {
      change,
      ...(await cardSnapshots(history, { before, after }, key)),
      history: cardHistory(change, events, mark, await this.rebuilds(record)),
    };
  }

  /**
   * An attachment of a changed card, by its object id, as the card diff
   * gives it: at the base or at the head. Its media type comes from its
   * name.
   * @throws CardUnchangedError if the changeset does not change the card.
   * @throws AttachmentNotFoundError if the card diff has no attachment with
   *   that object id.
   */
  public async attachment(
    record: ChangeSetRecord,
    key: string,
    oid: string,
  ): Promise<ChangedAttachment> {
    const list = await this.list(record);
    this.changeOf(record, list, key);
    const { history } = this.context;
    for (const ref of [list.base, list.head]) {
      const reader = await SlotReader.at(history, ref);
      const attachments = reader.card(key)?.attachments ?? new Map();
      for (const [fileName, found] of attachments) {
        if (found === oid) {
          return {
            fileBuffer: await history.readBlob(oid),
            fileName,
            mimeType: mime.lookup(fileName) || 'application/octet-stream',
          };
        }
      }
    }
    throw AttachmentNotFoundError.byObjectId(key, oid);
  }

  // The rebuilds of a changeset that are known: its last update, and its
  // reverts, from the log of the ops they left out.
  private async rebuilds(record: ChangeSetRecord): Promise<Rebuilt[]> {
    const reverts = new Set(
      (await this.context.store.dropped(record.id))
        .filter((dropped) => dropped.why === 'reverted')
        .map((dropped) => dropped.at),
    );
    return [
      ...(record.updatedAt !== undefined
        ? [{ at: record.updatedAt, cause: 'update' as const }]
        : []),
      ...[...reverts].map((at) => ({ at, cause: 'revert' as const })),
    ];
  }

  /**
   * Marks a changed card reviewed as it is now, or takes its mark back.
   * Call holding the store's turn.
   * @param seen The fingerprint of the change the reviewer saw; when it is
   *   given, a card changed since is not marked.
   * @returns whether a mark was given or taken back.
   * @throws CardUnchangedError if the changeset does not change the card,
   *   and it has no mark to take back.
   * @throws ReviewStaleError if the card changed after the reviewer saw it.
   */
  public async mark(
    record: ChangeSetRecord,
    key: string,
    isReviewed: boolean,
    actor: ActorRef,
    seen?: string,
  ): Promise<boolean> {
    const { store } = this.context;
    const list = await this.list(record);
    const change = list.cards.find((card) => card.key === key);
    const marks = await store.reviewMarks(record.id);
    const at = new Date().toISOString();
    if (isReviewed) {
      if (!change) {
        throw new CardUnchangedError(record.id, key);
      }
      if (seen !== undefined && seen !== change.fingerprint) {
        throw new ReviewStaleError(record.id, key);
      }
      marks[key] = { fingerprint: markFingerprint(change), at, by: actor };
    } else if (marks[key]) {
      delete marks[key];
    } else if (!change) {
      throw new CardUnchangedError(record.id, key);
    } else {
      return false;
    }
    await store.saveReviewMarks(record.id, marks, [
      {
        card: key,
        action: isReviewed ? 'reviewed' : 'unreviewed',
        at,
        by: actor,
      },
    ]);
    return true;
  }

  /**
   * Takes away the review mark of a reverted card. Call holding the store's
   * turn.
   */
  public async clearMark(
    record: ChangeSetRecord,
    key: string,
    actor: ActorRef,
  ): Promise<void> {
    const { store } = this.context;
    const marks = await store.reviewMarks(record.id);
    if (!marks[key]) {
      return;
    }
    delete marks[key];
    await store.saveReviewMarks(record.id, marks, [
      { card: key, action: 'cleared', at: new Date().toISOString(), by: actor },
    ]);
  }

  /**
   * Plans the revert of one card of a change list.
   * @throws CardUnchangedError if the changeset neither changes the card
   *   nor made an op on it.
   * @throws CardRevertError if the card changed only through an op on
   *   another card.
   */
  public plan(
    record: ChangeSetRecord,
    list: ChangeListCore,
    key: string,
  ): RevertPlanned {
    const planned = planRevert(
      list.steps,
      list.head,
      key,
      list.cards.find((card) => card.key === key),
      new Set(list.cards.map((card) => card.key)),
      (cardKey) => list.titles.get(cardKey),
    );
    if (!planned) {
      throw new CardUnchangedError(record.id, key);
    }
    if ('via' in planned) {
      const { via } = planned;
      throw new CardRevertError(key, {
        op: via.summary,
        card: via.via?.card ?? via.card?.key ?? '',
      });
    }
    return planned;
  }

  // The change of one card.
  private changeOf(
    record: ChangeSetRecord,
    list: ChangeListCore,
    key: string,
  ): CardChangeCore {
    const change = list.cards.find((card) => card.key === key);
    if (!change) {
      throw new CardUnchangedError(record.id, key);
    }
    return change;
  }
}
