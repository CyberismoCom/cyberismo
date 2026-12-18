// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorkflowCategory } from '@cyberismo/model';
import type {
  SearchBackend,
  SearchDocument,
  SearchFilter,
  SearchFilterOptions,
  SearchRequest,
  SearchQuery,
} from '@cyberismo/model';
import { localFolder } from '../../src/api/directory/local-folder.js';
import type { ProjectDirectory } from '../../src/api/directory/project-directory.js';
import {
  PERMIT_ALL,
  PERMIT_READ,
  type Permits,
} from '../../src/api/authorization.js';
import type { RenderStoreFactory } from '../../src/infra/render/render-store.js';
import { DHValidationError } from '../../src/shared/exceptions/index.js';
import { SYSTEM_ACTOR } from '../../src/infra/tx/tx-record.js';
import { buildProject, type ProjectSpec } from '../helpers/project-builder.js';
import { doc, field, query } from './fixtures.js';

/**
 * The backend layer of the search contract as a vitest suite: what
 * CardSearch relies on from every SearchBackend. `makeBackend` gives a
 * fresh, empty backend whose directory holds the projects in PROJECTS
 * (fixtures.ts). The suite compares which cards match, the total and the
 * order, never scores.
 *
 * It lives in data-handler's tests and changes with the port: a backend in
 * another package runs it by importing this file. Words whose stems the
 * Snowball package and Postgres might disagree on are avoided.
 */
export function backendCases(
  name: string,
  makeBackend: () => Promise<SearchBackend>,
) {
  describe(`search backend contract: ${name}`, () => {
    async function holding(documents: SearchDocument[]) {
      const backend = await makeBackend();
      await backend.upsert(documents);
      return backend;
    }

    // The keys of the hits, in order.
    const keys = async (backend: SearchBackend, q: SearchQuery) =>
      (await backend.search(q)).hits.map((hit) => hit.key);

    describe('words', () => {
      it('needs every word to match somewhere in the card', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', { title: 'Risk register', content: 'owner' }),
          doc('alpha', 'alpha_2', { title: 'Risk' }),
          doc('alpha', 'alpha_3', { content: 'register' }),
        ]);
        expect(await keys(backend, query('risk register'))).toEqual([
          'alpha_1',
        ]);
        expect((await backend.search(query('risk register'))).total).toBe(1);
      });

      it('takes quotes, - and OR as plain text', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', { content: 'access control' }),
          doc('alpha', 'alpha_2', { content: 'access' }),
          doc('alpha', 'alpha_3', { content: 'control' }),
        ]);
        expect(await keys(backend, query('"access control"'))).toEqual([
          'alpha_1',
        ]);
        expect(await keys(backend, query('access -control'))).toEqual([
          'alpha_1',
        ]);
        expect(await keys(backend, query('access OR control'))).toEqual([]);
        expect(await keys(backend, query('access" control'))).toEqual([
          'alpha_1',
        ]);
      });

      it('finds stemmed forms', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', { content: 'The policy applies.' }),
          doc('alpha', 'alpha_2', { content: 'Unrelated text.' }),
        ]);
        expect(await keys(backend, query('policies'))).toEqual(['alpha_1']);
      });

      it('matches the last word as a prefix only with prefix', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', { content: 'calculation results' }),
          doc('alpha', 'alpha_2', { content: 'calendar' }),
        ]);
        expect(await keys(backend, query('calcu'))).toEqual([]);
        expect(await keys(backend, query('calcu', { prefix: true }))).toEqual([
          'alpha_1',
        ]);
        expect(
          await keys(backend, query('results calcu', { prefix: true })),
        ).toEqual(['alpha_1']);
        // Only the last word is a prefix.
        expect(
          await keys(backend, query('calcu results', { prefix: true })),
        ).toEqual([]);
      });

      it('matches a prefix longer than the stem of the word it is typed from', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', { content: 'policies' }),
          doc('alpha', 'alpha_2', { content: 'police' }),
        ]);
        expect(
          await keys(backend, query('policies', { prefix: true })),
        ).toEqual(['alpha_1']);
      });

      it('matches a 1-character last word whole, not as a prefix', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', { content: 'plan b' }),
          doc('alpha', 'alpha_2', { content: 'plan backup' }),
        ]);
        expect(await keys(backend, query('plan b', { prefix: true }))).toEqual([
          'alpha_1',
        ]);
        expect(await keys(backend, query('plan ba', { prefix: true }))).toEqual(
          ['alpha_2'],
        );
      });
    });

    describe('keys', () => {
      it('matches a key whole, in any case, and ranks it first', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_ab12cdes', { title: 'Card' }),
          doc('alpha', 'alpha_2', {
            title: 'alpha_ab12cdes alpha_ab12cdes',
            content: 'alpha_ab12cdes',
          }),
          doc('alpha', 'alpha_ab12', { title: 'Other' }),
        ]);
        expect(await keys(backend, query('ALPHA_AB12CDES'))).toEqual([
          'alpha_ab12cdes',
          'alpha_2',
        ]);
        // A key never matches as a prefix; the words in alpha_2 do.
        expect(
          await keys(backend, query('alpha_ab1', { prefix: true })),
        ).toEqual(['alpha_2']);
      });

      it('ranks a key hit above a title hit above a content hit above a rendered-only hit', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_4', { rendered: 'firewall' }),
          doc('alpha', 'alpha_3', { content: 'firewall' }),
          doc('alpha', 'alpha_2', { title: 'Firewall' }),
          doc('alpha', 'firewall'),
        ]);
        expect(await keys(backend, query('firewall'))).toEqual([
          'firewall',
          'alpha_2',
          'alpha_3',
          'alpha_4',
        ]);
      });
    });

    describe('links', () => {
      it('finds a link by its type, its target key and its description', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', {
            links: 'mitigates alpha_9 covers the backups',
          }),
          doc('alpha', 'alpha_2'),
        ]);
        for (const words of ['mitigates', 'alpha_9', 'backups'])
          expect(await keys(backend, query(words))).toEqual(['alpha_1']);
      });

      it('ranks a card linking to a key below the card with that key and below title hits', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', { links: 'relates to alpha_9' }),
          doc('alpha', 'alpha_2', { title: 'alpha_9' }),
          doc('alpha', 'alpha_9', { title: 'Target' }),
        ]);
        expect(await keys(backend, query('alpha_9'))).toEqual([
          'alpha_9',
          'alpha_2',
          'alpha_1',
        ]);
      });
    });

    describe('order and paging', () => {
      it('gives no hits for empty text without filters', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', { title: 'A' }),
        ]);
        expect(await backend.search(query(''))).toEqual({ hits: [], total: 0 });
        expect(await backend.search(query('  " - '))).toEqual({
          hits: [],
          total: 0,
        });
      });

      it('orders empty text by title in any case, then project and key', async () => {
        const backend = await holding([
          doc('beta', 'beta_1', { title: 'B' }),
          doc('alpha', 'alpha_2', { title: 'B' }),
          doc('alpha', 'alpha_1', { title: 'B' }),
          doc('beta', 'beta_2', { title: 'a' }),
        ]);
        const all = await backend.search(
          query('', {
            filters: [
              {
                on: 'cardType',
                anyOf: ['alpha/cardTypes/page', 'beta/cardTypes/page'],
              },
            ],
          }),
        );
        expect(all.hits.map((hit) => hit.key)).toEqual([
          'beta_2',
          'alpha_1',
          'alpha_2',
          'beta_1',
        ]);
      });

      it('breaks score ties by project, then key, and pages through them without repeats', async () => {
        const documents = ['beta', 'alpha'].flatMap((project) =>
          [5, 3, 1, 4, 2].map((n) =>
            doc(project, `${project}_${n}`, { content: 'same words' }),
          ),
        );
        const backend = await holding(documents);
        const full = await keys(backend, query('same'));
        expect(full).toEqual([
          'alpha_1',
          'alpha_2',
          'alpha_3',
          'alpha_4',
          'alpha_5',
          'beta_1',
          'beta_2',
          'beta_3',
          'beta_4',
          'beta_5',
        ]);
        const paged: string[] = [];
        for (let offset = 0; offset < 10; offset += 3) {
          const page = await backend.search(
            query('same', { limit: 3, offset }),
          );
          expect(page.total).toBe(10);
          paged.push(...page.hits.map((hit) => hit.key));
        }
        expect(paged).toEqual(full);
      });

      it('searches only the projects asked for', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', { content: 'shared' }),
          doc('beta', 'beta_1', { content: 'shared' }),
        ]);
        const hits = (
          await backend.search(query('shared', { projects: ['beta'] }))
        ).hits;
        expect(hits.map((hit) => [hit.project, hit.key])).toEqual([
          ['beta', 'beta_1'],
        ]);
        expect(await backend.search(query('shared', { projects: [] }))).toEqual(
          { hits: [], total: 0 },
        );
      });
    });

    describe('filters', () => {
      it('filters by card type and by labels', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', {
            content: 'item',
            cardType: 'alpha/cardTypes/risk',
            labels: ['urgent', 'q1'],
          }),
          doc('alpha', 'alpha_2', { content: 'item', labels: ['q1'] }),
          doc('alpha', 'alpha_3', { content: 'item' }),
        ]);
        expect(
          await keys(
            backend,
            query('item', {
              filters: [{ on: 'cardType', anyOf: ['alpha/cardTypes/risk'] }],
            }),
          ),
        ).toEqual(['alpha_1']);
        expect(
          await keys(
            backend,
            query('', { filters: [{ on: 'labels', anyOf: ['q1', 'none'] }] }),
          ),
        ).toEqual(['alpha_1', 'alpha_2']);
        // Two filters on labels ask for both.
        expect(
          await keys(
            backend,
            query('', {
              filters: [
                { on: 'labels', anyOf: ['q1'] },
                { on: 'labels', anyOf: ['urgent'] },
              ],
            }),
          ),
        ).toEqual(['alpha_1']);
      });

      it('filters by state name, category, or both together', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', {
            title: 'a',
            workflowState: 'Draft',
            stateCategory: WorkflowCategory.initial,
          }),
          doc('alpha', 'alpha_2', {
            title: 'b',
            workflowState: 'Doing',
            stateCategory: WorkflowCategory.active,
          }),
          doc('alpha', 'alpha_3', {
            title: 'c',
            workflowState: 'Done',
            stateCategory: WorkflowCategory.closed,
          }),
          // The same name in another category in another project.
          doc('beta', 'beta_1', {
            title: 'd',
            workflowState: 'Draft',
            stateCategory: WorkflowCategory.active,
          }),
        ]);
        const state = (
          ...anyOf: ({ name: string } | { category: WorkflowCategory })[]
        ) => keys(backend, query('', { filters: [{ on: 'state', anyOf }] }));
        expect(await state({ category: WorkflowCategory.active })).toEqual([
          'alpha_2',
          'beta_1',
        ]);
        expect(
          await state({ category: WorkflowCategory.closed }, { name: 'Draft' }),
        ).toEqual(['alpha_1', 'alpha_3', 'beta_1']);
        expect(await state({ name: 'Draft' })).toEqual(['alpha_1', 'beta_1']);
      });

      it('matches enums by key, persons by email and lists by any key', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', {
            fields: [
              field('alpha/fieldTypes/priority', 'enum', 'high', 'High'),
              field('alpha/fieldTypes/owner', 'person', 'ann@example.com'),
              field(
                'alpha/fieldTypes/tags',
                'list',
                ['red', 'blue'],
                'Red, Blue',
              ),
            ],
          }),
          doc('alpha', 'alpha_2', {
            fields: [
              field('alpha/fieldTypes/priority', 'enum', 'low', 'Low'),
              field('alpha/fieldTypes/owner', 'person', 'bob@example.com'),
              field('alpha/fieldTypes/tags', 'list', ['green'], 'Green'),
            ],
          }),
        ]);
        const fieldFilter = (
          name: string,
          dataType: 'enum' | 'person' | 'list',
          anyOf: string[],
        ) =>
          keys(
            backend,
            query('', {
              filters: [
                {
                  on: 'field',
                  name: `alpha/fieldTypes/${name}`,
                  dataType,
                  anyOf,
                },
              ],
            }),
          );
        expect(await fieldFilter('priority', 'enum', ['high'])).toEqual([
          'alpha_1',
        ]);
        expect(await fieldFilter('priority', 'enum', ['High'])).toEqual([]);
        expect(
          await fieldFilter('owner', 'person', ['bob@example.com']),
        ).toEqual(['alpha_2']);
        expect(await fieldFilter('tags', 'list', ['blue', 'green'])).toEqual([
          'alpha_1',
          'alpha_2',
        ]);
        // The display text is searchable as words.
        expect(await keys(backend, query('high'))).toEqual(['alpha_1']);
      });

      it('matches booleans', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', {
            fields: [field('alpha/fieldTypes/done', 'boolean', true, 'Yes')],
          }),
          doc('alpha', 'alpha_2', {
            fields: [field('alpha/fieldTypes/done', 'boolean', false, 'No')],
          }),
        ]);
        const done = (anyOf: boolean[]) =>
          keys(
            backend,
            query('', {
              filters: [
                {
                  on: 'field',
                  name: 'alpha/fieldTypes/done',
                  dataType: 'boolean',
                  anyOf,
                },
              ],
            }),
          );
        expect(await done([true])).toEqual(['alpha_1']);
        expect(await done([false])).toEqual(['alpha_2']);
        expect(await done([true, false])).toEqual(['alpha_1', 'alpha_2']);
      });

      it('takes both ends of a range, and an open end', async () => {
        const backend = await holding(
          [
            ['2026-01-01', 0.1],
            ['2026-01-15', 0.3],
            ['2026-01-31', 2],
          ].map(([date, number], i) =>
            doc('alpha', `alpha_${i + 1}`, {
              fields: [
                field('alpha/fieldTypes/due', 'date', date),
                field('alpha/fieldTypes/score', 'number', number),
              ],
            }),
          ),
        );
        const between = (
          name: 'due' | 'score',
          range: [string | number | null, string | number | null],
        ) =>
          keys(
            backend,
            query('', {
              filters: [
                {
                  on: 'field',
                  name: `alpha/fieldTypes/${name}`,
                  dataType: name === 'due' ? 'date' : 'number',
                  between: range,
                } as SearchFilter,
              ],
            }),
          );
        expect(await between('due', ['2026-01-01', '2026-01-15'])).toEqual([
          'alpha_1',
          'alpha_2',
        ]);
        expect(await between('due', ['2026-01-15', null])).toEqual([
          'alpha_2',
          'alpha_3',
        ]);
        expect(await between('score', [null, 0.3])).toEqual([
          'alpha_1',
          'alpha_2',
        ]);
        expect(await between('score', [0.3, 0.3])).toEqual(['alpha_2']);
      });

      it('treats null, "", [] and no value as empty, and a card type without the field as neither', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', {
            fields: [field('alpha/fieldTypes/x', 'shortText', null)],
          }),
          doc('alpha', 'alpha_2', {
            fields: [field('alpha/fieldTypes/x', 'shortText', '')],
          }),
          doc('alpha', 'alpha_3', {
            fields: [field('alpha/fieldTypes/x', 'shortText', [])],
          }),
          doc('alpha', 'alpha_4', {
            fields: [field('alpha/fieldTypes/x', 'shortText', 'set')],
          }),
          doc('alpha', 'alpha_5'),
        ]);
        const isEmpty = (empty: boolean) =>
          keys(
            backend,
            query('', {
              filters: [
                {
                  on: 'field',
                  name: 'alpha/fieldTypes/x',
                  dataType: 'shortText',
                  isEmpty: empty,
                },
              ],
            }),
          );
        expect(await isEmpty(true)).toEqual(['alpha_1', 'alpha_2', 'alpha_3']);
        expect(await isEmpty(false)).toEqual(['alpha_4']);
      });

      it('matches no card with a field filter whose data type differs from the field', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', {
            fields: [field('alpha/fieldTypes/size', 'integer', 3)],
          }),
          doc('beta', 'beta_1', {
            fields: [field('alpha/fieldTypes/size', 'shortText', '3')],
          }),
        ]);
        expect(
          await keys(
            backend,
            query('', {
              filters: [
                {
                  on: 'field',
                  name: 'alpha/fieldTypes/size',
                  dataType: 'integer',
                  between: [1, 5],
                },
              ],
            }),
          ),
        ).toEqual(['alpha_1']);
        expect(
          await keys(
            backend,
            query('', {
              filters: [
                {
                  on: 'field',
                  name: 'alpha/fieldTypes/size',
                  dataType: 'enum',
                  anyOf: ['3'],
                },
              ],
            }),
          ),
        ).toEqual([]);
      });

      it('applies filters inside the search, so total counts only matching cards', async () => {
        const backend = await holding(
          [1, 2, 3, 4].map((n) =>
            doc('alpha', `alpha_${n}`, {
              content: 'common',
              labels: n % 2 ? ['odd'] : [],
            }),
          ),
        );
        const page = await backend.search(
          query('common', {
            limit: 1,
            filters: [{ on: 'labels', anyOf: ['odd'] }],
          }),
        );
        expect(page.total).toBe(2);
        expect(page.hits.map((hit) => hit.key)).toEqual(['alpha_1']);
      });
    });

    describe('writes', () => {
      it('keeps one document per id when it is upserted again', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', { title: 'first version' }),
        ]);
        await backend.upsert([
          doc('alpha', 'alpha_1', { title: 'second version' }),
        ]);
        expect(await keys(backend, query('version'))).toEqual(['alpha_1']);
        expect(await keys(backend, query('first'))).toEqual([]);
        expect(await keys(backend, query('second'))).toEqual(['alpha_1']);
      });

      it('replaces labels and fields on an upsert', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', {
            labels: ['old'],
            fields: [field('alpha/fieldTypes/p', 'enum', 'a')],
          }),
        ]);
        await backend.upsert([
          doc('alpha', 'alpha_1', {
            labels: ['new'],
            fields: [field('alpha/fieldTypes/p', 'enum', 'b')],
          }),
        ]);
        const filtered = (filter: SearchQuery['filters']) =>
          keys(backend, query('', { filters: filter }));
        expect(await filtered([{ on: 'labels', anyOf: ['old'] }])).toEqual([]);
        expect(await filtered([{ on: 'labels', anyOf: ['new'] }])).toEqual([
          'alpha_1',
        ]);
        expect(
          await filtered([
            {
              on: 'field',
              name: 'alpha/fieldTypes/p',
              dataType: 'enum',
              anyOf: ['a'],
            },
          ]),
        ).toEqual([]);
      });

      it('removes documents', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', { content: 'gone' }),
          doc('alpha', 'alpha_2', { content: 'gone' }),
        ]);
        await backend.remove([
          { project: 'alpha', key: 'alpha_1' },
          { project: 'alpha', key: 'unknown' },
        ]);
        expect(await keys(backend, query('gone'))).toEqual(['alpha_2']);
        expect([...(await backend.knownHashes('alpha')).keys()]).toEqual([
          'alpha_2',
        ]);
      });

      it('gives the hash of each document, and none from a fresh backend', async () => {
        expect(
          (await makeBackend().then((b) => b.knownHashes('alpha'))).size,
        ).toBe(0);
        const documents = [doc('alpha', 'alpha_1'), doc('alpha', 'alpha_2')];
        const backend = await holding([...documents, doc('beta', 'beta_1')]);
        expect(await backend.knownHashes('alpha')).toEqual(
          new Map(documents.map((d) => [d.key, d.hash])),
        );
      });

      it('removes every project not listed', async () => {
        const backend = await holding([
          doc('alpha', 'alpha_1', { content: 'kept' }),
          doc('beta', 'beta_1', { content: 'kept' }),
        ]);
        await backend.reconcile(['alpha']);
        expect(await keys(backend, query('kept'))).toEqual(['alpha_1']);
        expect((await backend.knownHashes('beta')).size).toBe(0);
      });
    });
  });
}

// The test projects of the directory cases. Both have an owner field;
// beta's card type calls it Responsible.
function projectSpec(
  prefix: string,
  ownerName?: string,
): ProjectSpec & { prefix: string } {
  return {
    prefix,
    fieldTypes: [
      { name: 'owner', dataType: 'person' },
      { name: 'score', dataType: 'number' },
      { name: 'note', dataType: 'shortText' },
      { name: 'secret', dataType: 'shortText' },
      { name: 'estimate', dataType: 'shortText' },
    ],
    cardTypes: [
      {
        name: 'page',
        customFields: [
          { name: 'owner', displayName: ownerName },
          { name: 'score' },
          { name: 'note' },
          { name: 'secret' },
          { name: 'estimate', isCalculated: true, enableOverride: true },
        ],
        alwaysVisibleFields: ['owner', 'score', 'note', 'estimate'],
      },
    ],
    linkTypes: [{ name: 'relates', enableLinkDescription: true }],
    templates: [
      { name: 'tpl', cards: [{ title: 'Templated wording only here' }] },
    ],
    modules: [
      {
        prefix: 'modx',
        workflows: [{ name: 'flow' }],
        cardTypes: [{ name: 'item' }],
        templates: [
          { name: 'mtpl', cards: [{ title: 'Moduled wording only here' }] },
        ],
      },
    ],
  };
}

const ALPHA_CARDS: ProjectSpec['cards'] = [
  {
    title: 'Risk register',
    content:
      'Every risk is listed here.\nThe register is reviewed by the audit board.',
    fields: {
      'alpha/fieldTypes/owner': 'Ann@Example.COM',
      'alpha/fieldTypes/score': 0.3,
      'alpha/fieldTypes/note': 'quarterly review',
      'alpha/fieldTypes/secret': 'clandestine',
      'alpha/fieldTypes/estimate': 'tremendous',
    },
  },
  {
    title: 'Audit plan',
    content: 'Plan the yearly audit.',
    links: [{ linkType: 'relates', to: 0, linkDescription: 'covers register' }],
  },
  { title: 'Policies', content: 'Policy text.' },
];

const BETA_CARDS: ProjectSpec['cards'] = [
  {
    title: 'Beta page',
    content: 'Nothing about it.',
    fields: { 'beta/fieldTypes/owner': 'ann@example.com' },
  },
  {
    title: 'Beta notes',
    labels: ['betaonly'],
    fields: { 'beta/fieldTypes/owner': 'bob@example.com' },
  },
  { title: 'Beta spare', content: 'Driftwood.' },
];

/**
 * The directory layer of the search contract as a vitest suite: what
 * CardSearch promises over a backend. `makeBackend` gives a fresh, empty
 * backend, and `makeRenders` fresh, empty render stores.
 */
export function directoryCases(
  name: string,
  makeBackend: () => Promise<SearchBackend>,
  makeRenders: () => Promise<RenderStoreFactory>,
) {
  renderedCases(name, makeBackend, makeRenders);
  describe(`search directory contract: ${name}`, () => {
    let root: string;
    let directory: ProjectDirectory;
    let alpha: string[];
    let beta: string[];

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), 'cyberismo-search-'));
      const keys: Record<string, string[]> = {};
      for (const [prefix, cards, ownerName] of [
        ['alpha', ALPHA_CARDS, undefined],
        ['beta', BETA_CARDS, 'Responsible'],
      ] as const) {
        const built = await buildProject({
          ...projectSpec(prefix, ownerName),
          cards,
        });
        await rename(built.path, join(root, prefix));
        keys[prefix] = built.keys;
      }
      alpha = keys.alpha;
      beta = keys.beta;
      const backend = await makeBackend();
      const opened = await localFolder(root, {
        search: backend,
        renders: await makeRenders(),
      });
      expect(opened.failed).toEqual([]);
      directory = opened.directory;
      // A row whose card the project does not hold, as one removed between
      // the backend's answer and the hit being shown.
      await directory.search.query({ text: 'ephemeral' }, () => PERMIT_ALL);
      await backend.upsert([
        doc('alpha', 'alpha_gone', { content: 'Ephemeral words.' }),
      ]);
    });

    afterAll(async () => {
      await directory.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    });

    const search = (
      text: string,
      options: Omit<SearchRequest, 'text'> = {},
      permitsFor: (prefix: string) => Permits = () => PERMIT_ALL,
    ) => directory.search.query({ text, ...options }, permitsFor);
    const keysOf = async (...args: Parameters<typeof search>) =>
      (await search(...args)).hits.map((hit) => hit.key);
    const ownerIs = (anyOf: string[]): SearchFilter => ({
      on: 'field',
      name: 'alpha/fieldTypes/owner',
      dataType: 'person',
      anyOf,
    });

    it('leaves out a project the caller may not read, and gives nothing when none is left', async () => {
      const onlyAlpha = (prefix: string): Permits =>
        prefix === 'alpha' ? PERMIT_READ : () => false;
      expect(
        (await search('ann', {}, onlyAlpha)).hits.map((hit) => hit.project),
      ).toEqual(['alpha']);
      expect(await search('ann', { projects: ['beta'] }, onlyAlpha)).toEqual({
        hits: [],
        total: 0,
        stale: false,
      });
    });

    it('lists every part the words matched', async () => {
      const [hit] = (await search('register')).hits.filter(
        (hit) => hit.key === alpha[0],
      );
      expect(hit.matched).toEqual(['title', 'content']);
      const [linked] = (await search('register')).hits.filter(
        (hit) => hit.key === alpha[1],
      );
      expect(linked.matched).toEqual(['links']);
      expect(linked.snippet).toMatchObject({ from: 'links', label: 'Links' });
    });

    it("labels a field's snippet as the card's own card type names the field", async () => {
      const hits = (await search('ann')).hits;
      expect(
        hits.map((hit) => [hit.project, hit.snippet?.label]).sort(),
      ).toEqual([
        ['alpha', 'owner'],
        ['beta', 'Responsible'],
      ]);
      expect(hits[0]).toMatchObject({
        cardType: `${hits[0].project}/cardTypes/page`,
        cardTypeLabel: 'page',
        workflowState: 'Open',
        stateCategory: 'initial',
      });
    });

    it('takes the snippet from a field before the content', async () => {
      const [hit] = (await search('review')).hits;
      expect(hit.key).toBe(alpha[0]);
      expect(hit.matched).toEqual([
        { field: 'alpha/fieldTypes/note' },
        'content',
      ]);
      expect(hit.snippet).toMatchObject({
        from: { field: 'alpha/fieldTypes/note' },
        label: 'note',
        text: 'quarterly review',
      });
    });

    it('marks a stem whole and a prefix as far as it was typed', async () => {
      const [policy] = (await search('policy')).hits;
      expect(policy.title.slice(...policy.titleHighlights[0])).toBe('Policies');
      const [typed] = (await search('poli', { prefix: true })).hits;
      expect(typed.titleHighlights).toEqual([[0, 4]]);
    });

    it('finds a card by its key first, with the first sentence of its content', async () => {
      const [hit] = (await search(alpha[2].toUpperCase())).hits;
      expect(hit.key).toBe(alpha[2]);
      expect(hit.matched).toEqual(['key']);
      expect(hit.snippet).toEqual({
        from: 'content',
        label: 'Content',
        text: 'Policy text.',
        highlights: [],
      });
    });

    it('finds a write once it returns', async () => {
      const ws = await directory.open('beta', SYSTEM_ACTOR, PERMIT_ALL);
      await ws.cards.editField(beta[1], 'title', 'Lighthouse notes');
      expect(await keysOf('lighthouse')).toEqual([beta[1]]);
    });

    it('finds an edit made on disk, and drops a card deleted there, once the project is reopened', async () => {
      const cards = join(root, 'beta', 'cardRoot');
      await writeFile(join(cards, beta[0], 'index.adoc'), 'Harbour master.');
      await rm(join(cards, beta[2]), { recursive: true });
      expect(await keysOf('harbour')).toEqual([]);
      await directory.replace('beta');
      expect(await keysOf('harbour')).toEqual([beta[0]]);
      expect(
        (await search('driftwood')).total,
        'the deleted card is removed from the index',
      ).toBe(0);
    });

    it('offers filters only from the projects the caller may read', async () => {
      const filters = (permitsFor: (prefix: string) => Permits) =>
        directory.search.filters(
          { cardTypes: ['beta/cardTypes/page'] },
          permitsFor,
        );
      const persons = (options: SearchFilterOptions) =>
        options.fields?.flatMap((field) =>
          (field.values ?? []).map((value) => value.value),
        );
      const all = await filters(() => PERMIT_ALL);
      expect(all.labels.map((label) => label.value)).toContain('betaonly');
      expect(persons(all)).toContain('bob@example.com');
      const onlyAlpha = await filters((prefix) =>
        prefix === 'alpha' ? PERMIT_READ : () => false,
      );
      expect(onlyAlpha.labels.map((label) => label.value)).not.toContain(
        'betaonly',
      );
      expect(persons(onlyAlpha)).not.toContain('bob@example.com');
    });

    it('drops a hit whose card is gone', async () => {
      const result = await search('ephemeral');
      expect(result.hits).toEqual([]);
      expect(result.total).toBe(1);
    });

    it('never indexes template and module cards', async () => {
      expect(await keysOf('templated')).toEqual([]);
      expect(await keysOf('moduled')).toEqual([]);
    });

    it('finds hidden field text nowhere, and an overridden calculated field by its value', async () => {
      expect(await keysOf('clandestine')).toEqual([]);
      expect(await keysOf('tremendous')).toEqual([alpha[0]]);
    });

    it('matches emails in another case', async () => {
      expect(
        await keysOf('', { filters: [ownerIs(['ANN@example.com'])] }),
      ).toEqual([alpha[0]]);
    });

    it('refuses a malformed request', async () => {
      await expect(search('risk', { limit: 101 })).rejects.toThrow(
        DHValidationError,
      );
    });
  });
}

// The cases of rendered text and calculated links, which need the
// background pass: a project with a card that includes another, and a
// calculation that links two cards.
function renderedCases(
  name: string,
  makeBackend: () => Promise<SearchBackend>,
  makeRenders: () => Promise<RenderStoreFactory>,
) {
  describe(`search directory contract, rendered: ${name}`, () => {
    let root: string;
    let directory: ProjectDirectory;
    let keys: string[];

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), 'cyberismo-search-'));
      const built = await buildProject({
        prefix: 'gamma',
        linkTypes: [{ name: 'mentors' }],
        calculations: {
          mentoring:
            'link(Source, Target, "gamma/linkTypes/mentors") :- ' +
            'field(Source, "title", "Coach"), field(Target, "title", "Trainee").\n',
        },
        cards: [
          { title: 'Included', content: 'Marmalade recipe.' },
          { title: 'Includer', content: 'See below.' },
          { title: 'Coach' },
          { title: 'Trainee' },
        ],
      });
      keys = built.keys;
      await writeFile(
        join(built.path, 'cardRoot', keys[1], 'index.adoc'),
        `See below.\n\n{{#include}}"cardKey": "${keys[0]}"{{/include}}\n`,
      );
      await rename(built.path, join(root, 'gamma'));
      const opened = await localFolder(root, {
        search: await makeBackend(),
        renders: await makeRenders(),
      });
      directory = opened.directory;
    });

    afterAll(async () => {
      await directory.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    });

    const search = (text: string) =>
      directory.search.query({ text }, () => PERMIT_ALL);

    it('finds a calculated link after the background pass, and is stale until then', async () => {
      directory.search.catchUpInBackground();
      expect(await search('mentors')).toMatchObject({ hits: [], stale: true });
      await directory.search.idle();
      expect(await search('mentors')).toMatchObject({
        hits: [{ key: keys[2], matched: ['links'] }],
        stale: false,
      });
    });

    it('ranks a hit on rendered text only below a content hit, and labels it "On the page"', async () => {
      await directory.search.idle();
      const { hits } = await search('marmalade');
      expect(hits.map((hit) => hit.key)).toEqual([keys[0], keys[1]]);
      expect(hits[1]).toMatchObject({
        matched: ['rendered'],
        snippet: { from: 'rendered', label: 'On the page' },
      });
    });
  });
}
