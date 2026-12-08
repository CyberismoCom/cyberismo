// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  McpServer,
  type RegisteredTool,
  type ToolCallback,
} from '@modelcontextprotocol/sdk/server/mcp.js';
import type {
  AnySchema,
  ZodRawShapeCompat,
} from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

/**
 * An MCP server whose tools reject arguments they do not declare.
 *
 * The SDK turns a tool's input shape into a plain zod object, which drops
 * unknown keys: a misnamed optional argument (`parentCardKey` for
 * `parentKey`) would be ignored and the tool would do something else than
 * asked. Here every tool's input schema is made strict instead, so the call
 * fails with the unknown key named, and the listed JSON schema gets
 * `additionalProperties: false`.
 *
 * A tool that declares `projectPrefix` lists it as `workspacePrefix`, its
 * name since the card repository is called a workspace. It still accepts
 * the earlier name `projectPrefix`, and its callback gets the prefix as
 * `projectPrefix` either way.
 */
export class StrictMcpServer extends McpServer {
  override registerTool<
    OutputArgs extends ZodRawShapeCompat | AnySchema,
    InputArgs extends undefined | ZodRawShapeCompat | AnySchema = undefined,
  >(
    name: string,
    config: {
      title?: string;
      description?: string;
      inputSchema?: InputArgs;
      outputSchema?: OutputArgs;
      annotations?: ToolAnnotations;
      _meta?: Record<string, unknown>;
    },
    cb: ToolCallback<InputArgs>,
  ): RegisteredTool {
    let input = config.inputSchema;
    if (isRawShape(input) && LEGACY_PREFIX in input) {
      input = workspaceShape(input) as unknown as InputArgs;
      cb = acceptLegacyPrefix(cb);
    }
    const strictInput =
      input === undefined
        ? undefined // No arguments; the SDK ignores any given.
        : input instanceof z.core.$ZodType
          ? input // A whole schema states its own strictness.
          : // A raw shape. This package uses only zod 4; the cast is needed
            // because the SDK's signature, which an override cannot narrow,
            // also admits zod 3 shapes.
            z.strictObject(input as z.core.$ZodShape);
    return super.registerTool(
      name,
      // The strict copy parses to the same type, but TypeScript cannot tie
      // a new schema back to the type parameter.
      { ...config, inputSchema: strictInput as InputArgs },
      cb,
    );
  }
}

// The earlier name of the parameter 'workspacePrefix'.
const LEGACY_PREFIX = 'projectPrefix';

function isRawShape(input: unknown): input is Record<string, unknown> {
  return (
    typeof input === 'object' &&
    input !== null &&
    !(input instanceof z.core.$ZodType)
  );
}

// Both names are optional in the schema, so that a caller can use either;
// acceptLegacyPrefix demands one of them.
function workspaceShape(shape: Record<string, unknown>) {
  return {
    workspacePrefix: z
      .string()
      .optional()
      .describe(
        'Workspace prefix. Required. Call list_workspaces to see available workspaces.',
      ),
    ...shape,
    [LEGACY_PREFIX]: z
      .string()
      .optional()
      .describe('Deprecated: the earlier name of workspacePrefix.'),
  };
}

function acceptLegacyPrefix<T>(cb: T): T {
  const call = cb as (args: Record<string, unknown>, extra: unknown) => unknown;
  return ((args: Record<string, unknown>, extra: unknown) => {
    const { workspacePrefix, [LEGACY_PREFIX]: legacy, ...rest } = args;
    const prefix = workspacePrefix ?? legacy;
    if (typeof prefix !== 'string') {
      return {
        content: [
          {
            type: 'text' as const,
            text: 'Error: workspacePrefix is required. Call list_workspaces to see available workspaces.',
          },
        ],
        isError: true as const,
      };
    }
    return call({ ...rest, [LEGACY_PREFIX]: prefix }, extra);
  }) as T;
}
