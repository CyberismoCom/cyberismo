// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { DiffHunk } from '../../infra/git/git-history.js';

/** Lines of one part of a text, on each side of a three-way change. */
export interface OverlappingChange {
  base: string[];
  mine: string[];
  project: string[];
}

type Side = 'mine' | 'project';

// A hunk as lines of the base, from 0, with its end left out. A hunk that
// removes no line sits between two lines, and has no lines.
interface Span {
  side: Side;
  hunk: DiffHunk;
  from: number;
  to: number;
}

function spanOf(side: Side, hunk: DiffHunk): Span {
  const from = hunk.from.count === 0 ? hunk.from.start : hunk.from.start - 1;
  return { side, hunk, from, to: from + hunk.from.count };
}

// How many lines a hunk adds, less those it removes.
function growth(hunk: DiffHunk): number {
  return hunk.to.count - hunk.from.count;
}

/**
 * The parts of a text that both the changeset and the project changed from
 * the base, with the lines each side has there. Hunks that touch or overlap
 * on the base are one part; a part changed by one side alone is left out.
 * @param texts The text at the base, in the changeset and in the project.
 * @param hunks How the changeset's text and the project's differ from the
 *   base.
 */
export function overlappingChanges(
  texts: { base: string; mine: string; project: string },
  hunks: { mine: DiffHunk[]; project: DiffHunk[] },
): OverlappingChange[] {
  const lines = {
    base: texts.base.split('\n'),
    mine: texts.mine.split('\n'),
    project: texts.project.split('\n'),
  };
  const spans = [
    ...hunks.mine.map((hunk) => spanOf('mine', hunk)),
    ...hunks.project.map((hunk) => spanOf('project', hunk)),
  ].sort((a, b) => a.from - b.from || a.to - b.to);

  // Runs of spans that overlap or touch, in base order
  const groups: Span[][] = [];
  let end = -1;
  for (const span of spans) {
    const group = groups[groups.length - 1];
    if (group && span.from <= end) {
      group.push(span);
      end = Math.max(end, span.to);
    } else {
      groups.push([span]);
      end = span.to;
    }
  }

  const changes: OverlappingChange[] = [];
  const before: Record<Side, number> = { mine: 0, project: 0 };
  for (const group of groups) {
    const from = group[0].from;
    const to = Math.max(...group.map((span) => span.to));
    const inside: Record<Side, number> = { mine: 0, project: 0 };
    for (const span of group) inside[span.side] += growth(span.hunk);
    if (
      group.some((span) => span.side === 'mine') &&
      group.some((span) => span.side === 'project')
    ) {
      const sideLines = (side: Side) =>
        lines[side].slice(
          from + before[side],
          to + before[side] + inside[side],
        );
      changes.push({
        base: lines.base.slice(from, to),
        mine: sideLines('mine'),
        project: sideLines('project'),
      });
    }
    before.mine += inside.mine;
    before.project += inside.project;
  }
  return changes;
}
