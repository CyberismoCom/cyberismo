// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  access,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import {
  getCardQueryResult,
  reset,
  exportSite,
  formatExportWarnings,
} from '../src/export.js';
import {
  localFolder,
  notExportedWarning,
  type ProjectDirectory,
  type Workspace,
} from '@cyberismo/data-handler';
import type * as Utils from '../src/utils.js';

// The built frontend does not exist when tests run from source.
vi.mock('../src/utils.js', async (importOriginal) => {
  const { mkdtempSync } = await import('node:fs');
  return {
    ...(await importOriginal<typeof Utils>()),
    staticFrontendDirRelative: mkdtempSync(join(tmpdir(), 'cyberismo-fe-')),
  };
});
import { createTempTestFolder } from './test-utils.js';

describe('export module', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('getCardQueryResult', () => {
    function createMockCommands(
      mockCards: { key: string; title: string }[],
      prefix = 'TEST',
    ) {
      const runQuery = vi.fn().mockResolvedValue(mockCards);
      const ws = {
        queries: { runQuery },
        settings: { prefix },
      } as unknown as Workspace;
      return { ws, runQuery };
    }

    test('should return all cards when no cardKey is provided', async () => {
      const mockCards = [
        { key: 'card1', title: 'Card 1' },
        { key: 'card2', title: 'Card 2' },
      ];

      const { ws, runQuery } = createMockCommands(mockCards);

      const result = await getCardQueryResult(ws);

      expect(result).toEqual(mockCards);
      expect(runQuery).toHaveBeenCalledWith('card', {
        context: 'exportedSite',
      });
    });

    test('should return specific card when cardKey is provided', async () => {
      const mockCards = [
        { key: 'card1', title: 'Card 1' },
        { key: 'card2', title: 'Card 2' },
      ];

      const { ws } = createMockCommands(mockCards);

      const result = await getCardQueryResult(ws, 'card1');

      expect(result).toEqual([{ key: 'card1', title: 'Card 1' }]);
    });

    test('should throw error when card is not found', async () => {
      const mockCards = [{ key: 'card1', title: 'Card 1' }];

      const { ws } = createMockCommands(mockCards);

      await expect(getCardQueryResult(ws, 'nonexistent')).rejects.toThrow(
        'Card nonexistent not found',
      );
    });

    test('should cache query results for subsequent calls', async () => {
      const mockCards = [{ key: 'card1', title: 'Card 1' }];

      const { ws, runQuery } = createMockCommands(mockCards);

      // First call
      await getCardQueryResult(ws);
      // Second call
      await getCardQueryResult(ws, 'card1');

      await getCardQueryResult(ws, 'card1');

      await getCardQueryResult(ws, 'card1');

      await getCardQueryResult(ws, 'card1');

      await getCardQueryResult(ws, 'card1');

      // calculate cmd should be only called once
      expect(runQuery).toHaveBeenCalledTimes(1);
    });

    test('should maintain separate caches per project prefix', async () => {
      const cardsA = [{ key: 'alpha_1', title: 'Alpha Card' }];
      const cardsB = [{ key: 'beta_1', title: 'Beta Card' }];

      const { ws: commandsA, runQuery: runQueryA } = createMockCommands(
        cardsA,
        'alpha',
      );
      const { ws: commandsB, runQuery: runQueryB } = createMockCommands(
        cardsB,
        'beta',
      );

      const resultA = await getCardQueryResult(commandsA);
      const resultB = await getCardQueryResult(commandsB);

      expect(resultA).toEqual(cardsA);
      expect(resultB).toEqual(cardsB);
      expect(runQueryA).toHaveBeenCalledTimes(1);
      expect(runQueryB).toHaveBeenCalledTimes(1);
    });

    test('should not cross-contaminate cached results between projects', async () => {
      const cardsA = [
        { key: 'alpha_1', title: 'A1' },
        { key: 'alpha_2', title: 'A2' },
      ];
      const cardsB = [{ key: 'beta_1', title: 'B1' }];

      const { ws: commandsA } = createMockCommands(cardsA, 'alpha');
      const { ws: commandsB } = createMockCommands(cardsB, 'beta');

      // Cache both
      await getCardQueryResult(commandsA);
      await getCardQueryResult(commandsB);

      // alpha_1 should only be found via commandsA
      const found = await getCardQueryResult(commandsA, 'alpha_1');
      expect(found).toEqual([cardsA[0]]);

      // alpha_1 should NOT be found via commandsB
      await expect(getCardQueryResult(commandsB, 'alpha_1')).rejects.toThrow(
        'Card alpha_1 not found',
      );
    });
  });

  describe('formatExportWarnings', () => {
    test('gives nothing without warnings', () => {
      expect(formatExportWarnings([])).toBeUndefined();
    });

    test('groups the warnings by project', () => {
      expect(
        formatExportWarnings([
          { prefix: 'decision', warnings: ['one', 'two'] },
        ]),
      ).toBe('1 project has warnings:\n\ndecision (2):\n  one\n  two');
    });
  });

  describe('exportSite validation', () => {
    let tempDir: string;

    beforeEach(async () => {
      tempDir = await mkdtemp(join(tmpdir(), 'cyberismo-export-test-'));
    });

    afterEach(async () => {
      await rm(tempDir, { recursive: true, force: true });
    });

    test('should throw when defaultProject is not in the registry', async () => {
      const registry = {
        list: async () => [],
      } as unknown as ProjectDirectory;

      await expect(
        exportSite(registry, tempDir, {
          defaultProject: 'nonexistent',
        }),
      ).rejects.toThrow("Default project 'nonexistent' is not in the registry");
    });

    test('should throw with available prefixes in the error message', async () => {
      const registry = {
        list: async () => [{ prefix: 'foo', name: 'Foo' }],
      } as unknown as ProjectDirectory;

      await expect(
        exportSite(registry, tempDir, {
          defaultProject: 'bar',
        }),
      ).rejects.toThrow('Available: foo');
    });
  });

  describe('exportSite error attribution', () => {
    let tempDir: string;
    let folder: string;

    beforeEach(async () => {
      tempDir = await mkdtemp(join(tmpdir(), 'cyberismo-export-test-'));
      folder = await createTempTestFolder('decision-records', 'minimal');
    });

    afterEach(async () => {
      await rm(tempDir, { recursive: true, force: true });
      await rm(folder, { recursive: true, force: true });
    });

    test('reports a failing card under its own project only', async () => {
      const { directory: registry } = await localFolder(folder);
      // Loaded, then lost on disk: its route fails at export.
      const card = join(folder, 'decision-records', 'cardRoot', 'decision_5');
      await rm(join(card, 'a', 'games.jpg'));

      const { errors } = await exportSite(registry, tempDir);

      expect(errors.map((e) => e.prefix)).toEqual(['decision']);
      expect(errors[0].errors).toHaveLength(1);
      expect(errors[0].errors[0]).toMatch(/^decision_5\/games\.jpg: /);
    });
  });

  describe('exportSite attachments', () => {
    let tempDir: string;
    let folder: string;

    beforeEach(async () => {
      tempDir = await mkdtemp(join(tmpdir(), 'cyberismo-export-test-'));
      folder = await createTempTestFolder('decision-records', 'minimal');
    });

    afterEach(async () => {
      await rm(tempDir, { recursive: true, force: true });
      await rm(folder, { recursive: true, force: true });
    });

    test('writes every attachment of an exported card under its own name', async () => {
      const card = join(folder, 'decision-records', 'cardRoot', 'decision_5');
      const docx = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff]);
      await writeFile(join(card, 'a', 'notes.docx'), docx);
      const { directory: registry } = await localFolder(folder);

      const { errors } = await exportSite(registry, tempDir);

      expect(errors).toEqual([]);
      const exported = join(
        tempDir,
        'api/projects/decision/cards/decision_5/a',
      );
      expect(await readdir(exported)).toEqual(['games.jpg', 'notes.docx']);
      expect(await readFile(join(exported, 'games.jpg'))).toEqual(
        await readFile(join(card, 'a', 'games.jpg')),
      );
      expect(await readFile(join(exported, 'notes.docx'))).toEqual(docx);
    });

    test('publishes a project list that lets the reader only read', async () => {
      const { directory: registry } = await localFolder(folder);

      const { errors } = await exportSite(registry, tempDir);

      expect(errors).toEqual([]);
      const list = JSON.parse(
        await readFile(join(tempDir, 'api', 'projects.json'), 'utf8'),
      );
      expect(list.actions).toEqual([]);
      expect(list.multiProject).toBe(false);
      expect(list.projects.length).toBeGreaterThan(0);
      for (const project of list.projects) {
        expect(project.actions).toEqual(['project.read']);
      }
    });

    test("writes the graph of each of a project's workflows", async () => {
      const { directory: registry } = await localFolder(folder);

      const { errors } = await exportSite(registry, tempDir);

      expect(errors).toEqual([]);
      const workflows = join(
        tempDir,
        'api/projects/decision/resources/decision/workflows',
      );
      for (const identifier of ['decision', 'simple']) {
        const graph = JSON.parse(
          await readFile(join(workflows, identifier, 'graph.json'), 'utf8'),
        );
        expect(graph.svg).toBeTruthy();
      }
    });

    test('writes the data, content and source files, without hidden fields or stored metadata', async () => {
      const { directory: registry } = await localFolder(folder);

      // decision_6's card type declares fields in neither visibility list.
      await exportSite(registry, tempDir, { cardKey: 'decision_6' });

      const cards = join(tempDir, 'api', 'projects', 'decision', 'cards');
      const read = async (file: string) =>
        JSON.parse(await readFile(join(cards, file), 'utf8'));
      const data = await read('decision_6.json');
      const content = await read(join('decision_6', 'content.json'));
      const source = await read(join('decision_6', 'source.json'));

      expect(data.fields.length).toBeGreaterThan(0);
      expect(
        data.fields.filter((f: { visibility?: string }) => !f.visibility),
      ).toEqual([]);
      expect(content).toHaveProperty('adocContent');
      expect(Object.keys(source).sort()).toEqual([
        'attachments',
        'content',
        'key',
      ]);
      // decision_5 is outside the export, so its attachments stay out too.
      await expect(access(join(cards, 'decision_5', 'a'))).rejects.toThrow();
    });

    test('exports a hidden card with its whole subtree', async () => {
      const calculation = join(
        folder,
        'decision-records',
        '.cards',
        'local',
        'calculations',
        'test',
        'calculation.lp',
      );
      await writeFile(calculation, 'hiddenInTreeView(decision_5).\n', {
        flag: 'a',
      });
      const { directory: registry } = await localFolder(folder);

      await exportSite(registry, tempDir, {
        cardKey: 'decision_5',
        recursive: true,
      });

      const project = join(tempDir, 'api', 'projects', 'decision');
      const tree = JSON.parse(
        await readFile(join(project, 'tree.json'), 'utf8'),
      );
      expect(tree).toMatchObject([
        {
          key: 'decision_5',
          isHidden: false,
          children: [{ key: 'decision_6', isHidden: false }],
        },
      ]);
      await expect(
        readFile(join(project, 'cards', 'decision_6.json'), 'utf8'),
      ).resolves.toContain('decision_6');
    });

    test.each([
      { includeHidden: false, children: [] },
      {
        includeHidden: true,
        children: [{ key: 'decision_6', isHidden: true }],
      },
    ])(
      'with includeHidden $includeHidden, exports the hidden child of a card as such',
      async ({ includeHidden, children }) => {
        const calculation = join(
          folder,
          'decision-records',
          '.cards',
          'local',
          'calculations',
          'test',
          'calculation.lp',
        );
        await writeFile(calculation, 'hiddenInTreeView(decision_6).\n', {
          flag: 'a',
        });
        const { directory: registry } = await localFolder(folder);

        await exportSite(registry, tempDir, {
          cardKey: 'decision_5',
          recursive: true,
          includeHidden,
        });

        const project = join(tempDir, 'api', 'projects', 'decision');
        const tree = JSON.parse(
          await readFile(join(project, 'tree.json'), 'utf8'),
        );
        expect(tree).toMatchObject([
          { key: 'decision_5', isHidden: false, children },
        ]);
        expect(tree[0].children ?? []).toHaveLength(children.length);
        const written = readFile(
          join(project, 'cards', 'decision_6.json'),
          'utf8',
        );
        if (includeHidden) {
          await expect(written).resolves.toContain('decision_6');
        } else {
          await expect(written).rejects.toThrow('ENOENT');
        }
      },
    );

    test.each([
      {
        given: 'xrefs',
        adoc: 'See xref:decision_5.adoc[the parent] and {{#xref}}"cardKey": "decision_5"{{/xref}}.\n',
        links: [],
        text: 'See the parent and Decision Records.',
      },
      {
        given: 'a link',
        adoc: 'No xrefs.\n',
        links: [{ linkType: 'decision/linkTypes/test', cardKey: 'decision_5' }],
        // The links section is the app's; the content has nothing to check.
        text: undefined,
      },
    ])(
      'renders $given to a card outside the export as text, with a warning',
      async ({ adoc, links, text }) => {
        const card = join(
          folder,
          'decision-records',
          'cardRoot',
          'decision_5',
          'c',
          'decision_6',
        );
        await writeFile(join(card, 'index.adoc'), adoc);
        const metadata = JSON.parse(
          await readFile(join(card, 'index.json'), 'utf8'),
        );
        await writeFile(
          join(card, 'index.json'),
          JSON.stringify({ ...metadata, links }),
        );
        const { directory: registry } = await localFolder(folder);

        const { warnings } = await exportSite(registry, tempDir, {
          cardKey: 'decision_6',
        });

        const content = JSON.parse(
          await readFile(
            join(
              tempDir,
              'api',
              'projects',
              'decision',
              'cards',
              'decision_6',
              'content.json',
            ),
            'utf8',
          ),
        );
        if (text) {
          expect(content.adocContent).toContain(text);
          expect(content.adocContent).not.toContain('link:');
        }
        expect(warnings).toEqual([
          { prefix: 'decision', warnings: [notExportedWarning('decision_5')] },
        ]);
      },
    );

    test.each([
      { includeHidden: true, warnings: [] },
      {
        includeHidden: false,
        warnings: [
          { prefix: 'decision', warnings: [notExportedWarning('decision_6')] },
        ],
      },
    ])(
      'with includeHidden $includeHidden, keeps an xref and a link to the hidden child as links only when it is exported',
      async ({ includeHidden, warnings: expected }) => {
        const project = join(folder, 'decision-records');
        await writeFile(
          join(
            project,
            '.cards',
            'local',
            'calculations',
            'test',
            'calculation.lp',
          ),
          'hiddenInTreeView(decision_6).\n',
          { flag: 'a' },
        );
        const card = join(project, 'cardRoot', 'decision_5');
        await writeFile(
          join(card, 'index.adoc'),
          'See xref:decision_6.adoc[the child].\n',
        );
        const metadata = JSON.parse(
          await readFile(join(card, 'index.json'), 'utf8'),
        );
        await writeFile(
          join(card, 'index.json'),
          JSON.stringify({
            ...metadata,
            links: [
              { linkType: 'decision/linkTypes/test', cardKey: 'decision_6' },
            ],
          }),
        );
        const { directory: registry } = await localFolder(folder);

        const { warnings } = await exportSite(registry, tempDir, {
          cardKey: 'decision_5',
          recursive: true,
          includeHidden,
        });

        const content = JSON.parse(
          await readFile(
            join(
              tempDir,
              'api',
              'projects',
              'decision',
              'cards',
              'decision_5',
              'content.json',
            ),
            'utf8',
          ),
        );
        if (includeHidden) {
          expect(content.adocContent).toContain('link:');
        } else {
          expect(content.adocContent).toContain('See the child.');
        }
        expect(warnings).toEqual(expected);
      },
    );

    test('exports a field macro as its value text', async () => {
      const card = join(
        folder,
        'decision-records',
        'cardRoot',
        'decision_5',
        'c',
        'decision_6',
      );
      await writeFile(
        join(card, 'index.adoc'),
        '{{#field}}"field": "decision/fieldTypes/numberOfCommits"{{/field}}\n',
      );
      const { directory: registry } = await localFolder(folder);

      await exportSite(registry, tempDir, { cardKey: 'decision_6' });

      const content = JSON.parse(
        await readFile(
          join(
            tempDir,
            'api',
            'projects',
            'decision',
            'cards',
            'decision_6',
            'content.json',
          ),
          'utf8',
        ),
      );
      // Punctuation is a numeric entity, so the value is shown as typed.
      expect(content.adocContent).toContain('pass:[1&#46;5]');
      expect(content.adocContent).not.toContain('<card-field');
      expect(content.parts).toEqual({});
    });

    test('exports a vega macro as a reference to a part of the content', async () => {
      const card = join(
        folder,
        'decision-records',
        'cardRoot',
        'decision_5',
        'c',
        'decision_6',
      );
      const spec = { width: 10, height: 10, marks: [] };
      await writeFile(
        join(card, 'index.adoc'),
        `{{#vega}}"spec": ${JSON.stringify(spec)}{{/vega}}\n`,
      );
      const { directory: registry } = await localFolder(folder);

      await exportSite(registry, tempDir, { cardKey: 'decision_6' });

      const content = JSON.parse(
        await readFile(
          join(
            tempDir,
            'api',
            'projects',
            'decision',
            'cards',
            'decision_6',
            'content.json',
          ),
          'utf8',
        ),
      );
      const id = /cyberismo-part::([0-9a-f]{64})\[\]/.exec(
        content.adocContent,
      )?.[1];
      expect(content.parts).toEqual({
        [id!]: { kind: 'macro', macro: 'vega', options: { spec } },
      });
    });
  });

  describe('exportSite search index', () => {
    let tempDir: string;
    let folder: string;

    beforeEach(async () => {
      tempDir = await mkdtemp(join(tmpdir(), 'cyberismo-export-test-'));
      folder = await createTempTestFolder('decision-records');
      // decision_5 gets a word and a label no other card has.
      const card = join(folder, 'decision-records', 'cardRoot', 'decision_5');
      await writeFile(join(card, 'index.adoc'), 'The zanzibar plan.\n');
      const metadata = JSON.parse(
        await readFile(join(card, 'index.json'), 'utf8'),
      );
      metadata.labels = ['excludedlabel'];
      await writeFile(join(card, 'index.json'), JSON.stringify(metadata));
    });

    afterEach(async () => {
      await rm(tempDir, { recursive: true, force: true });
      await rm(folder, { recursive: true, force: true });
    });

    // The exported index, unpacked, and opened read-only.
    async function openIndex() {
      const bytes = gunzipSync(
        await readFile(join(tempDir, 'search', 'decision.sqlite.gz')),
      );
      const file = join(tempDir, 'index.sqlite');
      await writeFile(file, bytes);
      return { bytes, db: new DatabaseSync(file, { readOnly: true }) };
    }

    test('writes a contentless index whose words find the cards', async () => {
      const { directory: registry } = await localFolder(folder);

      const { errors } = await exportSite(registry, tempDir, {
        recursive: true,
      });

      expect(errors).toEqual([]);
      const { db } = await openIndex();
      try {
        const keys = (match: string) =>
          db
            .prepare(
              'SELECT docs.key FROM fts JOIN docs ON docs.id = fts.rowid WHERE fts MATCH ? ORDER BY docs.key',
            )
            .all(match)
            .map((row) => row.key);
        expect(keys('zanzibar')).toEqual(['decision_5']);
        expect(keys('raw: decis*')).toEqual(['decision_5', 'decision_6']);
        const { sql } = db
          .prepare("SELECT sql FROM sqlite_master WHERE name = 'fts'")
          .get() as { sql: string };
        expect(sql).toContain("content = ''");
        const text = db
          .prepare(
            "SELECT hit_texts.parts FROM hit_texts JOIN docs ON docs.id = hit_texts.doc WHERE docs.key = 'decision_5'",
          )
          .get() as { parts: string };
        expect(JSON.parse(text.parts)).toContainEqual({
          from: 'content',
          label: 'Content',
          text: 'The zanzibar plan.',
        });
      } finally {
        db.close();
      }
    });

    test('publishes nothing of the cards the site does not hold', async () => {
      const { directory: registry } = await localFolder(folder);

      const { errors } = await exportSite(registry, tempDir, {
        cardKey: 'decision_6',
      });

      expect(errors).toEqual([]);
      const { bytes, db } = await openIndex();
      try {
        expect(
          db
            .prepare('SELECT key FROM docs')
            .all()
            .map((row) => row.key),
        ).toEqual(['decision_6']);
        const options = db
          .prepare('SELECT options FROM filter_options')
          .all()
          .map((row) => JSON.parse(row.options as string));
        expect(options.length).toBeGreaterThan(1);
        for (const option of options) expect(option.labels).toEqual([]);
      } finally {
        db.close();
      }
      const text = Buffer.from(bytes).toString('latin1');
      for (const excluded of ['zanzibar', 'excludedlabel', 'decision_5'])
        expect(text).not.toContain(excluded);
    });
  });
});
