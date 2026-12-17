// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The check in front of the search port: a request that passes is
// canonical and bounded, so every backend can trust it. It runs on the
// server and, for the static site, in the browser. Parsing its output again
// gives the same output.
import { z } from 'zod';

import { WorkflowCategory } from '../interfaces/resource-interfaces.js';
import { MAX_SEARCH_LIMIT } from '../interfaces/search.js';
import { words } from './text.js';

/** The hits one search returns unless it asks for another limit. */
export const SEARCH_LIMIT = 20;

// Bounds on the work one search may ask for.
export const MAX_SEARCH_TEXT = 500;
export const MAX_SEARCH_TERMS = 32;
export const MAX_SEARCH_FILTERS = 20;
export const MAX_FILTER_VALUES = 100;
const MAX_PROJECTS = 100;

const name = z.string().min(1);
const values = <T extends z.ZodType>(value: T) =>
  z.array(value).min(1).max(MAX_FILTER_VALUES);
const field = { on: z.literal('field'), name };

// A calendar date, YYYY-MM-DD, that exists.
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, 'not a calendar date');

// Which data types take which filter. Ranges over dateTime come later.
const DATA_TYPES = [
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
] as const;

/**
 * One search filter: exactly one of its forms, with no other keys; anyOf
 * is never empty.
 */
export const searchFilterSchema = z.union([
  z.strictObject({ on: z.enum(['cardType', 'labels']), anyOf: values(name) }),
  z.strictObject({
    on: z.literal('state'),
    anyOf: values(
      z.union([
        z.strictObject({ name }),
        z.strictObject({ category: z.enum(WorkflowCategory) }),
      ]),
    ),
  }),
  z.strictObject({
    ...field,
    dataType: z.literal('boolean'),
    // 'true' and 'false' as text, as a query string sends them.
    anyOf: values(
      z.union([
        z.boolean(),
        z.enum(['true', 'false']).transform((value) => value === 'true'),
      ]),
    ),
  }),
  z.strictObject({
    ...field,
    dataType: z.enum(['enum', 'list', 'person']),
    anyOf: values(name),
  }),
  z.strictObject({
    ...field,
    dataType: z.enum(['integer', 'number']),
    // z.number() refuses NaN and the infinities.
    between: z.tuple([z.number().nullable(), z.number().nullable()]),
  }),
  z.strictObject({
    ...field,
    dataType: z.literal('date'),
    between: z.tuple([day.nullable(), day.nullable()]),
  }),
  z.strictObject({
    ...field,
    dataType: z.enum(DATA_TYPES),
    isEmpty: z.boolean(),
  }),
]);

const projects = z.array(name).max(MAX_PROJECTS).optional();

/** The body of a search: what the port's SearchQuery is made from. */
export const searchRequestSchema = z.strictObject({
  text: z
    .string()
    .max(MAX_SEARCH_TEXT)
    .refine(
      (text) => words(text).length <= MAX_SEARCH_TERMS,
      `at most ${MAX_SEARCH_TERMS} words`,
    ),
  projects,
  filters: z.array(searchFilterSchema).max(MAX_SEARCH_FILTERS).optional(),
  prefix: z.boolean().optional(),
  limit: z.number().int().min(0).max(MAX_SEARCH_LIMIT).default(SEARCH_LIMIT),
  offset: z.number().int().min(0).default(0),
});

/** The body of a request for the filter menus. */
export const searchFiltersSchema = z.strictObject({
  projects,
  cardTypes: z.array(name).max(MAX_FILTER_VALUES).optional(),
});

/**
 * Checks a search request and makes it canonical.
 * @throws z.ZodError when it is not valid; callers map it to their own
 *   validation error.
 */
export function parseSearchRequest(
  input: unknown,
): z.output<typeof searchRequestSchema> {
  return searchRequestSchema.parse(input);
}
