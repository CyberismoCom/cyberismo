// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// testing
import { expect, describe, it, beforeEach, afterEach } from 'vitest';

// node
import { mkdirSync, rmSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { copyDir } from '../../../src/shared/utils/file-utils.js';
import { getTestProject } from '../../helpers/test-utils.js';
import { readJsonFile } from '../../../src/shared/utils/json.js';
import { CardNameRegEx } from '@cyberismo/model';
import { CardNotFoundError } from '../../../src/shared/exceptions/index.js';
import type { TemplateResource } from '../../../src/domain/resources/template-resource.js';
import { instantiateTemplate } from '../../../src/domain/cards/instantiate.js';
import { findCard } from '../../../src/domain/cards/read.js';
import type { Checkout } from '../../../src/state/checkout/checkout.js';
import { cardPath } from '../../helpers/card-path.js';

const baseDir = import.meta.dirname;
const testDir = join(baseDir, 'tmp-template-create-cards-tests');

const ATTACHMENT = 'needle.png';

let checkout: Checkout;
let decisionRecordsPath: string;
let attachedCardFolder: string;

beforeEach(async () => {
  mkdirSync(testDir, { recursive: true });
  await copyDir('test/test-data/', testDir);
  decisionRecordsPath = join(testDir, 'valid/decision-records');
  attachedCardFolder = join(
    decisionRecordsPath,
    '.cards/local/templates/simplepage/c/decision_2',
  );

  await mkdir(join(attachedCardFolder, 'a'), { recursive: true });
  await writeFile(
    join(attachedCardFolder, 'a', ATTACHMENT),
    'not-really-a-png',
  );
  await writeFile(
    join(attachedCardFolder, 'index.adoc'),
    `= Simple Page\n\nimage::${ATTACHMENT}[]\n`,
  );

  checkout = getTestProject(decisionRecordsPath);
  await checkout.populateCaches();
});

afterEach(() => {
  rmSync(testDir, { recursive: true, force: true });
});

function templateOf(name: string): TemplateResource {
  return checkout.resources.byType(name, 'templates');
}

async function instantiateAttachedCard(
  template: TemplateResource,
): Promise<string> {
  const created = await instantiateTemplate(checkout, template.cardTree);
  const card = created.find(
    (item) => item.metadata?.templateCardKey === 'decision_2',
  );
  expect(card).toBeDefined();
  return card!.key;
}

async function cardRootKeys(): Promise<string[]> {
  const entries = await readdir(checkout.paths.cardRootFolder, {
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isDirectory() && CardNameRegEx.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

describe('instantiateTemplate', () => {
  it('does not change the template cards when instantiating a template twice', async () => {
    const template = templateOf('decision/templates/simplepage');

    const before = template.cardTree.cards().map((card) => ({
      key: card.key,
      path: template.cardTree.pathOf(card.key),
      rank: card.metadata?.rank,
    }));
    expect(before.length).toBeGreaterThan(0);

    const ranksOnDisk = async () =>
      Object.fromEntries(
        await Promise.all(
          before.map(async (card) => [
            card.key,
            (await readJsonFile(join(card.path, 'index.json'))).rank,
          ]),
        ),
      );

    const diskBefore = await ranksOnDisk();

    await instantiateTemplate(checkout, template.cardTree);
    await instantiateTemplate(checkout, template.cardTree);

    const after = template.cardTree.cards().map((card) => ({
      key: card.key,
      path: template.cardTree.pathOf(card.key),
      rank: card.metadata?.rank,
    }));

    expect(after).to.deep.equal(before);
    expect(await ranksOnDisk()).to.deep.equal(diskBefore);
  });

  it('surfaces the original error and leaves no partial cards when a write fails', async () => {
    const template = templateOf('decision/templates/simplepage');
    expect(template.cardTree.cards().length).toBe(3);

    const keysBefore = await cardRootKeys();

    await rm(join(attachedCardFolder, 'a', ATTACHMENT));

    const error = await instantiateTemplate(checkout, template.cardTree).then(
      () => undefined,
      (reason: unknown) => reason as Error,
    );

    expect(await cardRootKeys()).to.deep.equal(keysBefore);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(CardNotFoundError);
    expect(error!.message).toMatch(/ENOENT/);
  });

  // Compensation deletes the cards this operation created and nothing else.
  // Under a parent card that means the cards inside the parent's 'c' folder,
  // not the parent, and not the folder itself if the parent has other
  // children.
  it('deletes only what it created when instantiating under a parent card', async () => {
    const template = templateOf('decision/templates/simplepage');
    const parentCard = findCard(checkout, 'decision_5');
    const childrenBefore = parentCard.children;
    expect(childrenBefore.length).toBeGreaterThan(0);

    await rm(join(attachedCardFolder, 'a', ATTACHMENT));

    await expect(
      instantiateTemplate(checkout, template.cardTree, parentCard),
    ).rejects.toThrow(/ENOENT/);

    // The parent and its existing children are untouched.
    const parentAfter = findCard(checkout, 'decision_5');
    expect(parentAfter.children).to.deep.equal(childrenBefore);
    for (const childKey of childrenBefore) {
      expect(
        await readJsonFile(
          join(cardPath(checkout, 'decision_5'), 'c', childKey, 'index.json'),
        ),
      ).toBeDefined();
    }
    // And no card folder the failed operation began writing survives.
    const remaining = (
      await readdir(join(cardPath(checkout, 'decision_5'), 'c'), {
        withFileTypes: true,
      })
    )
      .filter((entry) => entry.isDirectory() && CardNameRegEx.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    expect(remaining).to.deep.equal([...childrenBefore].sort());
  });

  // Instantiation is a create, not a copy: the field-transfer list in
  // instantiate / instantiatedMetadata is the specification of what an
  // instantiated card is, and this pins it. A field that used to
  // arrive by being spread in from the template card - links and
  // lastTransitioned, both meaningless on a fresh card - is now absent because
  // nothing puts it there.
  it('builds instantiated metadata from the field-transfer list', async () => {
    const templateCardFile = join(
      decisionRecordsPath,
      '.cards/local/templates/decision/c/decision_1/index.json',
    );
    const templateMetadata = (await readJsonFile(templateCardFile)) as Record<
      string,
      unknown
    >;

    // Everything instantiation has to make a decision about, on one template
    // card: a card-to-card link, a transition stamp, an authored custom-field
    // value next to the null ones the fixture already has, and a title.
    await writeFile(
      templateCardFile,
      JSON.stringify({
        ...templateMetadata,
        title: 'Template title',
        links: [
          {
            linkType: 'decision/linkTypes/test',
            cardKey: 'decision_1',
            linkDescription: 'points at a template card',
          },
        ],
        lastTransitioned: '2020-01-01T00:00:00.000Z',
        'decision/fieldTypes/commitDescription': 'authored in the template',
      }),
    );

    const reloaded = getTestProject(decisionRecordsPath);
    await reloaded.populateCaches();
    const template: TemplateResource = reloaded.resources.byType(
      'decision/templates/decision',
      'templates',
    );

    const before = Date.now();
    const [created] = await instantiateTemplate(reloaded, template.cardTree);
    const metadata = created.metadata as Record<string, unknown>;

    expect(Object.keys(metadata).sort()).toEqual([
      'cardType',
      'createdAt',
      'decision/fieldTypes/commitDescription',
      'labels',
      // Stamped by the write itself, not by instantiation.
      'lastUpdated',
      'links',
      'rank',
      'templateCardKey',
      'title',
      'workflowState',
    ]);

    // Carried from the template card.
    expect(metadata.title).toBe('Template title');
    expect(metadata.cardType).toBe('decision/cardTypes/decision');
    expect(metadata.labels).toEqual(['template-test-label']);
    expect(metadata['decision/fieldTypes/commitDescription']).toBe(
      'authored in the template',
    );

    // Set by the operation.
    expect(metadata.templateCardKey).toBe('decision_1');

    // Computed by the destination.
    expect(metadata.workflowState).toBe('Draft');
    expect(metadata.rank).toMatch(/^0\|[a-z]+$/);
    expect(
      new Date(metadata.createdAt as string).getTime(),
    ).toBeGreaterThanOrEqual(before);

    // Dropped. A template card's links name template card keys, so a carried
    // link points at a card that is not part of the instantiated set;
    // lastTransitioned describes a transition that has not happened.
    expect(metadata.links).toEqual([]);
    expect('lastTransitioned' in metadata).toBe(false);

    // And nothing of this touched the template card.
    expect(await readJsonFile(templateCardFile)).toMatchObject({
      links: [
        {
          linkType: 'decision/linkTypes/test',
          cardKey: 'decision_1',
        },
      ],
      lastTransitioned: '2020-01-01T00:00:00.000Z',
    });
  });

  // A template field without a value gives the new card no value for it,
  // whether the template stores it as null or as an empty string. A real
  // value, even a falsy one, is carried over.
  it.each([
    { field: 'decision/fieldTypes/admins', stored: null, expected: undefined },
    {
      field: 'decision/fieldTypes/commitDescription',
      stored: '',
      expected: undefined,
    },
    {
      field: 'decision/fieldTypes/responsible',
      stored: '',
      expected: undefined,
    },
    { field: 'decision/fieldTypes/finished', stored: false, expected: false },
    { field: 'decision/fieldTypes/numberOfCommits', stored: 0, expected: 0 },
    {
      field: 'decision/fieldTypes/commitDescription',
      stored: 'text',
      expected: 'text',
    },
  ])(
    'instantiates template value $stored of $field as $expected',
    async ({ field, stored, expected }) => {
      const templateCardFile = join(
        decisionRecordsPath,
        '.cards/local/templates/decision/c/decision_1/index.json',
      );
      await writeFile(
        templateCardFile,
        JSON.stringify({
          ...((await readJsonFile(templateCardFile)) as object),
          [field]: stored,
        }),
      );
      const reloaded = getTestProject(decisionRecordsPath);
      await reloaded.populateCaches();
      const template: TemplateResource = reloaded.resources.byType(
        'decision/templates/decision',
        'templates',
      );

      const [created] = await instantiateTemplate(reloaded, template.cardTree);
      const metadata = created.metadata as Record<string, unknown>;

      if (expected === undefined) {
        expect(field in metadata).toBe(false);
      } else {
        expect(metadata[field]).toBe(expected);
      }
    },
  );

  it('caches the content it actually wrote', async () => {
    const template = templateOf('decision/templates/simplepage');

    const cached = findCard(checkout, await instantiateAttachedCard(template));

    const contentOnDisk = await readFile(
      join(cardPath(checkout, cached.key), 'index.adoc'),
      'utf-8',
    );
    expect(cached.content).toContain(`image::${cached.key}-${ATTACHMENT}[]`);
    expect(cached.content).toBe(contentOnDisk);
  });

  it('caches the attachments it actually wrote', async () => {
    const template = templateOf('decision/templates/simplepage');

    const cached = findCard(checkout, await instantiateAttachedCard(template));
    const expectedFileName = `${cached.key}-${ATTACHMENT}`;
    const expectedFolder = join(cardPath(checkout, cached.key), 'a');

    expect(cached.attachments).to.deep.equal([
      {
        card: cached.key,
        fileName: expectedFileName,
        mimeType: 'image/png',
      },
    ]);
    await expect(
      readFile(join(expectedFolder, expectedFileName), 'utf-8'),
    ).resolves.toBe('not-really-a-png');
  });
});
