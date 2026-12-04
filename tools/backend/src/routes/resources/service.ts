// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  type Workspace,
  resourceName,
  resourceNameToString,
} from '@cyberismo/data-handler';
import type { ResourceParams } from '../../common/validationSchemas.js';
import type {
  SkillPreviewBody,
  UpdateOperationBody,
  ValidateResourceParams,
} from './schema.js';

/**
 * Delete a resource.
 * @param ws Command manager.
 * @param resource Resource to delete.
 */
export async function deleteResource(ws: Workspace, resource: ResourceParams) {
  return ws.resources.remove(resourceNameToString(resource), resource.type);
}

/**
 * Validate a single resource.
 * @param ws Command manager.
 * @param resource Resource to validate.
 * @returns Validation result with errors and validity status.
 */
export async function validateResource(
  ws: Workspace,
  resource: ValidateResourceParams,
) {
  return {
    errors: await ws.resources.validate(resourceNameToString(resource)),
  };
}

/**
 * Lists the path params for every workflow resource in the project.
 * @param ws Command manager.
 * @returns One `{ prefix, identifier }` entry per workflow resource.
 */
export async function listWorkflowGraphParams(
  ws: Workspace,
): Promise<{ prefix: string; identifier: string }[]> {
  const workflows = await ws.resources.list('workflows');
  return workflows.map((name) => {
    const { prefix, identifier } = resourceName(name);
    return { prefix, identifier };
  });
}

/**
 * Renders the built-in state-machine graph for a single workflow.
 * When `cardKey` is provided, the card's current workflowState is
 * highlighted in the diagram. The workflow lookup, card lookup and
 * graph rendering all run inside the same consistency window so the
 * highlighted state matches the diagram even if the card is being
 * transitioned concurrently.
 * @returns base64-encoded sanitized SVG.
 * @throws ResourceNotFoundError or CardNotFoundError when the workflow or
 *   card is not in the project.
 */
export async function getWorkflowGraph(
  ws: Workspace,
  workflowName: string,
  cardKey?: string,
): Promise<string> {
  return ws.consistent(async () => {
    await ws.resources.show(workflowName, 'workflows');
    let currentState: string | undefined;
    if (cardKey) {
      const card = await ws.cards.details(cardKey);
      currentState = card.metadata?.workflowState;
    }
    return ws.queries.runWorkflowGraph(workflowName, {
      currentState,
    });
  });
}

/**
 * Renders a skill's instructions for the configuration editor preview.
 * Unlike the MCP `get_skill` tool, this does not require the skill to be
 * enabled by the logic programs — the author is still working on it. When
 * `skillContent` or `skillQuery` is given, that unsaved editor content is
 * rendered instead of what is stored on disk.
 * @returns the rendered instructions as markdown.
 * @throws ResourceNotFoundError or CardNotFoundError when the skill or card
 *   is not in the project; any other error means the template or query
 *   failed to render.
 */
export async function previewSkill(
  ws: Workspace,
  skillName: string,
  body: SkillPreviewBody,
): Promise<string> {
  const { cardKey, skillContent, skillQuery } = body;
  return ws.resources.skillPreview(skillName, {
    cardKey,
    skillContent,
    skillQuery,
  });
}

/**
 * Perform an updateOperation on a resource key.
 * This delegates to the data-handler mutation engine.
 */
export async function updateResourceWithOperation(
  ws: Workspace,
  resource: ResourceParams,
  body: UpdateOperationBody,
) {
  const { updateKey, operation } = body;
  await ws.changes.apply({
    kind: 'edit',
    target: resource,
    updateKey,
    operation,
  });
}
