// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { migration, SCHEMA_VERSION } from '../src/index.js';

const testDir = join(import.meta.dirname, 'tmp-migration-v8-tests');
const cardsConfigPath = join(testDir, '.cards');
const reportDir = join(cardsConfigPath, 'local', 'reports', 'owners');
const moduleGraphDir = join(
  cardsConfigPath,
  'modules',
  'base',
  'graphViews',
  'flow',
);

const ctx = {
  cardRootPath: join(testDir, 'cardRoot'),
  cardsConfigPath,
  fromVersion: 7,
  toVersion: 8,
};

const v8 = () => {
  const m = migration(8);
  if (!m) throw new Error('Migration 8 not registered');
  return m;
};

const read = (path: string) => readFileSync(path, 'utf-8');

describe('migration v8 (logicEscape, action macro)', () => {
  beforeEach(() => {
    rmSync(testDir, { recursive: true, force: true });
    mkdirSync(reportDir, { recursive: true });
    mkdirSync(moduleGraphDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it('is registered and is the current schema version', () => {
    expect(migration(8)).toBeTypeOf('function');
    expect(SCHEMA_VERSION).toBe(8);
  });

  it('renames clingoEscape calls in local and module templates', async () => {
    const query = join(reportDir, 'query.lp.hbs');
    writeFileSync(
      query,
      [
        'owner("{{{clingoEscape owner}}}").',
        'name("{{clingoEscape name}}").',
        'trimmed("{{{~ clingoEscape name}}}").',
        'raw("{{&clingoEscape name}}").',
        'rawTrimmed("{{~&clingoEscape name}}").',
        '{{#if (clingoEscape title)}}title.{{/if}}',
      ].join('\n'),
    );
    const view = join(moduleGraphDir, 'view.lp.hbs');
    writeFileSync(view, 'visible("{{{clingoEscape workflow}}}").');

    await v8()(ctx);

    expect(read(query)).toBe(
      [
        'owner("{{{logicEscape owner}}}").',
        'name("{{logicEscape name}}").',
        'trimmed("{{{~ logicEscape name}}}").',
        'raw("{{&logicEscape name}}").',
        'rawTrimmed("{{~&logicEscape name}}").',
        '{{#if (logicEscape title)}}title.{{/if}}',
      ].join('\n'),
    );
    expect(read(view)).toBe('visible("{{{logicEscape workflow}}}").');
  });

  it('leaves text outside helper calls and non-template files alone', async () => {
    const content = join(reportDir, 'index.adoc.hbs');
    const text = [
      'Call (clingoEscape x) in a template.',
      '{{clingoEscapeX y}} {{clingoEscape.value}} {{this.clingoEscape}}',
      '{{clingoEscape}}',
    ].join('\n');
    writeFileSync(content, text);
    const schema = join(reportDir, 'parameterSchema.json');
    const json = '{"description": "{{{clingoEscape x}}}"}';
    writeFileSync(schema, json);

    await v8()(ctx);

    expect(read(content)).toBe(text);
    expect(read(schema)).toBe(json);
  });

  it('runs on a project without templates', async () => {
    rmSync(cardsConfigPath, { recursive: true, force: true });
    await expect(v8()(ctx)).resolves.toBeUndefined();
  });
});
