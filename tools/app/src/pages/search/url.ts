// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The results page keeps everything that changes the results in its URL, in
// readable parameters:
//   q         the words as typed
//   projects  absent for this project, `all`, or a comma list of prefixes
//   type      a card type's resource name, one parameter per value
//   label     a label, one parameter per value
//   state     a state name, or a category as `@active`, one per value
//   f         a field filter as JSON, one per filter
//   n         how many hits are loaded, when more than one page

import type {
  SearchFilter,
  SearchRequest,
  WorkflowCategory,
} from '@cyberismo/model';
import { searchFilterSchema } from '@cyberismo/model/search/request';
import { PAGE_SIZE } from './paging';

/** The most hits a link may ask to load. */
export const MAX_LOADED = 1000;

export type FieldFilter = Extract<SearchFilter, { on: 'field' }>;

/** This project, every project the user may read, or the listed ones. */
export type Scope = 'this' | 'all' | string[];

export interface SearchState {
  q: string;
  projects: Scope;
  types: string[];
  labels: string[];
  /** State names, and categories as `@category`. */
  states: string[];
  fields: FieldFilter[];
  n: number;
  /** An `f` parameter is not a filter, as in a link edited by hand. */
  malformed?: boolean;
}

/** The URL's state value of a state category. */
export const categoryValue = (category: WorkflowCategory) => `@${category}`;

/** The category of a state value, if it names one. */
export const categoryOf = (value: string) =>
  value.startsWith('@') ? (value.slice(1) as WorkflowCategory) : undefined;

/** A field filter as the search takes it, else undefined. */
function parseField(raw: string): FieldFilter | undefined {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const parsed = searchFilterSchema.safeParse(json);
  // The filter bar only sets isEmpty: true; a link's isEmpty: false is not
  // one of its filters.
  return parsed.success &&
    parsed.data.on === 'field' &&
    !('isEmpty' in parsed.data && !parsed.data.isEmpty)
    ? parsed.data
    : undefined;
}

/** How many hits to load: a page at least, and at most MAX_LOADED. */
function parseN(raw: string | null) {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n)
    ? Math.min(Math.max(n, PAGE_SIZE), MAX_LOADED)
    : PAGE_SIZE;
}

export function parseSearchParams(params: URLSearchParams): SearchState {
  const projects = params.get('projects');
  const raw = params.getAll('f');
  const fields = raw.map(parseField).filter((f) => f !== undefined);
  return {
    q: params.get('q') ?? '',
    projects: !projects
      ? 'this'
      : projects === 'all'
        ? 'all'
        : projects.split(',').filter(Boolean),
    types: params.getAll('type'),
    labels: params.getAll('label'),
    states: params.getAll('state'),
    fields,
    n: parseN(params.get('n')),
    ...(fields.length < raw.length && { malformed: true }),
  };
}

export function toSearchParams(state: SearchState): URLSearchParams {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.projects === 'all') params.set('projects', 'all');
  else if (state.projects !== 'this')
    params.set('projects', state.projects.join(','));
  for (const type of state.types) params.append('type', type);
  for (const label of state.labels) params.append('label', label);
  for (const value of state.states) params.append('state', value);
  for (const field of state.fields) params.append('f', JSON.stringify(field));
  if (state.n > PAGE_SIZE) params.set('n', String(state.n));
  return params;
}

/** Whether more than one project is in scope. */
export const severalProjects = (projects: Scope) =>
  projects === 'all' || (projects !== 'this' && projects.length > 1);

/** The prefixes a scope sends; none for every project. */
export function scopeProjects(
  projects: Scope,
  prefix: string,
): string[] | undefined {
  if (projects === 'all') return undefined;
  return projects === 'this' ? [prefix] : projects;
}

/** The state's filters and scope with nothing set. */
export const CLEARED = {
  projects: 'this',
  types: [],
  states: [],
  labels: [],
  fields: [],
} satisfies Partial<SearchState>;

/**
 * The search the state asks for; paging is added per request. The last word
 * matches as a prefix, as in the quick search, so "See all" shows its hits.
 */
export function toRequest(state: SearchState, prefix: string): SearchRequest {
  const filters: SearchFilter[] = [];
  if (state.types.length) filters.push({ on: 'cardType', anyOf: state.types });
  if (state.states.length)
    filters.push({
      on: 'state',
      anyOf: state.states.map((value) => {
        const category = categoryOf(value);
        return category ? { category } : { name: value };
      }),
    });
  if (state.labels.length) filters.push({ on: 'labels', anyOf: state.labels });
  filters.push(...state.fields);
  const projects = scopeProjects(state.projects, prefix);
  return {
    text: state.q,
    prefix: true,
    ...(projects && { projects }),
    ...(filters.length && { filters }),
  };
}
