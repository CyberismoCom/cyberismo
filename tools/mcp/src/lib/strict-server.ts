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
import { withLogContext } from '@cyberismo/node-common/log';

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
 * What a tool logs carries the project its call names (`projectPrefix`).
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
    const input = config.inputSchema;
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
      withProjectLogContext(cb),
    );
  }
}

// The callback, run in a log context with the project its arguments name.
function withProjectLogContext<T>(cb: T): T {
  const run = cb as (...params: unknown[]) => unknown;
  return ((...params: unknown[]) => {
    const [args] = params;
    const prefix =
      typeof args === 'object' && args !== null && 'projectPrefix' in args
        ? args.projectPrefix
        : undefined;
    return typeof prefix === 'string'
      ? withLogContext({ project: prefix }, () => run(...params))
      : run(...params);
  }) as T;
}
