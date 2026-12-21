// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { isDeepStrictEqual } from 'node:util';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  linkHolder,
  queryOptions,
  resourceName,
  type ProjectDirectory,
  type Workspace,
} from '@cyberismo/data-handler';
import { z } from 'zod';
import { toolResult, toolError } from '../lib/mcp-helpers.js';
import { renderCard } from '../lib/render.js';
import { listedProjects, resolveWorkspace } from '../lib/resolve-project.js';

import {
  resourceNameRegex,
  BASE_PROPERTY_KEYS,
  changeOperationSchema,
  arrayUpdateOperationSchema,
  SUB_PROPERTY_KEYS,
  contentChangeOperationSchema,
} from './sharedSchemas.js';

// The predefined queries run_query offers.
const QUERY_NAMES = ['card', 'tree'] as const;

// StrictMcpServer lists this parameter as workspacePrefix and still accepts
// projectPrefix; the callbacks get it as projectPrefix.
const projectPrefixParam = z.string();

/**
 * Rejects a content 'change' whose target is given but is not the file's
 * complete current content. Agents have sent a snippet as target expecting
 * it to be replaced, which would truncate the file to `to`.
 */
async function checkCurrentContent(
  ws: Workspace,
  resource: string,
  subKey: string,
  target: unknown,
) {
  if (target === undefined) {
    return;
  }
  const { content } = (await ws.resources.show(resource)) as {
    content?: Record<string, unknown>;
  };
  const current = content?.[subKey] ?? '';
  if (!sameContent(current, target)) {
    throw new Error(
      `'target' does not match the current '${subKey}' content, so nothing was written. ` +
        `A 'change' replaces the whole file with 'to': send the complete new content in 'to', ` +
        `and either omit 'target' or send the complete current content in it.`,
    );
  }
}

// Text files compare as strings; JSON files (such as the parameter schema)
// compare as parsed values, so formatting does not matter.
function sameContent(current: unknown, target: unknown): boolean {
  if (typeof current === 'string') {
    return target === current;
  }
  let parsed = target;
  if (typeof target === 'string') {
    try {
      parsed = JSON.parse(target);
    } catch {
      return false;
    }
  }
  return isDeepStrictEqual(current, parsed);
}

/**
 * Register all MCP tools for Cyberismo operations
 */
export function registerTools(
  server: McpServer,
  directory: ProjectDirectory,
): void {
  // Workspace discovery tool
  server.registerTool(
    'list_workspaces',
    {
      description:
        'List all available workspaces. Use the returned prefix values as the workspacePrefix parameter in other tools.',
    },
    async (extra) => {
      try {
        const workspaces = await listedProjects(directory, extra);
        return toolResult({ workspaces });
      } catch (error) {
        return toolError('listing workspaces', error);
      }
    },
  );

  // The earlier name of list_workspaces, with its earlier result
  server.registerTool(
    'list_projects',
    {
      description: 'Deprecated: use list_workspaces.',
    },
    async (extra) => {
      try {
        const projects = await listedProjects(directory, extra);
        return toolResult({ projects });
      } catch (error) {
        return toolError('listing workspaces', error);
      }
    },
  );

  server.registerTool(
    'create_card',
    {
      description: 'Create a new card from a template',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        template: z
          .string()
          .describe('Template name to use (e.g., "base/templates/page")'),
        parentKey: z
          .string()
          .optional()
          .describe('Parent card key (omit for root level)'),
      },
    },
    async ({ projectPrefix, template, parentKey }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        const cards = await ws.cards.create(template, parentKey);
        return toolResult({
          created: cards.map((c) => ({
            key: c.key,
            title: c.metadata?.title,
          })),
        });
      } catch (error) {
        return toolError('creating card', error);
      }
    },
  );

  server.registerTool(
    'edit_card_content',
    {
      description: 'Update the AsciiDoc content of a card',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        cardKey: z.string().describe('Card key to edit'),
        content: z.string().describe('New AsciiDoc content'),
      },
    },
    async ({ projectPrefix, cardKey, content }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await (await ws.cardsOf(cardKey)).edit(cardKey, content);
        return toolResult({ cardKey });
      } catch (error) {
        return toolError('editing content', error);
      }
    },
  );

  server.registerTool(
    'edit_card_metadata',
    {
      description: 'Update a metadata field of a card',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        cardKey: z.string().describe('Card key to edit'),
        field: z
          .string()
          .describe('Metadata field name (e.g., "title", "severity")'),
        value: z
          .union([
            z.string(),
            z.number(),
            z.boolean(),
            z.array(z.string()),
            z.null(),
          ])
          .describe(
            'New field value. null or an empty string clears a custom field',
          ),
      },
    },
    async ({ projectPrefix, cardKey, field, value }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await (await ws.cardsOf(cardKey)).editField(cardKey, field, value);
        return toolResult({ cardKey, field, value });
      } catch (error) {
        return toolError('editing metadata', error);
      }
    },
  );

  server.registerTool(
    'transition_card',
    {
      description: 'Transition a card to a new workflow state',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        cardKey: z.string().describe('Card key to transition'),
        transition: z
          .string()
          .describe('Transition name (e.g., "Approve", "Reject")'),
      },
    },
    async ({ projectPrefix, cardKey, transition }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await ws.cards.transition(cardKey, transition);
        return toolResult({ cardKey, transition });
      } catch (error) {
        return toolError('transitioning card', error);
      }
    },
  );

  server.registerTool(
    'move_card',
    {
      description: 'Move a card to a new parent',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        cardKey: z.string().describe('Card key to move'),
        destinationKey: z
          .string()
          .describe('Destination parent card key, or "root" for root level'),
      },
    },
    async ({ projectPrefix, cardKey, destinationKey }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await (await ws.cardsOf(cardKey)).move(cardKey, destinationKey);
        return toolResult({ cardKey, newParent: destinationKey });
      } catch (error) {
        return toolError('moving card', error);
      }
    },
  );
  server.registerTool(
    'create_link',
    {
      description: 'Create a link between two cards',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        sourceKey: z.string().describe('Source card key'),
        destinationKey: z.string().describe('Destination card key'),
        linkType: z
          .string()
          .describe('Link type name (e.g., "ismsa/linkTypes/mitigates")'),
        description: z
          .string()
          .optional()
          .describe('Optional link description'),
      },
    },

    async (
      { projectPrefix, sourceKey, destinationKey, linkType, description },
      extra,
    ) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await (
          await ws.cardsOf(linkHolder(sourceKey, destinationKey))
        ).addLink(sourceKey, destinationKey, linkType, description);
        return toolResult({ sourceKey, destinationKey, linkType });
      } catch (error) {
        return toolError('creating link', error);
      }
    },
  );

  server.registerTool(
    'remove_link',
    {
      description: 'Remove a link between two cards',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        sourceKey: z.string().describe('Source card key'),
        destinationKey: z.string().describe('Destination card key'),
        linkType: z.string().describe('Link type name'),
        linkDescription: z
          .string()
          .optional()
          .describe(
            'Description of the link; required if the link has one, and must match it exactly',
          ),
      },
    },
    async (
      { projectPrefix, sourceKey, destinationKey, linkType, linkDescription },
      extra,
    ) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await (
          await ws.cardsOf(linkHolder(sourceKey, destinationKey))
        ).removeLink(sourceKey, destinationKey, linkType, linkDescription);
        return toolResult({
          sourceKey,
          destinationKey,
          linkType,
          linkDescription,
        });
      } catch (error) {
        return toolError('removing link', error);
      }
    },
  );

  server.registerTool(
    'create_attachment',
    {
      description: 'Add an attachment to a card using base64 encoding',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        cardKey: z.string().describe('Card key'),
        filename: z.string().describe('Attachment filename'),
        content: z.string().describe('Base64-encoded file content (max 10MB)'),
      },
    },
    async ({ projectPrefix, cardKey, filename, content }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        const buffer = Buffer.from(content, 'base64');
        await (
          await ws.cardsOf(cardKey)
        ).addAttachment(cardKey, filename, buffer);
        return toolResult({ cardKey, filename });
      } catch (error) {
        return toolError('creating attachment', error);
      }
    },
  );

  server.registerTool(
    'remove_card',
    {
      description: 'Delete a card and its children',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        cardKey: z.string().describe('Card key to remove'),
      },
    },
    async ({ projectPrefix, cardKey }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await (await ws.cardsOf(cardKey)).remove(cardKey);
        return toolResult({ removed: cardKey });
      } catch (error) {
        return toolError('removing card', error);
      }
    },
  );

  server.registerTool(
    'create_label',
    {
      description: 'Add a label to a card',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        cardKey: z.string().describe('Card key'),
        label: z.string().describe('Label name'),
      },
    },
    async ({ projectPrefix, cardKey, label }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await (await ws.cardsOf(cardKey)).addLabel(cardKey, label);
        return toolResult({ cardKey, label });
      } catch (error) {
        return toolError('creating label', error);
      }
    },
  );

  server.registerTool(
    'remove_label',
    {
      description: 'Remove a label from a card',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        cardKey: z.string().describe('Card key'),
        label: z.string().describe('Label name'),
      },
    },
    async ({ projectPrefix, cardKey, label }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await (await ws.cardsOf(cardKey)).removeLabel(cardKey, label);
        return toolResult({ cardKey, label });
      } catch (error) {
        return toolError('removing label', error);
      }
    },
  );

  server.registerTool(
    'get_card',

    {
      description: `Get detailed information about a card including rendered content, available transitions, and field metadata.
        Returns:
        - key, title, cardType, cardTypeDisplayName
        - workflowState: Current workflow state name
        - availableTransitions: Array of {name, toState, toStateCategory} - valid transitions from current state
        - rawContent: Original AsciiDoc content
        - parsedContent: HTML-rendered content with macros evaluated; each interactive macro (field, createCards, createLinks, mermaid, vega, a report's action button) appears as its macro source with the options the server resolved, in <code class="cyberismo-part" data-kind="macro"> inline or <pre class="cyberismo-part" data-kind="macro"> as a block; field values are in fields
        - fields: Array of field metadata including:
          - key, displayName, description, dataType, value
          - isCalculated, isEditable
          - visibility: 'always' or 'optional' for fields shown in the card's metadata panel; absent for hidden fields
          - isOverridable: calculated field that accepts a user override - edit it like a normal field, set null to clear the override (the stored value is removed and the field reverts to calculatedValue)
          - calculatedValue: the calculated value that an override may be hiding
          - enumValues: For enum/list fields, array of {value, displayValue, description}
        - labels, links, children, parent, attachments
        - deniedOperations: What operations are blocked (transitions, move, delete, editFields, editContent)
        - notifications: Warnings or alerts about the card
        - policyChecks: Policy check results with successes and failures`,
      inputSchema: {
        projectPrefix: projectPrefixParam,
        cardKey: z.string().describe('Card key to retrieve'),
        raw: z
          .boolean()
          .optional()
          .describe(
            'If true, skip macro evaluation and return basic card data without extended metadata',
          ),
      },
    },
    async ({ projectPrefix, cardKey, raw }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        if (raw) {
          const card = await ws.cards.details(cardKey);
          return toolResult({ card });
        }

        const rendered = await renderCard(ws, cardKey);
        return toolResult({ card: rendered });
      } catch (error) {
        return toolError('getting card', error);
      }
    },
  );

  server.registerTool(
    'list_cards',
    {
      description: 'List all cards in the workspace with their hierarchy',
      inputSchema: {
        projectPrefix: projectPrefixParam,
      },
    },
    async ({ projectPrefix }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        const tree = await ws.cards.tree();
        return toolResult({ cards: tree });
      } catch (error) {
        return toolError('listing cards', error);
      }
    },
  );

  server.registerTool(
    'list_templates',
    {
      description: 'List all available templates for creating cards',
      inputSchema: {
        projectPrefix: projectPrefixParam,
      },
    },
    async ({ projectPrefix }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        const templates = await ws.resources.contents('templates');
        return toolResult({ templates });
      } catch (error) {
        return toolError('listing templates', error);
      }
    },
  );

  server.registerTool(
    'list_skills',
    {
      description:
        "List the skills currently enabled for this workspace. Skills are enabled dynamically by the logic of the workspace, so re-check before acting - availability can change. Returns lightweight summaries; call get_skill for full instructions. Each skill has a `scope`: 'global' (usable anywhere) or 'card' (enabled for specific cards - pass a cardKey to get_skill).",
      inputSchema: {
        projectPrefix: projectPrefixParam,
        category: z
          .string()
          .optional()
          .describe('Only return skills in this category.'),
        cardKey: z
          .string()
          .optional()
          .describe(
            'Only return skills enabled for this card (in addition to globally-enabled skills).',
          ),
      },
    },
    async ({ projectPrefix, category, cardKey }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        const skills = await ws.resources.skills({ category, cardKey });
        return toolResult({ skills });
      } catch (error) {
        return toolError('listing skills', error);
      }
    },
  );

  server.registerTool(
    'get_skill',
    {
      description:
        'Get the full rendered instructions for a single enabled skill by name. Pass cardKey for a skill that applies to a specific card.',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        name: z
          .string()
          .describe('The skill name, e.g. "mod/skills/manageRiskRegister".'),
        cardKey: z
          .string()
          .optional()
          .describe('Card context for rendering a card-specific skill.'),
      },
    },
    async ({ projectPrefix, name, cardKey }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        const result = await ws.resources.skill(name, { cardKey });
        if (result.status === 'not-found') {
          return toolResult({
            enabled: false,
            message: `Skill '${name}' does not exist. Call list_skills to see the available skills.`,
          });
        }
        if (result.status === 'card-not-found') {
          return toolResult({
            enabled: false,
            message: `Card '${cardKey}' does not exist in this workspace.`,
          });
        }
        if (result.status === 'not-enabled') {
          return toolResult({
            enabled: false,
            message: `Skill '${name}' is not currently enabled. Call list_skills to see the enabled skills.`,
          });
        }
        if (result.status === 'needs-card') {
          return toolResult({
            enabled: true,
            message: `Skill '${name}' is enabled for specific cards. Call get_skill again with a 'cardKey' to render it.`,
          });
        }
        return toolResult({ skill: result.skill });
      } catch (error) {
        return toolError('getting skill', error);
      }
    },
  );

  // --- Phase 1: Quick Wins ---

  server.registerTool(
    'remove_attachment',
    {
      description: 'Remove an attachment from a card',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        cardKey: z.string().describe('Card key'),
        filename: z.string().describe('Attachment filename to remove'),
      },
    },
    async ({ projectPrefix, cardKey, filename }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await (await ws.cardsOf(cardKey)).removeAttachment(cardKey, filename);
        return toolResult({ cardKey, filename });
      } catch (error) {
        return toolError('removing attachment', error);
      }
    },
  );

  server.registerTool(
    'list_labels',
    {
      description: 'List all unique labels used across the workspace',
      inputSchema: {
        projectPrefix: projectPrefixParam,
      },
    },
    async ({ projectPrefix }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        const labels = await ws.cards.labels();
        return toolResult({ labels });
      } catch (error) {
        return toolError('listing labels', error);
      }
    },
  );

  server.registerTool(
    'rank_card_first',
    {
      description: 'Move a card to first position among its siblings',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        cardKey: z.string().describe('Card key to move to first position'),
      },
    },
    async ({ projectPrefix, cardKey }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await (await ws.cardsOf(cardKey)).rankFirst(cardKey);
        return toolResult({ cardKey, position: 'first' });
      } catch (error) {
        return toolError('ranking card first', error);
      }
    },
  );

  server.registerTool(
    'rank_card_after',
    {
      description: 'Position a card after another sibling card',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        cardKey: z.string().describe('Card key to reposition'),
        afterCardKey: z.string().describe('Card key to position after'),
      },
    },
    async ({ projectPrefix, cardKey, afterCardKey }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await (await ws.cardsOf(cardKey)).rank(cardKey, afterCardKey);
        return toolResult({ cardKey, afterCardKey });
      } catch (error) {
        return toolError('ranking card', error);
      }
    },
  );

  server.registerTool(
    'rank_card_by_index',
    {
      description: 'Position a card at a specific index among its siblings',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        cardKey: z.string().describe('Card key to reposition'),
        index: z.number().int().min(0).describe('Zero-based position index'),
      },
    },
    async ({ projectPrefix, cardKey, index }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await (await ws.cardsOf(cardKey)).rankAt(cardKey, index);
        return toolResult({ cardKey, index });
      } catch (error) {
        return toolError('ranking card by index', error);
      }
    },
  );

  // --- Phase 2: Resource Creation ---

  server.registerTool(
    'create_card_type',
    {
      description: 'Create a new card type',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        name: z.string().describe('Card type identifier'),
        workflowName: z.string().describe('Workflow to use for this card type'),
      },
    },
    async ({ projectPrefix, name, workflowName }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await ws.resources.create(name, 'cardTypes', {
          workflow: workflowName,
        });
        return toolResult({ name, workflowName });
      } catch (error) {
        return toolError('creating card type', error);
      }
    },
  );

  server.registerTool(
    'create_field_type',
    {
      description: 'Create a new field type',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        name: z.string().describe('Field type identifier'),
        dataType: z
          .enum([
            'boolean',
            'date',
            'dateTime',
            'enum',
            'integer',
            'list',
            'longText',
            'number',
            'person',
            'shortText',
          ])
          .describe('Data type for the field'),
      },
    },
    async ({ projectPrefix, name, dataType }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await ws.resources.create(name, 'fieldTypes', { dataType });
        return toolResult({ name, dataType });
      } catch (error) {
        return toolError('creating field type', error);
      }
    },
  );

  server.registerTool(
    'create_workflow',
    {
      description: 'Create a new workflow',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        name: z.string().describe('Workflow identifier'),
        content: z
          .string()
          .optional()
          .describe('JSON workflow definition (omit for default)'),
      },
    },
    async ({ projectPrefix, name, content }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await ws.resources.create(name, 'workflows', {
          content: content ? JSON.parse(content) : undefined,
        });
        return toolResult({ name });
      } catch (error) {
        return toolError('creating workflow', error);
      }
    },
  );

  server.registerTool(
    'create_link_type',
    {
      description: 'Create a new link type',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        name: z.string().describe('Link type identifier'),
      },
    },
    async ({ projectPrefix, name }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await ws.resources.create(name, 'linkTypes', {});
        return toolResult({ name });
      } catch (error) {
        return toolError('creating link type', error);
      }
    },
  );

  server.registerTool(
    'create_template',
    {
      description: 'Create a new template',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        name: z.string().describe('Template identifier'),
        content: z
          .string()
          .optional()
          .describe('JSON template definition (omit for default)'),
      },
    },
    async ({ projectPrefix, name, content }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await ws.resources.create(name, 'templates', {
          content: content ? JSON.parse(content) : undefined,
        });
        return toolResult({ name });
      } catch (error) {
        return toolError('creating template', error);
      }
    },
  );

  server.registerTool(
    'add_template_cards',
    {
      description: 'Add card(s) to a template',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        templateName: z.string().describe('Template to add cards to'),
        cardTypeName: z.string().describe('Card type for the new cards'),
        parentCard: z
          .string()
          .optional()
          .describe('Parent card key within template (omit for root)'),
        count: z
          .number()
          .int()
          .min(1)
          .default(1)
          .optional()
          .describe('Number of cards to add (default: 1)'),
      },
    },
    async (
      { projectPrefix, templateName, cardTypeName, parentCard, count },
      extra,
    ) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        const cards = await ws.templateCards.add(
          cardTypeName,
          templateName,
          parentCard,
          count ?? 1,
        );
        return toolResult({ templateName, created: cards });
      } catch (error) {
        return toolError('adding template cards', error);
      }
    },
  );

  // --- Phase 3: Resource Management ---

  const removableResourceTypes = z.enum([
    'calculations',
    'cardTypes',
    'fieldTypes',
    'graphModels',
    'graphViews',
    'linkTypes',
    'reports',
    'templates',
    'workflows',
  ]);

  server.registerTool(
    'delete_resource',
    {
      description:
        'Delete a resource of the workspace by its plural type (e.g. "workflows") and its name',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        resourceType: removableResourceTypes.describe(
          'Plural type of resource to delete, e.g. "cardTypes"',
        ),
        name: z
          .string()
          .describe(
            'Resource identifier in this workspace, or full resource name of that type',
          ),
      },
    },
    async ({ projectPrefix, resourceType, name }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await ws.resources.remove(name, resourceType);
        return toolResult({ resourceType, name });
      } catch (error) {
        return toolError('deleting resource', error);
      }
    },
  );

  server.registerTool(
    'validate_resource',
    {
      description: 'Validate a resource definition and return any errors',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        name: z
          .string()
          .describe('Full resource name (e.g., "prefix/cardTypes/myType")'),
      },
    },
    async ({ projectPrefix, name }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        const errors = await ws.resources.validate(name);
        return toolResult({
          name,
          valid: errors.length === 0,
          errors: errors.length ? errors.join('\n\n') : undefined,
        });
      } catch (error) {
        return toolError('validating resource', error);
      }
    },
  );

  server.registerTool(
    'update_file_resource',
    {
      description:
        'Update a file based resource (card types, field types, workflows, link types)',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        query: z.strictObject({
          key: z
            .string()
            .describe(
              "Property to update, e.g. displayName, workflow, customFields, dataType, states. An unknown key's error lists the keys the resource type takes",
            ),
          operation: arrayUpdateOperationSchema,
        }),
        resource: z
          .string()
          .regex(
            resourceNameRegex(
              'cardTypes',
              'fieldTypes',
              'linkTypes',
              'workflows',
            ),
          )
          .describe(
            'Full resource name (e.g., "prefix/{cardTypes|fieldTypes|linkTypes|workflows}/myResourceName")',
          ),
      },
    },
    async ({ projectPrefix, resource, query }, extra) => {
      const { key, operation } = query;
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await ws.changes.apply({
          kind: 'edit',
          target: resourceName(resource),
          updateKey: { key },
          operation,
        });
        return toolResult({
          resource,
          key,
          operation,
          text: 'Successfully updated',
        });
      } catch (error) {
        return toolError('updating resource', error);
      }
    },
  );

  server.registerTool(
    'update_folder_resource',
    {
      description:
        'Update folder based resource (calculations, graphModels, graphViews, reports, templates). With key "content", a change replaces the whole content file with `to`.',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        query: z.union([
          z.strictObject({
            key: z
              .enum(BASE_PROPERTY_KEYS)
              .describe('Available property keys to update'),
            operation: changeOperationSchema,
          }),
          z.strictObject({
            key: z.literal('content'),
            subKey: z
              .enum(SUB_PROPERTY_KEYS)
              .describe('Content sub-key to update'),
            operation: contentChangeOperationSchema,
          }),
        ]),
        resource: z
          .string()
          .regex(
            resourceNameRegex(
              'calculations',
              'graphModels',
              'graphViews',
              'reports',
              'templates',
            ),
          )
          .describe(
            'Full resource name (e.g., "prefix/{calculations|graphModels|graphViews|reports|templates}/myResourceName")',
          ),
      },
    },
    async ({ projectPrefix, resource, query }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        if (query.key === 'content') {
          await checkCurrentContent(
            ws,
            resource,
            query.subKey,
            query.operation.target,
          );
        }
        const updateKey =
          query.key === 'content'
            ? ({ key: 'content', subKey: query.subKey } as const)
            : { key: query.key };
        await ws.changes.apply({
          kind: 'edit',
          target: resourceName(resource),
          updateKey,
          operation: query.operation,
        });
        return toolResult({
          resource,
          key: query.key,
          ...(query.key === 'content' ? { subKey: query.subKey } : {}),
          operation: query.operation,
          text: 'Successfully updated',
        });
      } catch (error) {
        return toolError('updating resource', error);
      }
    },
  );

  // --- Phase 4: Calculations & Queries ---

  server.registerTool(
    'create_calculation',
    {
      description: 'Create a new calculation definition',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        name: z.string().describe('Calculation identifier'),
      },
    },
    async ({ projectPrefix, name }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await ws.resources.create(name, 'calculations', {});
        return toolResult({ name });
      } catch (error) {
        return toolError('creating calculation', error);
      }
    },
  );

  server.registerTool(
    'run_query',
    {
      description:
        "Run a predefined query against the project, with its inputs in options. 'card': card details with fields, links and allowed operations ({ cardKey } or { cardKeys }; none for all cards). 'tree': the card tree ({ cardKey, recursive? } for a subtree; none for the whole workspace).",
      inputSchema: {
        projectPrefix: projectPrefixParam,
        queryName: z.enum(QUERY_NAMES).describe('Query type to run'),
        options: z
          .union(QUERY_NAMES.map((name) => queryOptions[name]))
          .optional()
          .describe("The query's inputs, as the description lists them"),
      },
    },
    async ({ projectPrefix, queryName, options }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        const results = await ws.queries.runQuery(queryName, options);
        return toolResult({ results });
      } catch (error) {
        return toolError('running query', error);
      }
    },
  );

  server.registerTool(
    'run_logic_program',
    {
      description:
        "Run a logic program (Clingo/ASP) over the project's facts, the same ones calculations and reports read. " +
        'Returns only the atoms the program shows: add `#show name/arity.` for each predicate you want back, for example `open(C) :- field(C, "workflowState", "Open"). #show open/1.` ' +
        'Atoms come back grouped by predicate as `shown: [{ predicate, count, atoms }]`; `shownCount` and `predicateCount` are the totals. ' +
        'Large answers are cut short (`truncated: true`), but every count stays complete, so `#show` a `#count` aggregate to count. ' +
        'Card keys are unquoted constants (`parent(C, decision_5)`). Field values are strings, except integer fields, which are numbers, and `templateCardKey`, which is a constant. ' +
        'Use your own predicate names: result, childResult, childObject, order, queryError and field/4 belong to the query language, which shows them as well.',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        query: z
          .string()
          .describe('Clingo/ASP logic program source, with #show directives'),
      },
    },
    async ({ projectPrefix, query }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        const answer = await ws.queries.solve(query);
        return toolResult({ ...answer });
      } catch (error) {
        return toolError('running logic program', error);
      }
    },
  );

  server.registerTool(
    'create_report',
    {
      description: 'Create a new report definition',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        name: z.string().describe('Report identifier'),
      },
    },
    async ({ projectPrefix, name }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await ws.resources.create(name, 'reports', {});
        return toolResult({ name });
      } catch (error) {
        return toolError('creating report', error);
      }
    },
  );

  server.registerTool(
    'create_graph_model',
    {
      description: 'Create a new graph model definition',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        name: z.string().describe('Graph model identifier'),
      },
    },
    async ({ projectPrefix, name }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await ws.resources.create(name, 'graphModels', {});
        return toolResult({ name });
      } catch (error) {
        return toolError('creating graph model', error);
      }
    },
  );

  server.registerTool(
    'create_graph_view',
    {
      description: 'Create a new graph view definition',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        name: z.string().describe('Graph view identifier'),
      },
    },
    async ({ projectPrefix, name }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        await ws.resources.create(name, 'graphViews', {});
        return toolResult({ name });
      } catch (error) {
        return toolError('creating graph view', error);
      }
    },
  );

  server.registerTool(
    'run_report',
    {
      description:
        'Execute a report and return results. A check report also returns its exit code.',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        reportName: z.string().describe('Report name to execute'),
        cardKey: z
          .string()
          .optional()
          .describe(
            'Card key as report context; without it, the report runs without a card',
          ),
        parameters: z
          .record(z.string(), z.unknown())
          .default({})
          .optional()
          .describe('Additional report parameters'),
      },
    },
    async ({ projectPrefix, reportName, cardKey, parameters }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        const { content, exitCode } = await ws.queries.runReport(reportName, {
          ...parameters,
          ...(cardKey && { cardKey }),
        });
        return toolResult({
          reportName,
          ...(cardKey && { cardKey }),
          report: content,
          ...(exitCode !== undefined && { exitCode }),
        });
      } catch (error) {
        return toolError('running report', error);
      }
    },
  );

  server.registerTool(
    'run_graph',
    {
      description:
        'Render a graph from a graph model and a graph view, as the graph macro does in card content. Returns the graph as SVG markup.',
      inputSchema: {
        projectPrefix: projectPrefixParam,
        model: z.string().describe('Graph model resource name'),
        view: z.string().describe('Graph view resource name'),
        cardKey: z
          .string()
          .optional()
          .describe(
            'Card the graph is drawn for; most views need it ({{cardKey}} in the view)',
          ),
        parameters: z
          .record(z.string(), z.unknown())
          .optional()
          .describe(
            "Additional view parameters, checked against the view's schema",
          ),
      },
    },
    async ({ projectPrefix, model, view, cardKey, parameters }, extra) => {
      try {
        const ws = await resolveWorkspace(
          directory,
          projectPrefix,
          extra,
          server,
        );
        const svg = await ws.queries.runGraph({
          model,
          view,
          cardKey,
          parameters,
        });
        return { content: [{ type: 'text' as const, text: svg }] };
      } catch (error) {
        return toolError('running graph', error);
      }
    },
  );
}
