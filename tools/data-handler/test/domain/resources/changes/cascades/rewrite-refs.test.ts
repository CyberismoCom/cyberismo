// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { Checkout } from '../../../../../src/state/checkout/checkout.js';
import {
  renameRefs,
  rewriteCardContentRefs,
  rewriteContentFileRefs,
} from '../../../../../src/domain/resources/changes/cascades/rewrite-refs.js';
import {
  copyDir,
  deleteDir,
} from '../../../../../src/shared/utils/file-utils.js';

const testDir = join(import.meta.dirname, 'tmp-rewrite-refs');
const fixturePath = join(testDir, 'valid', 'decision-records');

describe('rewrite-refs guards', () => {
  it('rewriteContentFileRefs throws on empty "from"', async () => {
    await expect(
      rewriteContentFileRefs({} as unknown as Checkout, '  ', 'newName'),
    ).rejects.toThrow(/"from" and "to" parameters must not be empty/);
  });

  it('rewriteContentFileRefs throws on empty "to"', async () => {
    await expect(
      rewriteContentFileRefs({} as unknown as Checkout, 'oldName', ''),
    ).rejects.toThrow(/"from" and "to" parameters must not be empty/);
  });

  it('rewriteCardContentRefs throws on empty "from"', async () => {
    await expect(
      rewriteCardContentRefs({} as unknown as Checkout, '', 'newName'),
    ).rejects.toThrow(/"from" and "to" parameters must not be empty/);
  });

  it('rewriteCardContentRefs throws on empty "to"', async () => {
    await expect(
      rewriteCardContentRefs({} as unknown as Checkout, 'oldName', ' '),
    ).rejects.toThrow(/"from" and "to" parameters must not be empty/);
  });
});

describe('renameRefs', () => {
  const from = 'p/calculations/test';
  const to = 'p/calculations/renamed';

  it.each([
    ['a quoted name', '"p/calculations/test"', '"p/calculations/renamed"'],
    [
      'a name ending a sentence',
      'See p/calculations/test.',
      'See p/calculations/renamed.',
    ],
    ['a name at the end', 'p/calculations/test', 'p/calculations/renamed'],
    [
      'a path under the name',
      'p/calculations/test/calculation.lp',
      'p/calculations/renamed/calculation.lp',
    ],
    [
      'every name',
      'p/calculations/test, p/calculations/test',
      'p/calculations/renamed, p/calculations/renamed',
    ],
  ])('renames %s', (_, text, expected) => {
    expect(renameRefs(text, from, to)).toBe(expected);
  });

  it.each([
    ['a longer name', 'p/calculations/testing'],
    ['a name with a suffix', 'p/calculations/test-v2'],
    ['a dotted name', 'p/calculations/test.v2'],
    ['a name with two dots', 'p/calculations/test..v2'],
    ['a name ending in dots', "'p/calculations/test..'"],
    ['a name with a longer prefix', 'xp/calculations/test'],
  ])('leaves %s alone', (_, text) => {
    expect(renameRefs(text, from, to)).toBe(text);
  });

  it('takes the name literally, not as a pattern', () => {
    expect(
      renameRefs(
        'p/calculations/a.b p/calculations/aXb',
        'p/calculations/a.b',
        'n',
      ),
    ).toBe('n p/calculations/aXb');
  });
});

describe('rewriteContentFileRefs happy path', () => {
  let checkout: Checkout;
  // Content files of different local folder resources, seeded with a marker.
  let reportHbsFile: string;
  let calculationLpFile: string;

  beforeAll(async () => {
    await mkdir(testDir, { recursive: true });
    await copyDir('test/test-data/', testDir);
    reportHbsFile = join(
      fixturePath,
      '.cards',
      'local',
      'reports',
      'testReport',
      'index.adoc.hbs',
    );
    calculationLpFile = join(
      fixturePath,
      '.cards',
      'local',
      'calculations',
      'test',
      'calculation.lp',
    );
    // Seed a known token before the caches load the content files. The marker
    // is wrapped in a clingo fact because updateFile rejects calculation.lp
    // content that is not a valid logic program.
    for (const file of [reportHbsFile, calculationLpFile]) {
      const original = (await readFile(file)).toString();
      await writeFile(
        file,
        original +
          '\nmarker("MARKER_REWRITE_FROM").\nmarker("MARKER_REWRITE_FROM_LONGER").\n',
      );
    }
    checkout = new Checkout(fixturePath);
    await checkout.populateCaches();
  });

  afterAll(async () => {
    await deleteDir(testDir);
  });

  it('rewrites content files across local folder resources', async () => {
    await rewriteContentFileRefs(
      checkout,
      'MARKER_REWRITE_FROM',
      'MARKER_REWRITE_TO',
    );
    for (const file of [reportHbsFile, calculationLpFile]) {
      const updated = (await readFile(file)).toString();
      expect(updated).toContain('"MARKER_REWRITE_TO"');
      expect(updated).not.toContain('"MARKER_REWRITE_FROM"');
      expect(updated).toContain('"MARKER_REWRITE_FROM_LONGER"');
    }
  });
});

describe('rewriteContentFileRefs with invalid calculation on disk', () => {
  const invalidTestDir = join(import.meta.dirname, 'tmp-rewrite-invalid-calc');
  const invalidFixturePath = join(invalidTestDir, 'valid', 'decision-records');
  let checkout: Checkout;

  beforeAll(async () => {
    await mkdir(invalidTestDir, { recursive: true });
    await copyDir('test/test-data/', invalidTestDir);
    // Written directly on disk (the update path rejects invalid programs) so
    // the cache loads an already-invalid calculation that mentions the name
    // being renamed, simulating a broken .lp from git pull or hand-editing.
    await writeFile(
      join(
        invalidFixturePath,
        '.cards',
        'local',
        'calculations',
        'test',
        'calculation.lp',
      ),
      'marker("MARKER_INVALID_FROM") broken((\n',
    );
    checkout = new Checkout(invalidFixturePath);
    await checkout.populateCaches();
  });

  afterAll(async () => {
    await deleteDir(invalidTestDir);
  });

  it('rename cascade fails with an error naming the invalid calculation', async () => {
    await expect(
      rewriteContentFileRefs(
        checkout,
        'MARKER_INVALID_FROM',
        'MARKER_INVALID_TO',
      ),
    ).rejects.toThrow(
      /Invalid logic program for 'decision\/calculations\/test' update:[\s\S]*syntax error/,
    );
  });
});

describe('rewriteCardContentRefs local-only scope', () => {
  const cardsTestDir = join(import.meta.dirname, 'tmp-rewrite-card-refs');
  const cardsFixturePath = join(cardsTestDir, 'valid', 'decision-records');
  let checkout: Checkout;
  let localTemplateCardFile: string;
  let projectCardFile: string;
  let moduleTemplateCardFile: string;

  beforeAll(async () => {
    await mkdir(cardsTestDir, { recursive: true });
    await copyDir('test/test-data/', cardsTestDir);

    localTemplateCardFile = join(
      cardsFixturePath,
      '.cards',
      'local',
      'templates',
      'decision',
      'c',
      'decision_1',
      'index.adoc',
    );
    projectCardFile = join(
      cardsFixturePath,
      'cardRoot',
      'decision_5',
      'index.adoc',
    );

    // Seed a fake module template card. Module-owned content must never be
    // rewritten from the consumer side.
    const moduleTemplateDir = join(
      cardsFixturePath,
      '.cards',
      'modules',
      'mymod',
      'templates',
    );
    const moduleCardDir = join(moduleTemplateDir, 'mytemp', 'c', 'mymod_1');
    moduleTemplateCardFile = join(moduleCardDir, 'index.adoc');
    await mkdir(moduleCardDir, { recursive: true });
    await writeFile(
      join(moduleTemplateDir, 'mytemp.json'),
      JSON.stringify({
        name: 'mymod/templates/mytemp',
        displayName: 'Module template',
      }),
    );
    await writeFile(
      join(dirname(moduleCardDir), '.schema'),
      JSON.stringify([{ id: 'cardBaseSchema', version: 1 }]),
    );
    await writeFile(
      join(moduleCardDir, 'index.json'),
      JSON.stringify({
        cardType: 'decision/cardTypes/decision',
        title: 'Module card',
        workflowState: 'Draft',
        rank: '0|a',
      }),
    );
    await writeFile(
      moduleTemplateCardFile,
      'Module card\n\nMARKER_CARD_FROM\n',
    );

    for (const file of [localTemplateCardFile, projectCardFile]) {
      const original = (await readFile(file)).toString();
      await writeFile(
        file,
        original + '\nMARKER_CARD_FROM\nMARKER_CARD_FROM_LONGER\n',
      );
    }

    checkout = new Checkout(cardsFixturePath);
    await checkout.populateCaches();
  });

  afterAll(async () => {
    await deleteDir(cardsTestDir);
  });

  it('rewrites local cards but never module template cards', async () => {
    await rewriteCardContentRefs(
      checkout,
      'MARKER_CARD_FROM',
      'MARKER_CARD_TO',
    );

    for (const file of [localTemplateCardFile, projectCardFile]) {
      const updated = (await readFile(file)).toString();
      expect(updated.split('\n')).toContain('MARKER_CARD_TO');
      expect(updated.split('\n')).not.toContain('MARKER_CARD_FROM');
      expect(updated.split('\n')).toContain('MARKER_CARD_FROM_LONGER');
    }

    const moduleContent = (await readFile(moduleTemplateCardFile)).toString();
    expect(moduleContent).toContain('MARKER_CARD_FROM');
    expect(moduleContent).not.toContain('MARKER_CARD_TO');
  });
});
