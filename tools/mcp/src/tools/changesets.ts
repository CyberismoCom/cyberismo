// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ProjectDirectory } from '@cyberismo/data-handler';
import type { CardChange, ChangeList, ChangeSetInfo } from '@cyberismo/model';
import { z } from 'zod';
import { toolResult, toolError } from '../lib/mcp-helpers.js';
import { callerOf, resolveChangeSets } from '../lib/resolve-project.js';
import { projectPrefixParam } from './sharedSchemas.js';

// What an agent needs to know of a changeset.
function changeSetOf(info: ChangeSetInfo) {
  return {
    id: info.id,
    title: info.title,
    owner: info.owner.name,
    status: info.status,
    active: info.active,
    behind: info.behind,
    updating: info.updating,
    reviewProgress: info.reviewProgress,
    ...(info.unrecordedEdits && { unrecordedEdits: info.unrecordedEdits }),
    ...(info.recoveredEdits && { recoveredEdits: info.recoveredEdits }),
  };
}

// One changed card, without what only a reviewer's view needs.
function cardOf(card: CardChange) {
  return {
    key: card.key,
    title: card.title,
    kind: card.kind,
    ...(card.parent && { parent: card.parent }),
    fields: card.fields.map(({ name }) => name),
    contentChanged: card.contentChanged,
    ...((card.links.added.length > 0 || card.links.removed.length > 0) && {
      links: card.links,
    }),
    ...(Object.values(card.attachments).some((names) => names.length > 0) && {
      attachments: card.attachments,
    }),
    changes: card.ops.map(({ summary }) => summary),
    review: card.review,
    stateChangedInProject: card.stateChangedInProject,
  };
}

function changesOf(list: ChangeList) {
  return {
    counts: list.counts,
    settingsChanged: list.settingsChanged,
    resources: list.resources.map(({ path, status, name }) => ({
      path,
      status,
      ...(name && { name }),
    })),
    cards: list.cards.map(cardOf),
  };
}

/**
 * Register the tools over the user's changesets, when the directory has
 * changesets. Merging, discarding and reviewing are left to the user: they
 * decide what goes into the project. A directory that can have changesets
 * may still have none for a project, for example one outside git or a
 * folder with changesets turned off; the tools then refuse that project.
 */
export function registerChangeSetTools(
  server: McpServer,
  directory: ProjectDirectory,
): void {
  if (!directory.changeSets) {
    return;
  }

  server.registerTool(
    'start_changeset',
    {
      description:
        "Start a changeset in a project and make it the user's active one. From then on, your reads and writes in that project go to the changeset instead of the project, until the user merges or discards it, or works in the project again. The user's other agents and the app share the active changeset, so the writes of all of them go to it. Start one only when the user asks for it.",
      inputSchema: {
        projectPrefix: projectPrefixParam,
        title: z.string().describe('What the changeset is for'),
      },
    },
    async ({ projectPrefix, title }, extra) => {
      try {
        // Only a user has an active changeset; a connector always works in
        // the project, so its writes could never go to the changeset.
        if (callerOf(extra).kind !== 'user') {
          throw new Error(
            'A connector works in the project itself; it cannot have an active changeset',
          );
        }
        const changeSets = await resolveChangeSets(
          directory,
          projectPrefix,
          extra,
          server,
        );
        const info = await changeSets.start(title, { activate: true });
        return toolResult({ changeSet: changeSetOf(info) });
      } catch (error) {
        return toolError('starting changeset', error);
      }
    },
  );

  server.registerTool(
    'get_changeset',
    {
      description:
        "Show a changeset of a project and what it changes compared with the project, card by card: by default the user's active one, which your reads and writes go to. Use it to report what you changed. Without an active changeset, changes go straight to the project.",
      inputSchema: {
        projectPrefix: projectPrefixParam,
        id: z
          .string()
          .optional()
          .describe(
            "Changeset id; omit for the user's active changeset in the project",
          ),
      },
    },
    async ({ projectPrefix, id }, extra) => {
      try {
        const changeSets = await resolveChangeSets(
          directory,
          projectPrefix,
          extra,
          server,
        );
        const info = id ? await changeSets.get(id) : await changeSets.active();
        if (!info) {
          return toolResult({ changeSet: null });
        }
        return toolResult({
          changeSet: changeSetOf(info),
          changes: changesOf(await changeSets.changes(info.id)),
        });
      } catch (error) {
        return toolError('reading changeset', error);
      }
    },
  );
}
