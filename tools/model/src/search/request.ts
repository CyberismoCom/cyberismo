// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The check in front of the search port: a request that passes is
// canonical, so every backend can trust it. It runs on the server and, for
// the static site, in the browser.
import { z } from 'zod';

import { WorkflowCategory } from '../interfaces/resource-interfaces.js';
import { MAX_SEARCH_LIMIT } from '../interfaces/search.js';

const name = z.string().min(1);
const names = z.array(z.string()).min(1);
const field = { on: z.literal('field'), name };
const finite = z.number().nullable();
const day = z.string().nullable();

// Which data types take which filter. Ranges over dateTime come later.
const listed = z.enum(['enum', 'list', 'person']);
const numeric = z.enum(['integer', 'number']);

/** One search filter; anyOf is never empty. */
export const searchFilterSchema = z.union([
  z.strictObject({ on: z.enum(['cardType', 'labels']), anyOf: names }),
  z.strictObject({
    on: z.literal('state'),
    anyOf: z
      .array(
        z.union([
          z.strictObject({ name }),
          z.strictObject({ category: z.enum(WorkflowCategory) }),
        ]),
      )
      .min(1),
  }),
  z.strictObject({
    ...field,
    dataType: z.literal('boolean'),
    // 'true' and 'false' as text, as a query string sends them.
    anyOf: z
      .array(
        z.union([
          z.boolean(),
          z.enum(['true', 'false']).transform((value) => value === 'true'),
        ]),
      )
      .min(1),
  }),
  z.strictObject({ ...field, dataType: listed, anyOf: names }),
  z.strictObject({
    ...field,
    dataType: numeric,
    between: z.tuple([finite, finite]),
  }),
  z.strictObject({
    ...field,
    dataType: z.literal('date'),
    between: z.tuple([day, day]),
  }),
  z.strictObject({
    ...field,
    dataType: z.enum([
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
    ]),
    isEmpty: z.boolean(),
  }),
]);

/** The body of a search: what the port's SearchQuery is made from. */
export const searchRequestSchema = z.strictObject({
  text: z.string(),
  projects: z.array(name).optional(),
  filters: z.array(searchFilterSchema).optional(),
  prefix: z.boolean().optional(),
  limit: z.number().int().min(0).max(MAX_SEARCH_LIMIT).optional(),
  offset: z.number().int().min(0).optional(),
});

/** A search request that passed the check, in canonical form. */
export type ParsedSearchRequest = z.output<typeof searchRequestSchema>;

/**
 * Checks a search request and makes it canonical.
 * @throws z.ZodError when it is not valid; callers map it to their own
 *   validation error.
 */
export function parseSearchRequest(input: unknown): ParsedSearchRequest {
  return searchRequestSchema.parse(input);
}
