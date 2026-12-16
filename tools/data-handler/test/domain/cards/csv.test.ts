// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import { expectRefused, metadataOf, projects } from './fixture.js';

const open = projects();

// A project whose template has the one card an import row instantiates.
const spec = {
  fieldTypes: [{ name: 'responsible', dataType: 'shortText' }],
  cardTypes: [{ name: 'page', customFields: [{ name: 'responsible' }] }],
  templates: [
    { name: 'tpl', cards: [{ labels: ['from-template'] }] },
    { name: 'two', cards: [{}, {}] },
  ],
  cards: [{ title: 'Parent' }],
};
const RESPONSIBLE = 'test/fieldTypes/responsible';

// valid-real.csv, with its template column pointing at this spec's template.
const rows = [
  `title,template,description,labels,${RESPONSIBLE},doesnotexist`,
  'Title1,test/templates/tpl,content1,label-first label-second,a@b.fi,x',
  'Title2,test/templates/tpl,content2,,,x',
].join('\n');

describe('cards.importCsv', () => {
  it('creates a card per row from the template, with the row values', async () => {
    const { ws } = await open(spec);

    const {
      cards: [key1, key2],
      warnings,
    } = await ws.cards.importCsv(rows);
    expect(warnings).toEqual([]);

    const [card1, card2] = await Promise.all(
      [key1, key2].map((key) => ws.cards.details(key)),
    );
    expect(card1.metadata).toMatchObject({
      title: 'Title1',
      labels: ['from-template', 'label-first', 'label-second'],
      [RESPONSIBLE]: 'a@b.fi',
    });
    expect(card1.content).toBe('content1');
    // No labels in the row: the template's stay.
    expect(card2.metadata).toMatchObject({
      title: 'Title2',
      labels: ['from-template'],
    });
    expect(card2.content).toBe('content2');
    // A column that is not a field of the card type is dropped.
    expect(await metadataOf(ws, key1)).not.toHaveProperty('doesnotexist');
  });

  it('creates the cards under the given parent card', async () => {
    const { ws, keys } = await open(spec);

    const { cards: created } = await ws.cards.importCsv(rows, keys[0]);

    expect(created).toHaveLength(2);
    expect((await ws.cards.details(keys[0])).children).toEqual(
      expect.arrayContaining(created),
    );
  });

  it('returns a warning for a row whose template does not have one card, and skips it', async () => {
    const { ws } = await open(spec);

    const { cards, warnings } = await ws.cards.importCsv(
      'title,template\nSkipped,test/templates/two\nKept,test/templates/tpl\n',
    );

    expect(cards).toHaveLength(1);
    expect(warnings).toEqual([
      {
        code: 'csv-row-skipped',
        message:
          "Template 'test/templates/two' for card 'Skipped' does not have exactly one card. Skipped the row.",
        details: { template: 'test/templates/two', title: 'Skipped' },
      },
    ]);
  });

  it('returns a warning for a label it could not add, and adds the others', async () => {
    const { ws } = await open(spec);

    const {
      cards: [key],
      warnings,
    } = await ws.cards.importCsv(
      'title,template,labels\nTitle,test/templates/tpl, from-template  added \n',
    );

    expect((await ws.cards.details(key)).metadata?.labels).toEqual([
      'from-template',
      'added',
    ]);
    expect(warnings).toEqual([
      expect.objectContaining({
        code: 'label-not-added',
        details: { cardKey: key, label: 'from-template' },
      }),
    ]);
  });

  it('is one commit under autocommit', async () => {
    const { ws, path } = await open(
      { ...spec, git: true },
      { autocommit: true },
    );

    await ws.cards.importCsv(rows);

    const git = (...args: string[]) =>
      promisify(execFile)('git', args, { cwd: path });
    expect((await git('log', '-1', '--format=%s')).stdout.trim()).toBe(
      'Import cards from CSV',
    );
    expect((await git('status', '--porcelain')).stdout).toBe('');
  });

  it('refuses a csv without the required columns and changes nothing', async () => {
    const { ws, path } = await open(spec);
    const csv = readFileSync(
      join(
        import.meta.dirname,
        '../../test-data/invalid-missing-columns-real.csv',
      ),
      'utf-8',
    );

    await expectRefused(
      path,
      () => ws.cards.importCsv(csv),
      /must have required property 'template'/,
    );
  });
});
