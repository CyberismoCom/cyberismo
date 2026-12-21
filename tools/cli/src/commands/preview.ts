// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { type Command } from 'commander';

import { previewSite } from '@cyberismo/backend';

import { printListening } from '../lib/output.js';

export function registerPreview(program: Command) {
  program
    .command('preview')
    .description('Preview the exported site')
    .argument(
      '[dir]',
      'Directory to preview. If not provided, current directory is used.',
    )
    .action(async (dir: string) => {
      printListening(await previewSite(dir || '.', true));
    });
}
