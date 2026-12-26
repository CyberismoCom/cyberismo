// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { type Command } from 'commander';

import { formatProjectErrors } from '@cyberismo/model';
import { localFolder, PERMIT_ALL, PERMIT_READ } from '@cyberismo/data-handler';
import { resolveTilde } from '@cyberismo/data-handler/utils/file-utils';
import { serveStdio, type McpUser } from '@cyberismo/mcp';

import { CommandWithPath } from '../lib/args.js';
import { gitAuthorConfig } from '../lib/git-author.js';
import { printWarnings } from '../lib/output.js';
import type { StartCommandOptions } from '../options.js';

// The local user. Name and email default as in `cyberismo app`.
const LOCAL_USER_ID = 'local-user';
const DEFAULT_NAME = 'Local Admin';
const DEFAULT_EMAIL = 'admin@cyberismo.local';

export function registerMcp(program: Command) {
  // Serves the MCP server over stdio. An MCP client, such as Claude Code,
  // starts this command as a child process. No prompts: standard input
  // carries the protocol. Standard output carries only protocol messages:
  // the packages under it never print (see tools/node-common/ARCHITECTURE.md),
  // and this command prints to standard error.
  const mcpCmd = new CommandWithPath('mcp')
    .description(
      'Serves the MCP server over stdio, without the app. An AI agent starts it as a child process',
    )
    .option(
      '-w, --watch-resource-changes',
      'Project watches changes in .cards folder resources',
    );
  program.addCommand(mcpCmd);
  mcpCmd.action(async (options: StartCommandOptions) => {
    // An MCP client starts the command without a shell, so a '~' in the path
    // arrives as it is. Expand it once for all uses of the path.
    const basePath = resolveTilde(options.projectPath || process.cwd());
    const mergedOptions = Object.assign({}, options, program.opts());

    let opened: Awaited<ReturnType<typeof localFolder>>;
    try {
      opened = await localFolder(basePath, {
        autocommit: mergedOptions.autocommit,
        autopush: mergedOptions.autopush,
        watchResourceChanges: mergedOptions.watchResourceChanges,
      });
    } catch (error) {
      program.error(
        error instanceof Error
          ? error.message
          : `Failed to scan for projects in '${basePath}'`,
      );
      return;
    }
    const { directory, failed, warnings } = opened;
    printWarnings(warnings);
    if (failed.length > 0) {
      console.error(formatProjectErrors(failed));
    }
    if ((await directory.list(() => PERMIT_READ)).length === 0) {
      console.error(`No projects found in '${basePath}'.`);
    }

    const git = await gitAuthorConfig(basePath);
    const user: McpUser = {
      id: LOCAL_USER_ID,
      name: git.name ?? DEFAULT_NAME,
      email: git.email ?? DEFAULT_EMAIL,
      kind: 'user',
      // The server is the local user's own, as the CLI is: they may do
      // anything in every project.
      permits: () => PERMIT_ALL,
    };
    // The process ends when the client closes standard input: nothing else
    // keeps it alive (-w's file watchers do not). A write in flight, with its
    // autocommit and a push attempt already started, ends first, but a failed
    // push is not retried: its backoff timer does not hold the process open.
    await serveStdio(directory, user);
  });
}
