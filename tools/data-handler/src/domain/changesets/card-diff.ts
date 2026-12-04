// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  CardDiff,
  CardSnapshot,
  ContentLine,
  JsonValue,
} from '@cyberismo/model';
import type { GitHistory } from '../../infra/git/git-history.js';
import { compareText } from '../../shared/utils/common-utils.js';
import { CARD_CONTENT_FILE } from '../../state/cards/card-tree-scan.js';
import type { SlotReader } from './slots.js';

// The lines of a text, with LF line ends, without the empty one after a
// last line end.
function linesOf(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

/**
 * A card's content line by line, with the lines the changeset added and
 * removed, as git compares the two versions.
 * @param history Git history of the project.
 * @param before Object id and text of the content at the base, if any.
 * @param after Object id and text of the content at the head, if any.
 */
export async function contentLines(
  history: GitHistory,
  before: { oid: string; text: string } | undefined,
  after: { oid: string; text: string } | undefined,
): Promise<ContentLine[]> {
  const old = before ? linesOf(before.text) : [];
  const now = after ? linesOf(after.text) : [];
  const hunks =
    before && after
      ? await history.diffHunks(before.oid, after.oid)
      : [
          {
            from: { start: old.length > 0 ? 1 : 0, count: old.length },
            to: { start: now.length > 0 ? 1 : 0, count: now.length },
          },
        ];
  const lines: ContentLine[] = [];
  // Line numbers, from 1, of the next line of each side
  let i = 1;
  let j = 1;
  const same = (until: number) => {
    for (; i < until; i++, j++) {
      lines.push({ kind: 'same', text: old[i - 1], before: i, after: j });
    }
  };
  for (const { from, to } of hunks) {
    // A side with no lines in a hunk names the line before it
    same(from.count === 0 ? from.start + 1 : from.start);
    for (let n = 0; n < from.count; n++, i++) {
      lines.push({ kind: 'removed', text: old[i - 1], before: i });
    }
    j = to.count === 0 ? to.start + 1 : to.start;
    for (let n = 0; n < to.count; n++, j++) {
      lines.push({ kind: 'added', text: now[j - 1], after: j });
    }
  }
  same(old.length + 1);
  return lines;
}

/**
 * A changed card at the changeset's base and at its head, read from git:
 * its metadata and content, its attachments as object ids, and its content
 * line by line. Load the card's metadata in both readers first.
 * @param history Git history of the project.
 * @param readers The trees of the base and of the head.
 * @param key The card.
 */
export async function cardSnapshots(
  history: GitHistory,
  readers: { before: SlotReader; after: SlotReader },
  key: string,
): Promise<Pick<CardDiff, 'before' | 'after' | 'attachments' | 'content'>> {
  const sides = [readers.before, readers.after].map((reader) => ({
    reader,
    card: reader.card(key),
    metadata: reader.metadataOf(key),
  }));
  const read = sides.filter(({ card }) => card?.content !== undefined);
  const found = await history.readFiles(
    read.map(({ reader, card }) => ({
      ref: reader.ref,
      path: `${card!.folder}/${CARD_CONTENT_FILE}`,
    })),
  );
  const [before, after] = sides.map((side) => {
    const { card, metadata } = side;
    const at = read.indexOf(side);
    const text = at < 0 ? null : found[at];
    const snapshot: CardSnapshot | null = metadata
      ? {
          metadata: metadata as unknown as { [key: string]: JsonValue },
          content: (text ?? '').replace(/\r\n/g, '\n'),
        }
      : null;
    const content =
      card?.content !== undefined && text !== null
        ? { oid: card.content, text }
        : undefined;
    return { snapshot, content, attachments: card?.attachments };
  });
  const names = [
    ...new Set([
      ...(before.attachments?.keys() ?? []),
      ...(after.attachments?.keys() ?? []),
    ]),
  ].sort(compareText);
  return {
    before: before.snapshot,
    after: after.snapshot,
    content: await contentLines(history, before.content, after.content),
    attachments: names.map((name) => {
      const was = before.attachments?.get(name);
      const is = after.attachments?.get(name);
      return {
        name,
        ...(was !== undefined && { before: was }),
        ...(is !== undefined && { after: is }),
      };
    }),
  };
}
