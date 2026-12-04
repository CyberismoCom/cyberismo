// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  CardChange,
  CardMetadata,
  ChangeCounts,
  JsonValue,
  LinkRef,
  OpSummary,
  ResourceChange,
  Step,
} from '@cyberismo/model';
import type { GitHistory } from '../../infra/git/git-history.js';
import { CONFIGURATION_FILE } from '../../infra/paths/project-paths.js';
import { compareText } from '../../shared/utils/common-utils.js';
import { cardFileOf, resourceFileOf } from './card-paths.js';
import { opSummary } from './describe.js';
import { canonicalJson, sha1 } from './slot-ids.js';
import { SlotReader, type TreeCard } from './slots.js';

/** A card change before its review marks and the project's state are known. */
export type CardChangeCore = Omit<
  CardChange,
  'reviewed' | 'review' | 'stateChangedInProject' | 'notices'
>;

/** What a changeset changes, before its review marks are applied. */
export interface ChangeListCore {
  base: string;
  head: string;
  /** Changed cards, by path. */
  cards: CardChangeCore[];
  /** Changed resource files, by path. */
  resources: ResourceChange[];
  settingsChanged: boolean;
  /** The steps the list was made from, oldest first. */
  steps: Step[];
  /**
   * Titles of the changed cards and of the cards the ops name: at the head,
   * or at the base for a card gone since.
   */
  titles: ReadonlyMap<string, string>;
}

// Metadata that every write changes, or that the change shows apart
const IGNORED_FIELDS = new Set(['lastUpdated', 'links', 'rank']);

// Whether two maps hold the same entries.
function sameEntries(a: Map<string, string>, b: Map<string, string>) {
  return (
    a.size === b.size && [...a].every(([key, value]) => b.get(key) === value)
  );
}

// Whether what a card is, or where it is, differs between two trees. A card
// whose folder changed only because a card above it moved does not differ.
function differs(before?: Readonly<TreeCard>, after?: Readonly<TreeCard>) {
  return (
    !before ||
    !after ||
    before.metadata !== after.metadata ||
    before.content !== after.content ||
    before.container !== after.container ||
    before.parent !== after.parent ||
    !sameEntries(before.attachments, after.attachments)
  );
}

// The parent of a card, as a change shows it: its key, 'root' at the root of
// the project, or the template's name at the root of a template.
function parentName(reader: SlotReader, card: Readonly<TreeCard>): string {
  if (card.parent !== undefined) {
    return card.parent;
  }
  const container = reader.containerOf(card.key);
  return container === undefined || container === 'project'
    ? 'root'
    : container;
}

// Metadata read from JSON holds JSON values only.
function fieldDiff(
  before: CardMetadata | undefined,
  after: CardMetadata | undefined,
): CardChange['fields'] {
  const names = new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ]);
  return [...names]
    .filter((name) => !IGNORED_FIELDS.has(name))
    .sort(compareText)
    .flatMap((name) => {
      const was = (before?.[name] ?? null) as JsonValue;
      const is = (after?.[name] ?? null) as JsonValue;
      return canonicalJson(was) === canonicalJson(is)
        ? []
        : [{ name, before: was, after: is }];
    });
}

function linkDiff(
  before: LinkRef[] = [],
  after: LinkRef[] = [],
): CardChange['links'] {
  const key = (link: LinkRef) =>
    canonicalJson([link.linkType, link.cardKey, link.linkDescription ?? '']);
  const had = new Set(before.map(key));
  const has = new Set(after.map(key));
  return {
    added: after.filter((link) => !had.has(key(link))),
    removed: before.filter((link) => !has.has(key(link))),
  };
}

function attachmentDiff(
  before: Map<string, string> = new Map(),
  after: Map<string, string> = new Map(),
): CardChange['attachments'] {
  const names = [...new Set([...before.keys(), ...after.keys()])].sort(
    compareText,
  );
  return {
    added: names.filter((name) => !before.has(name)),
    removed: names.filter((name) => !after.has(name)),
    changed: names.filter(
      (name) =>
        before.has(name) &&
        after.has(name) &&
        before.get(name) !== after.get(name),
    ),
  };
}

// The ops of each card, oldest first: those on the card or that created
// it, and those that changed it through their hooks or cascades (`via`).
function opsByCard(
  steps: Step[],
  titleOf: (key: string) => string | undefined,
): Map<string, OpSummary[]> {
  const byCard = new Map<string, OpSummary[]>();
  const add = (key: string, summary: OpSummary) => {
    const ops = byCard.get(key);
    if (ops) ops.push(summary);
    else byCard.set(key, [summary]);
  };
  for (const step of steps) {
    for (const op of step.ops) {
      if (op.kind === 'system.migrate') continue;
      const summary = opSummary(step, op, titleOf);
      const primary = new Set([...op.cards, ...op.creates]);
      for (const key of primary) add(key, summary);
      const via = {
        op: op.id,
        kind: op.kind,
        ...(op.cards[0] !== undefined && { card: op.cards[0] }),
      };
      for (const key of new Set([
        ...op.observed.updated,
        ...op.observed.removed,
      ])) {
        if (!primary.has(key)) add(key, { ...summary, via });
      }
    }
  }
  return byCard;
}

/**
 * The fingerprint of a card's change: what the changeset does to the card,
 * with the content and the attachments it changes, as they are before and
 * after, so that a card changed again has another one. Its ops, its paths
 * and its review are left out, and so is what the changeset leaves as it
 * is, such as content it does not change: an update in which the project
 * changed only that, or moved a card above it, keeps it.
 */
export function changeFingerprint(
  change: Omit<CardChangeCore, 'fingerprint'>,
  before?: Readonly<TreeCard>,
  after?: Readonly<TreeCard>,
): string {
  const files = [...change.attachments.added, ...change.attachments.changed]
    .sort(compareText)
    .map((name) => [name, after?.attachments.get(name) ?? null]);
  return sha1(
    canonicalJson({
      kind: change.kind,
      template: change.template ?? null,
      parent: change.parent ?? null,
      fields: change.fields,
      contentChanged: change.contentChanged,
      reordered: change.reordered,
      links: change.links,
      attachments: change.attachments,
      content: change.contentChanged
        ? [before?.content ?? null, after?.content ?? null]
        : null,
      files,
    }),
  );
}

// What a changeset does to one card; undefined when only bookkeeping, such
// as 'lastUpdated', differs.
function cardChange(
  key: string,
  readers: { before: SlotReader; after: SlotReader },
  ops: OpSummary[],
): CardChangeCore | undefined {
  const { before: base, after: head } = readers;
  const was = base.card(key);
  const is = head.card(key);
  const before = base.metadataOf(key);
  const after = head.metadataOf(key);
  if (!before && !after) {
    return undefined;
  }
  const beforeParent = was && before ? parentName(base, was) : undefined;
  const afterParent = is && after ? parentName(head, is) : undefined;
  const kind: CardChange['kind'] = !before
    ? 'created'
    : !after
      ? 'deleted'
      : beforeParent !== afterParent
        ? 'moved'
        : 'modified';
  const container = (after && head.containerOf(key)) ?? base.containerOf(key);
  const fields = fieldDiff(before, after);
  const links = linkDiff(before?.links, after?.links);
  const attachments = attachmentDiff(was?.attachments, is?.attachments);
  const contentChanged = (was?.content ?? null) !== (is?.content ?? null);
  const reordered =
    kind !== 'created' && kind !== 'deleted' && before?.rank !== after?.rank;
  const reviewable =
    kind !== 'modified' ||
    fields.length > 0 ||
    contentChanged ||
    reordered ||
    links.added.length + links.removed.length > 0 ||
    attachments.added.length +
      attachments.removed.length +
      attachments.changed.length >
      0;
  if (!reviewable) {
    return undefined;
  }
  const folder = (after ? is : was)!.folder;
  const change: Omit<CardChangeCore, 'fingerprint'> = {
    key,
    ...(container !== undefined &&
      container !== 'project' && { template: container }),
    kind,
    title: String((after ?? before)!.title ?? ''),
    path: folder,
    ...(was && is && was.folder !== is.folder && { previousPath: was.folder }),
    ...(kind === 'moved' && {
      parent: { before: beforeParent!, after: afterParent! },
    }),
    fields,
    contentChanged,
    reordered,
    links,
    attachments,
    ops,
  };
  return {
    ...change,
    fingerprint: changeFingerprint(change, was, is),
  };
}

/**
 * What a changeset changes, from git alone: each card whose files differ
 * between its base and its head, keyed by card key, so that a card moved
 * between a template and the project, an attachment changed in place, and
 * a card deleted beside a similar new one are all seen for what they are.
 * A card where only bookkeeping differs is left out. Each card has the ops
 * of the steps that made or changed it, with their actor and time.
 * @param history Git history of the project, or of a worktree of it.
 * @param base Commit the changeset starts from.
 * @param head Head of the changeset's branch.
 * @param steps The changeset's steps from its base to its head, oldest first.
 * @param prefix Prefix of the project, which owns its local resources.
 */
export async function computeChangeList(
  history: GitHistory,
  base: string,
  head: string,
  steps: Step[],
  prefix: string,
): Promise<ChangeListCore> {
  const before = await SlotReader.at(history, base);
  const after = head === base ? before : await SlotReader.at(history, head);
  const keys = [...new Set([...before.cardKeys(), ...after.cardKeys()])].filter(
    (key) => differs(before.card(key), after.card(key)),
  );
  // Titles of the cards the ops name, for their summaries
  const named = steps.flatMap((step) =>
    step.ops.flatMap((op) => [...op.cards, ...op.creates]),
  );
  await before.load([], [...keys, ...named]);
  await after.load([], [...keys, ...named]);
  const titles = new Map<string, string>();
  for (const key of new Set([...keys, ...named])) {
    const title = after.titleOf(key) ?? before.titleOf(key);
    if (title !== undefined) titles.set(key, title);
  }
  const ops = opsByCard(steps, (key) => titles.get(key));
  const cards = keys
    .flatMap(
      (key) => cardChange(key, { before, after }, ops.get(key) ?? []) ?? [],
    )
    .sort((a, b) => compareText(a.path, b.path));

  const resources: ResourceChange[] = [];
  let settingsChanged = false;
  for (const file of await history.changedFiles(base, head)) {
    if (file.path === CONFIGURATION_FILE || file.from === CONFIGURATION_FILE) {
      settingsChanged = true;
      continue;
    }
    // Cards are listed by key above; files beside cards are no resource's
    const paths = [file.path, ...(file.from !== undefined ? [file.from] : [])];
    if (paths.some((path) => cardFileOf(path) || !path.startsWith('.cards/'))) {
      continue;
    }
    const name = resourceFileOf(file.path, prefix)?.name;
    resources.push({
      path: file.path,
      status: file.status === 'T' ? 'M' : file.status,
      ...(file.from !== undefined && { previousPath: file.from }),
      ...(name !== undefined && { name }),
    });
  }
  resources.sort((a, b) => compareText(a.path, b.path));
  return { base, head, cards, resources, settingsChanged, steps, titles };
}

/**
 * How many changes of each kind and review state a change list has: the
 * one count that the list's header and filters show.
 */
export function changeCounts(
  cards: CardChange[],
  resources: ResourceChange[],
  settingsChanged: boolean,
): ChangeCounts {
  const counts: ChangeCounts = {
    cards: cards.length,
    created: 0,
    modified: 0,
    moved: 0,
    deleted: 0,
    reviewed: 0,
    changedAfterReview: 0,
    notReviewed: 0,
    stateChangedInProject: 0,
    configuration: resources.length + (settingsChanged ? 1 : 0),
  };
  for (const card of cards) {
    counts[card.kind]++;
    if (card.review === 'reviewed') counts.reviewed++;
    else if (card.review === 'changed-after-review')
      counts.changedAfterReview++;
    else counts.notReviewed++;
    if (card.stateChangedInProject) counts.stateChangedInProject++;
  }
  return counts;
}
