// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The human-readable output of the 'changeset' commands.

import type {
  ActorRef,
  CardChange,
  CardDiff,
  CardPlace,
  ChangeList,
  ChangeSetInfo,
  ContentLine,
  JsonValue,
  LinkRef,
  MergeResult,
  Notice,
  OpSummary,
  ReviewState,
  RevertPlan,
  StopDetails,
  StopQuestion,
  UnrecordedEdits,
  UpdateResult,
} from '@cyberismo/model';

// Lines of context around the changed lines of a card's content.
const CONTEXT_LINES = 2;

// Who made a change: an agent with the person it acts for.
function who(actor: ActorRef): string {
  return actor.agent ? `${actor.agent.name} for ${actor.name}` : actor.name;
}

// One change made in a changeset, with its time and who made it.
function opLine(op: OpSummary): string {
  const via = op.via
    ? ` (through ${op.via.kind}${op.via.card ? ` on ${op.via.card}` : ''})`
    : '';
  return `${op.at} ${who(op.actor)}: ${op.summary}${via}`;
}

// One change, with the card it was made to, if any.
function opOnCard(op: OpSummary): string {
  return op.card
    ? `${opLine(op)} [${op.card.key} ${op.card.title}]`
    : opLine(op);
}

const indent = (lines: string[], by = '  ') => lines.map((line) => by + line);

// A value of a question's details: JSON, or 'none' where it is absent.
function value(json: JsonValue | undefined): string {
  return json === null || json === undefined ? 'none' : JSON.stringify(json);
}

// A value at the changeset's base, in the changeset and in the project.
function sides<T>(
  name: string,
  three: { base: T; mine: T; project: T },
  show: (side: T) => string,
): string {
  return `${name}: ${show(three.base)} at the base, ${show(three.mine)} in the changeset, ${show(three.project)} in the project`;
}

const present = (has: boolean) => (has ? 'present' : 'absent');
const orNone = (text: string | null) => text ?? 'none';
const oid = (id: string | null) => (id ? id.slice(0, 8) : 'none');

// Where a card is: under which card, in the project or in a template.
function place(at: CardPlace | null): string {
  if (!at) {
    return 'none';
  }
  const where = at.card ? `under ${at.card}` : 'at the root';
  return at.template ? `${where} of template ${at.template}` : where;
}

// What the details of a question show.
function detailLines(details: StopDetails): string[] {
  const lines: string[] = [];
  if (details.state) {
    lines.push(sides('State', details.state, orNone));
  }
  if (details.field) {
    lines.push(sides(`Field ${details.field.name}`, details.field, value));
  }
  for (const hunk of details.content ?? []) {
    lines.push('Content changed on both sides:');
    for (const [name, side] of [
      ['At the base', hunk.base],
      ['In the changeset', hunk.mine],
      ['In the project', hunk.project],
    ] as const) {
      lines.push(`  ${name}:`, ...indent(side, '    | '));
    }
  }
  if (details.label) {
    lines.push(sides(`Label ${details.label.name}`, details.label, present));
  }
  if (details.link) {
    const { from, linkType, to, description } = details.link;
    const named = description ? ` "${description}"` : '';
    lines.push(
      sides(`Link ${from} ${linkType} ${to}${named}`, details.link, present),
    );
  }
  if (details.attachment) {
    lines.push(
      sides(`Attachment ${details.attachment.name}`, details.attachment, oid),
    );
  }
  if (details.parent) {
    lines.push(sides('Place', details.parent, place));
  }
  if (details.subtree) {
    const { added, changed, removed } = details.subtree;
    const parts = [
      added.length ? `added ${added.join(', ')}` : '',
      changed.length ? `changed ${changed.join(', ')}` : '',
      removed.length ? `removed ${removed.join(', ')}` : '',
    ].filter(Boolean);
    lines.push(`The project changed the cards under it: ${parts.join('; ')}`);
  }
  if (details.resource) {
    const { name, key } = details.resource;
    lines.push(
      sides(`Resource ${name}${key ? ` ${key}` : ''}`, details.resource, value),
    );
  }
  if (details.setting) {
    lines.push(
      sides(`Setting ${details.setting.name}`, details.setting, value),
    );
  }
  if (details.missing) {
    const { card, title, attachment, resource, removed } = details.missing;
    const what = [
      card ? `card ${card}${title ? ` (${title})` : ''}` : '',
      attachment ? `attachment ${attachment}` : '',
      resource ? `resource ${resource}` : '',
    ].filter(Boolean);
    const by = removed
      ? `, removed by ${removed.author} at ${removed.at} in ${removed.sha}`
      : '';
    lines.push(`Missing in the project: ${what.join(', ')}${by}`);
  }
  if (details.transition) {
    const { name, from, to } = details.transition;
    lines.push(`Transition ${name}, from ${from} to ${to}`);
  }
  return lines;
}

// A question of a stopped update or revert, with what answers it.
function questionLines(question: StopQuestion): string[] {
  const { step, steps } = question.position;
  const choices = question.canApply
    ? question.choices.join(', ')
    : `${question.choices.filter((choice) => choice !== 'apply').join(', ')}${
        question.refusedBy ? ` (apply is refused: ${question.refusedBy})` : ''
      }`;
  const commits = question.project.commits ?? [];
  return [
    `Change ${step} of ${steps}: ${question.message}`,
    ...indent([
      `Question: ${question.id}`,
      'The changes it covers:',
      ...indent(question.ops.map(opOnCard)),
      ...detailLines(question.details),
      ...(commits.length
        ? [
            'Made in the project by:',
            ...indent(commits.map((c) => `${c.at} ${c.author} (${c.sha})`)),
          ]
        : []),
      ...(question.dependents.length
        ? [
            'Skipping it also skips:',
            ...indent(question.dependents.map(opOnCard)),
          ]
        : []),
      `Choices: ${choices}`,
    ]),
  ];
}

// How to answer the questions of a stopped update or revert.
function answerHint(questions: StopQuestion[], how: RunAgain): string[] {
  const flags = questions.some((question) => question.canApply)
    ? '--apply <question> or --skip <question>'
    : '--skip <question>';
  const [first] = questions;
  const example = first.canApply ? first.choices[0] : 'skip';
  return [
    `Answer each question with ${flags}, and run it again, for example:`,
    `  ${how.command} --${example} ${first.id}`,
    ...(how.cancel
      ? [`To forget the answers given so far: ${how.cancel}`]
      : []),
  ];
}

/** What a stopped update or revert is run again with. */
export interface RunAgain {
  /** The command that answers its questions. */
  command: string;
  /** The command that forgets the answers, if they are kept. */
  cancel?: string;
}

const NOTICES: Record<Notice['kind'], string> = {
  'hooks-diverged': 'A change set off other changes than when it was made',
  'fresh-key': 'A card was created with a new key',
  'unused-key': 'A card that was created before was not created again',
};

/**
 * What an update or a revert did; a stop shows its questions and how to
 * answer them, and a failure why.
 * @param done What a completed one did.
 */
export function updateResultLines(
  result: UpdateResult,
  id: string,
  done: string,
  how: RunAgain,
): string[] {
  switch (result.status) {
    case 'up-to-date':
      return [`Changeset ${id} is up to date with the project`];
    case 'failed':
      return [result.message];
    case 'stopped': {
      return [
        `Changeset ${id} is as it was: ${result.questions.length} question(s) to answer, in the order of its changes.`,
        '',
        ...result.questions.flatMap((question) => [
          ...questionLines(question),
          '',
        ]),
        ...answerHint(result.questions, how),
      ];
    }
    case 'updated': {
      const { counts, notices, problems, policyChecks } = result;
      return [
        done,
        `Changes made again: ${counts.replayed} (${counts.asRecorded} as recorded, ${counts.applied} applied); ${counts.alreadyInProject} already in the project; ${counts.skipped} skipped`,
        ...notices.map(
          (notice) => `${NOTICES[notice.kind]}: ${notice.cards.join(', ')}`,
        ),
        ...(problems.validation.length
          ? [
              'Validation errors that the project does not have; they stop a merge:',
              ...indent(problems.validation),
            ]
          : []),
        ...(problems.logic.length
          ? [
              'Logic errors that the project does not have; they stop a merge:',
              ...indent(problems.logic),
            ]
          : []),
        ...(policyChecks.length
          ? [
              'Policy checks that fail now and passed before:',
              ...indent(
                policyChecks.map(
                  (check) => `${check.card}: ${check.category}: ${check.title}`,
                ),
              ),
            ]
          : []),
      ];
    }
  }
}

// Whether a changeset has changes that no step records.
function hasUnrecorded(edits: UnrecordedEdits | undefined): boolean {
  return !!edits && (edits.dirty || edits.commits.length > 0);
}

/**
 * The changes that no step records, which block update, merge and revert:
 * the files with edits, then the commits.
 */
export function unrecordedLines(edits: UnrecordedEdits | undefined): string[] {
  if (!edits || !hasUnrecorded(edits)) {
    return [];
  }
  return [
    ...edits.files.map((file) => `  ${file}`),
    ...edits.commits.map((commit) => `  commit ${commit}`),
  ];
}

/** One changeset in the list; `*` marks the asker's active one. */
export function changeSetLine(info: ChangeSetInfo): string {
  const notes = [
    info.status !== 'active' ? info.status : '',
    `${info.reviewProgress.reviewed} of ${info.reviewProgress.cards} reviewed`,
    info.behind ? 'behind the project' : '',
    info.updating ? 'updating' : '',
    hasUnrecorded(info.unrecordedEdits)
      ? 'has changes not made through Cyberismo'
      : '',
  ].filter(Boolean);
  return `${info.active ? '*' : ' '} ${info.id}  ${info.title}  (${notes.join(', ')})`;
}

const REVIEW_MARKS: Record<ReviewState, string> = {
  reviewed: '✓',
  'changed-after-review': '!',
  'not-reviewed': ' ',
};

const REVIEW_TEXT: Record<ReviewState, string> = {
  reviewed: 'reviewed',
  'changed-after-review': 'changed after review',
  'not-reviewed': 'not reviewed',
};

// What changed in a card that was modified or moved.
function changedParts(card: CardChange): string[] {
  if (card.kind === 'created' || card.kind === 'deleted') {
    return [];
  }
  return [
    ...card.fields.map((field) => field.name),
    ...(card.contentChanged ? ['content'] : []),
    ...(card.parent ? ['parent'] : []),
    ...(card.reordered ? ['rank'] : []),
    ...(card.links.added.length + card.links.removed.length ? ['links'] : []),
    ...(card.attachments.added.length +
    card.attachments.removed.length +
    card.attachments.changed.length
      ? ['attachments']
      : []),
  ];
}

/** What a changeset changes: its configuration, then card by card. */
export function changeListLines(id: string, list: ChangeList): string[] {
  const { counts } = list;
  const kinds = (['created', 'modified', 'moved', 'deleted'] as const)
    .filter((kind) => counts[kind] > 0)
    .map((kind) => `${counts[kind]} ${kind}`);
  const lines = [
    `Changeset ${id}: ${counts.cards} changed card(s)${kinds.length ? ` (${kinds.join(', ')})` : ''}, ${counts.configuration} configuration change(s); ${counts.reviewed} of ${counts.cards} reviewed`,
  ];
  if (list.behind) {
    lines.push(
      'The project changed after the base: update the changeset before merging it',
    );
  }
  if (list.updating) {
    lines.push('An update of the changeset is running');
  }
  if (hasUnrecorded(list.unrecordedEdits)) {
    lines.push(
      'Changes not made through Cyberismo:',
      ...unrecordedLines(list.unrecordedEdits),
    );
  }
  if (list.resources.length || list.settingsChanged) {
    lines.push(
      'Configuration:',
      ...list.resources.map(
        (resource) =>
          `  ${resource.status} ${resource.previousPath ? `${resource.previousPath} -> ` : ''}${resource.path}`,
      ),
      ...(list.settingsChanged ? ['  M project settings'] : []),
    );
  }
  if (list.cards.length) {
    lines.push(
      'Cards:',
      ...list.cards.map((card) => {
        const parts = changedParts(card);
        return [
          ` ${REVIEW_MARKS[card.review]}`,
          card.kind.padEnd(8),
          card.key,
          card.title,
          parts.length ? `(${parts.join(', ')})` : '',
          card.stateChangedInProject ? '[transitioned in the project]' : '',
        ]
          .filter(Boolean)
          .join('  ');
      }),
      '(✓ reviewed, ! changed after review)',
    );
  }
  return lines;
}

// A link of a card.
function linkText(link: LinkRef): string {
  const named = link.linkDescription ? ` "${link.linkDescription}"` : '';
  return `${link.linkType} ${link.cardKey}${named}`;
}

// The changed lines of a card's content, with a few lines around them.
function contentLines(lines: ContentLine[]): string[] {
  const near = new Set<number>();
  lines.forEach((line, index) => {
    if (line.kind !== 'same') {
      for (let at = index - CONTEXT_LINES; at <= index + CONTEXT_LINES; at++) {
        near.add(at);
      }
    }
  });
  const shown: string[] = [];
  lines.forEach((line, index) => {
    if (!near.has(index)) {
      // One mark for each run of lines left out
      if (index === 0 || near.has(index - 1)) {
        shown.push('  ...');
      }
      return;
    }
    const mark =
      line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' ';
    shown.push(`  ${mark} ${line.text}`);
  });
  return shown;
}

/** How a changeset changes one card, and how to mark it reviewed. */
export function cardDiffLines(id: string, diff: CardDiff): string[] {
  const card = diff.change;
  const lines = [
    `${card.kind} ${card.key} ${card.title}`,
    `Path: ${card.path}${card.previousPath ? ` (was ${card.previousPath})` : ''}`,
    `Review: ${REVIEW_TEXT[card.review]}`,
    `Fingerprint: ${card.fingerprint}`,
  ];
  if (card.stateChangedInProject) {
    lines.push(
      'The project transitioned the card after the base: an update asks about each change to it',
    );
  }
  if (card.fields.length) {
    lines.push(
      'Fields:',
      ...card.fields.map(
        (field) =>
          `  ${field.name}: ${value(field.before)} -> ${value(field.after)}`,
      ),
    );
  }
  if (card.parent) {
    lines.push(`Parent: ${card.parent.before} -> ${card.parent.after}`);
  }
  if (card.links.added.length || card.links.removed.length) {
    lines.push(
      'Links:',
      ...card.links.added.map((link) => `  + ${linkText(link)}`),
      ...card.links.removed.map((link) => `  - ${linkText(link)}`),
    );
  }
  const { added, removed, changed } = card.attachments;
  if (added.length || removed.length || changed.length) {
    lines.push(
      'Attachments:',
      ...added.map((name) => `  + ${name}`),
      ...removed.map((name) => `  - ${name}`),
      ...changed.map((name) => `  ~ ${name}`),
    );
  }
  const content = contentLines(diff.content);
  if (content.length) {
    lines.push('Content:', ...content);
  }
  if (diff.history.length) {
    lines.push(
      'History:',
      ...diff.history.map((entry) => {
        switch (entry.kind) {
          case 'op':
            return `  ${opLine(entry.op)}`;
          case 'reviewed':
            return `  ${entry.at} ${who(entry.by)}: marked reviewed`;
          case 'unreviewed':
            return `  ${entry.at} ${who(entry.by)}: took the review mark back`;
          case 'review-cleared':
            return `  ${entry.at} ${who(entry.by)}: reverted, taking the review mark away`;
          case 'review-lapsed':
            return `  ${entry.at} review mark lapsed: the card changed after review`;
        }
      }),
    );
  }
  if (card.review !== 'reviewed') {
    lines.push(
      `To mark it reviewed as shown: cyberismo changeset review ${id} ${card.key} ${card.fingerprint}`,
    );
  }
  return lines;
}

/** What a revert of a card would undo, and how to go on with it. */
export function revertPlanLines(
  id: string,
  cardKey: string,
  plan: RevertPlan,
): string[] {
  return [
    `Reverting ${cardKey} drops these changes:`,
    ...indent(plan.drop.map(opOnCard)),
    ...(plan.dependents.length
      ? [
          'and these later changes that build on them:',
          ...indent(plan.dependents.map(opOnCard)),
        ]
      : []),
    ...(plan.collateral.length
      ? [`It also undoes their changes to: ${plan.collateral.join(', ')}`]
      : []),
    'To revert it as planned:',
    `  cyberismo changeset revert ${id} ${cardKey} --plan ${plan.planId}`,
  ];
}

/**
 * What a merge brought into the project, with the changed cards that were
 * not reviewed.
 */
export function mergeLines(
  id: string,
  result: MergeResult,
  reviewed: ChangeSetInfo['reviewProgress'],
): string[] {
  return [
    `Merged changeset ${id} into the project at ${result.commit}: ${result.cards.updated.length} card(s) updated, ${result.cards.removed.length} removed`,
    ...(reviewed.reviewed < reviewed.cards
      ? [
          `${reviewed.cards - reviewed.reviewed} of ${reviewed.cards} changed card(s) were not reviewed`,
        ]
      : []),
    ...(result.warnings.length
      ? [
          'Policy checks that fail with the changeset and not without it:',
          ...indent(
            result.warnings.map(
              (check) => `${check.card}: ${check.category}: ${check.title}`,
            ),
          ),
        ]
      : []),
  ];
}
