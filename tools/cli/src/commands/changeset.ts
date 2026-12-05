// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { type Command } from 'commander';
import type {
  CardDiff,
  ChangeList,
  QuestionId,
  StopChoice,
  UpdateResult,
} from '@cyberismo/model';

import {
  cardDiffLines,
  changeListLines,
  changeSetLine,
  mergeLines,
  revertPlanLines,
  updateResultLines,
  type RunAgain,
} from '../changeset-lines.js';
import { CommandGroup } from '../lib/args.js';
import { fail, onChangeSets } from '../lib/errors.js';
import type { OpenedChangeSets } from '../lib/open.js';
import { printJson, printResult } from '../lib/output.js';
import type { ChangeSetCommandOptions } from '../options.js';

// Collects the values of an option that can be given more than once.
function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

// The answers given with --apply and --skip, by question.
function decisionsOf(
  options: ChangeSetCommandOptions,
): Record<QuestionId, StopChoice> {
  const decisions: Record<QuestionId, StopChoice> = {};
  for (const id of options.apply ?? []) {
    decisions[id] = 'apply';
  }
  for (const id of options.skip ?? []) {
    if (decisions[id]) {
      fail(`Question '${id}' cannot be both applied and skipped`);
    }
    decisions[id] = 'skip';
  }
  return decisions;
}

const print = (lines: string[]) => printResult(lines.join('\n'));

// Prints what an update or a revert did; a failure exits.
function printUpdateResult(
  result: UpdateResult,
  id: string,
  done: string,
  how: RunAgain,
) {
  if (result.status === 'failed') {
    fail(result.message);
  }
  print(updateResultLines(result, id, done, how));
}

export function registerChangeSet(program: Command) {
  const changeSetCmd = new CommandGroup('changeset').description(
    'Work on changes apart from the project, review them card by card, and merge them',
  );
  program.addCommand(changeSetCmd);

  // Runs an operation on the project's changesets, with the CLI's options.
  const run = <T>(
    options: ChangeSetCommandOptions,
    operation: (opened: OpenedChangeSets) => Promise<T>,
  ) => onChangeSets(Object.assign({}, options, program.opts()), operation);

  changeSetCmd
    .command('start')
    .description(
      'Start a changeset from the project as it is now. The app and its agents work in it, unless --no-activate is given',
    )
    .argument('<title>', 'What the changeset is for')
    .option('--no-activate', 'Start it without working in it')
    .action(async (title: string, options: ChangeSetCommandOptions) => {
      const activate = options.activate !== false;
      const { info, path } = await run(options, async (opened) => {
        const info = await opened.changeSets.start(title, { activate });
        return { info, path: await opened.pathOf(info.id) };
      });
      print([
        `Started changeset ${info.id}: ${info.title}`,
        ...(activate ? ['The app and its agents work in it now'] : []),
        `To change it with the CLI, give its folder: -p ${path}`,
      ]);
    });

  changeSetCmd
    .command('list')
    .description(
      'List the open changesets. * marks the one the app and its agents work in',
    )
    .option('-a, --all', 'Also list the merged and discarded changesets')
    .action(async (options: ChangeSetCommandOptions) => {
      const infos = await run(options, ({ changeSets }) =>
        changeSets.list({ includeClosed: !!options.all }),
      );
      print(infos.length ? infos.map(changeSetLine) : ['No changesets']);
    });

  changeSetCmd
    .command('use')
    .description(
      'Have the app and its agents work in a changeset, or in the project with "main"',
    )
    .argument('<id>', 'Changeset id, or "main" for the project')
    .action(async (id: string, options: ChangeSetCommandOptions) => {
      const path = await run(options, async (opened) => {
        if (id === 'main') {
          await opened.changeSets.deactivate();
          return undefined;
        }
        await opened.changeSets.activate(id);
        return opened.pathOf(id);
      });
      print(
        path === undefined
          ? ['The app and its agents work in the project now']
          : [
              `The app and its agents work in changeset ${id} now`,
              `To change it with the CLI, give its folder: -p ${path}`,
            ],
      );
    });

  changeSetCmd
    .command('diff')
    .description(
      'Show what a changeset changes, or how it changes one card, with the fingerprint to review the card with',
    )
    .argument('<id>', 'Changeset id')
    .argument('[cardKey]', 'A card that the changeset changes')
    .option('--json', 'Print the changes as JSON')
    .action(
      async (
        id: string,
        cardKey: string | undefined,
        options: ChangeSetCommandOptions,
      ) => {
        const changes = await run<CardDiff | ChangeList>(
          options,
          ({ changeSets }) =>
            cardKey ? changeSets.cardDiff(id, cardKey) : changeSets.changes(id),
        );
        if (options.json) {
          printJson(changes);
        } else if ('change' in changes) {
          print(cardDiffLines(id, changes));
        } else {
          print(changeListLines(id, changes));
        }
      },
    );

  changeSetCmd
    .command('review')
    .description(
      'Mark a changed card reviewed as "diff" showed it, by the fingerprint shown there; or take the mark back with --clear',
    )
    .argument('<id>', 'Changeset id')
    .argument('<cardKey>', 'Card key')
    .argument('[fingerprint]', 'Fingerprint of the card, as "diff" shows it')
    .option('--clear', 'Take the review mark back')
    .action(
      async (
        id: string,
        cardKey: string,
        fingerprint: string | undefined,
        options: ChangeSetCommandOptions,
      ) => {
        if (!options.clear && !fingerprint) {
          fail(
            `Give the fingerprint that 'cyberismo changeset diff ${id} ${cardKey}' shows`,
          );
        }
        await run(options, ({ changeSets }) =>
          changeSets.markReviewed(id, cardKey, !options.clear, {
            ...(fingerprint && { fingerprint }),
          }),
        );
        printResult(
          options.clear
            ? `Took the review mark of ${cardKey} back`
            : `Marked ${cardKey} reviewed`,
        );
      },
    );

  changeSetCmd
    .command('revert')
    .description(
      'Show what reverting a card undoes; with --plan, revert the card to how it was at the base',
    )
    .argument('<id>', 'Changeset id')
    .argument('<cardKey>', 'Card key')
    .option('--plan <planId>', 'Revert as planned: the plan id that is shown')
    .option(
      '--skip <questionId>',
      'Skip what a question of a stopped revert asks about; can be given more than once',
      collect,
    )
    .action(
      async (id: string, cardKey: string, options: ChangeSetCommandOptions) => {
        const decisions = decisionsOf(options);
        const planId = options.plan;
        if (planId === undefined) {
          if (Object.keys(decisions).length > 0) {
            fail('Give --skip only together with --plan');
          }
          const plan = await run(options, ({ changeSets }) =>
            changeSets.revertPlan(id, cardKey),
          );
          print(revertPlanLines(id, cardKey, plan));
          return;
        }
        const result = await run(options, ({ changeSets }) =>
          changeSets.revert(id, cardKey, { planId, decisions }),
        );
        printUpdateResult(
          result,
          id,
          `Reverted ${cardKey} in changeset ${id}`,
          {
            command: `cyberismo changeset revert ${id} ${cardKey} --plan ${planId}`,
          },
        );
      },
    );

  changeSetCmd
    .command('update')
    .description(
      'Make the changes of a changeset again on the project as it is now. A conflict with the project stops it with questions; answer them with --apply and --skip',
    )
    .argument('<id>', 'Changeset id')
    .option(
      '--apply <questionId>',
      'Make the change that a question asks about; can be given more than once',
      collect,
    )
    .option(
      '--skip <questionId>',
      'Leave out the change that a question asks about, and the changes that build on it; can be given more than once',
      collect,
    )
    .option('--cancel', 'Forget the answers given so far, and do not update')
    .action(async (id: string, options: ChangeSetCommandOptions) => {
      const decisions = decisionsOf(options);
      if (options.cancel) {
        if (Object.keys(decisions).length > 0) {
          fail('Give --cancel without --apply or --skip');
        }
        await run(options, ({ changeSets }) => changeSets.cancelUpdate(id));
        printResult(`Forgot the answers given to update changeset ${id}`);
        return;
      }
      const result = await run(options, ({ changeSets }) =>
        changeSets.update(id, { decisions }),
      );
      printUpdateResult(
        result,
        id,
        `Updated changeset ${id} with the project`,
        {
          command: `cyberismo changeset update ${id}`,
          cancel: `cyberismo changeset update ${id} --cancel`,
        },
      );
    });

  changeSetCmd
    .command('merge')
    .description(
      'Merge a changeset into the project, with the authors and times of its changes, and close it',
    )
    .argument('<id>', 'Changeset id')
    .action(async (id: string, options: ChangeSetCommandOptions) => {
      const { result, reviewed } = await run(
        options,
        async ({ changeSets }) => {
          const { reviewProgress } = await changeSets.get(id);
          return {
            result: await changeSets.merge(id),
            reviewed: reviewProgress,
          };
        },
      );
      print(mergeLines(id, result, reviewed));
    });

  changeSetCmd
    .command('discard')
    .description(
      'Close a changeset without merging it. Its work stays recoverable in git',
    )
    .argument('<id>', 'Changeset id')
    .action(async (id: string, options: ChangeSetCommandOptions) => {
      await run(options, ({ changeSets }) => changeSets.discard(id));
      printResult(
        `Discarded changeset ${id}. Its work stays under refs/cyberismo/changesets/discarded/${id}`,
      );
    });

  changeSetCmd
    .command('drop-unrecorded')
    .description(
      'Drop the changes of a changeset not made through Cyberismo: edits in its folder, and commits made with git',
    )
    .argument('<id>', 'Changeset id')
    .action(async (id: string, options: ChangeSetCommandOptions) => {
      // The drop does not say what it dropped, and a read before it can
      // miss changes; the refusal that led here listed them.
      await run(options, ({ changeSets }) => changeSets.dropUnrecorded(id));
      printResult(
        `Dropped any changes of changeset ${id} not made through Cyberismo`,
      );
    });

  changeSetCmd
    .command('drop-recovered')
    .description(
      'Drop the edits that were saved from the folder of a changeset when an update or revert stopped. "list" shows the ref that keeps them; read them with git first if you need them',
    )
    .argument('<id>', 'Changeset id')
    .action(async (id: string, options: ChangeSetCommandOptions) => {
      await run(options, ({ changeSets }) => changeSets.dropRecoveredEdits(id));
      printResult(`Dropped the saved edits of changeset ${id}`);
    });
}
