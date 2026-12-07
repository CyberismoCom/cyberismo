// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import {
  DHValidationError,
  ResourceNotFoundError,
} from '../../../src/shared/exceptions/index.js';
import {
  expectRefused,
  local,
  newParams,
  projects,
  remove,
  resourceTypes,
  spec,
} from './fixture.js';

const open = projects();

describe('removing a resource', () => {
  it.each(resourceTypes)(
    'removes a %s resource, with its folder',
    async (type) => {
      const { ws, path } = await open(spec);
      await ws.resources.create('x', type, newParams[type]);

      await remove(ws, `test/${type}/x`);

      await expect(ws.resources.show(`test/${type}/x`)).rejects.toBeInstanceOf(
        ResourceNotFoundError,
      );
      expect(existsSync(local(path, type, 'x.json'))).toBe(false);
      expect(existsSync(local(path, type, 'x'))).toBe(false);
    },
  );

  it.each(resourceTypes)(
    'removes a %s by its bare identifier',
    async (type) => {
      const { ws } = await open(spec);
      await ws.resources.create('x', type, newParams[type]);

      await ws.resources.remove('x', type);

      await expect(ws.resources.show(`test/${type}/x`)).rejects.toBeInstanceOf(
        ResourceNotFoundError,
      );
    },
  );

  it('refuses a full name of another type, removing nothing', async () => {
    const { ws } = await open(spec);

    await expect(
      ws.resources.remove('test/workflows/flow', 'cardTypes'),
    ).rejects.toThrow(
      "Resource 'test/workflows/flow' is not of type 'cardTypes'",
    );
    expect(await ws.resources.show('test/workflows/flow')).toBeDefined();
  });

  describe('with a dotted identifier', () => {
    // Workflows 'release' and 'release.v1', each used by a card type with a card.
    const dotted = {
      workflows: [{ name: 'release' }, { name: 'release.v1' }],
      cardTypes: [
        { name: 'rel', workflow: 'release' },
        { name: 'relv1', workflow: 'release.v1' },
      ],
      cards: [
        { title: 'R', cardType: 'rel' },
        { title: 'R1', cardType: 'relv1' },
      ],
    };

    it('opens with both resources listed', async () => {
      const { ws } = await open(dotted);

      expect(await ws.resources.list('workflows')).toEqual([
        'test/workflows/release',
        'test/workflows/release.v1',
      ]);
    });

    it.each(['release.v1', 'test/workflows/release.v1'])(
      'removes only that resource when named %s',
      async (name) => {
        const { ws, keys } = await open(dotted);

        await ws.resources.remove(name, 'workflows');

        await expect(
          ws.resources.show('test/workflows/release.v1'),
        ).rejects.toBeInstanceOf(ResourceNotFoundError);
        expect(await ws.resources.show('test/workflows/release')).toBeDefined();
        expect(await ws.resources.show('test/cardTypes/rel')).toBeDefined();
        expect((await ws.cards.details(keys[0])).metadata?.title).toBe('R');
      },
    );

    it('refuses an identifier with a slash, removing nothing', async () => {
      const { ws } = await open(dotted);

      await expect(
        ws.resources.remove('workflows/release', 'workflows'),
      ).rejects.toBeInstanceOf(DHValidationError);
      expect(await ws.resources.show('test/workflows/release')).toBeDefined();
    });
  });

  it('is one commit under autocommit, subject Remove <type> <name>', async () => {
    const { ws, path } = await open(
      { ...spec, git: true },
      { autocommit: true },
    );
    await ws.resources.create('x', 'workflows', newParams.workflows);

    await ws.resources.remove('x', 'workflows');

    expect(
      (
        await promisify(execFile)('git', ['log', '-1', '--format=%s'], {
          cwd: path,
        })
      ).stdout.trim(),
    ).toBe('Remove workflow x');
  });

  it('is not stopped by a resource that names it, which is left as it is', async () => {
    const { ws, keys } = await open({
      ...spec,
      cards: [{ content: 'Built on test/templates/tpl.' }],
    });

    await remove(ws, 'test/templates/tpl');

    expect((await ws.cards.details(keys[0])).content).toBe(
      'Built on test/templates/tpl.',
    );
  });

  describe('refusals leave the project as it was', () => {
    it.each(resourceTypes)(
      'when the %s resource does not exist',
      async (type) => {
        const { ws, path } = await open(spec);

        await expectRefused(
          path,
          () => remove(ws, `test/${type}/missing`),
          ResourceNotFoundError,
        );
      },
    );

    it.each([
      ['workflows', 'mflow'],
      ['cardTypes', 'mtype'],
      ['fieldTypes', 'mfield'],
      ['linkTypes', 'mlink'],
      ['templates', 'mtpl'],
      ['calculations', 'mcalc'],
    ])("when the %s resource is a module's", async (type, id) => {
      const { ws, path } = await open({
        ...spec,
        modules: [
          {
            prefix: 'mod',
            workflows: [{ name: 'mflow' }],
            cardTypes: [{ name: 'mtype' }],
            fieldTypes: [{ name: 'mfield', dataType: 'integer' }],
            linkTypes: [{ name: 'mlink' }],
            templates: [{ name: 'mtpl' }],
            calculations: { mcalc: 'a(1).\n' },
          },
        ],
      });

      await expectRefused(
        path,
        () => remove(ws, `mod/${type}/${id}`),
        /module resource/,
      );
    });
  });
});
