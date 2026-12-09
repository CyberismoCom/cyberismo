// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';

import { type Command } from 'commander';

import { CommandWithPath } from '../lib/args.js';
import { onProject } from '../lib/errors.js';
import { printResult } from '../lib/output.js';
import type { EditCommandOptions } from '../options.js';

// The new content: the file's, or stdin's when no file is named or the file
// is '-'.
async function readContent(file?: string): Promise<string> {
  if (!file || file === '-') return readStdin();
  return readFile(file, 'utf-8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      throw new Error(`Content file not found: ${file}`);
    }
    throw error;
  });
}

// Refuses a terminal, where nothing was piped, and empty input, which would
// clear the card by accident: Ctrl-D, or a redirect from an empty source.
async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    throw new Error('No content: name a file, or pipe the content to stdin');
  }
  const content = await text(process.stdin);
  if (content === '') {
    throw new Error('No content on stdin: the card was not changed');
  }
  return content;
}

export function registerEdit(program: Command) {
  const editCmd = new CommandWithPath('edit')
    .description("Set a card's content")
    .argument('<cardKey>', 'Card key of card')
    .argument(
      '[file]',
      "AsciiDoc file with the new content; stdin if omitted or '-'",
    )
    .addHelpText(
      'after',
      `
Replaces the card's content (index.adoc). For example:
  cyberismo edit abc_123 content.adoc
  cat content.adoc | cyberismo edit abc_123

Empty stdin is refused; to clear the content, name an empty file.`,
    );
  program.addCommand(editCmd);
  editCmd.action(
    async (
      cardKey: string,
      file: string | undefined,
      options: EditCommandOptions,
    ) => {
      await onProject(Object.assign({}, options, program.opts()), async (ws) =>
        (await ws.cardsOf(cardKey)).edit(cardKey, await readContent(file)),
      );
      printResult();
    },
  );
}
