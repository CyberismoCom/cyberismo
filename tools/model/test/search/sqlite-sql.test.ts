// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { describe, expect, it } from 'vitest';

import type { SearchQuery } from '../../src/interfaces/search.js';
import {
  matchText,
  search,
  type SqlSearchProject,
} from '../../src/search/sqlite-sql.js';

// The statements a query sends, from a database that answers
// every statement with no rows.
async function sent(
  query: Partial<SearchQuery>,
  projects: SqlSearchProject[] = [{ prefix: 'p', path: '/p' }],
) {
  const statements: { sql: string; params: unknown[] }[] = [];
  const db = drizzle(async (sql, params) => {
    statements.push({ sql, params });
    return { rows: [] };
  });
  await search(
    db,
    { text: '', projects: ['p'], limit: 20, offset: 0, ...query },
    projects,
  );
  return statements;
}

describe('SQLite search SQL', () => {
  it('quotes each word, stems it, and matches the key whole', () => {
    expect(matchText('Policies "work"')).toBe(
      '({title content fields links rendered}: "polici" OR key: "policies") AND ' +
        '({title content fields links rendered}: "work" OR key: "work")',
    );
  });

  it('adds a raw prefix for the last word with prefix', () => {
    expect(matchText('policies work', true)).toBe(
      '({title content fields links rendered}: "polici" OR key: "policies") AND ' +
        '({title content fields links rendered}: "work" OR key: "work" OR raw: "work"*)',
    );
    expect(matchText('policies w', true)).toBe(
      '({title content fields links rendered}: "polici" OR key: "policies") AND ' +
        '({title content fields links rendered}: "w" OR key: "w")',
    );
    expect(matchText(' - " ')).toBeNull();
  });

  it('sends nothing without words and filters, or without projects', async () => {
    expect(await sent({})).toEqual([]);
    expect(await sent({ text: 'word' }, [])).toEqual([]);
  });
});
