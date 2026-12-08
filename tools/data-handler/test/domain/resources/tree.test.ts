// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type {
  CardTreeNode,
  ModuleTreeNode,
  ResourceGroupTreeNode,
  ResourceItemTreeNode,
  ResourceTreeNode,
} from '@cyberismo/model';
import { edit, projects, readJson, spec } from './fixture.js';

const open = projects();

const treeSpec = {
  ...spec,
  modules: [
    {
      ...spec.modules[0],
      cardTypes: [{ name: 'mpage', workflow: 'mflow' }],
      templates: [{ name: 'mtpl', cards: [{ title: 'M1' }] }],
    },
  ],
  templates: [
    {
      name: 'tpl',
      cards: [
        { title: 'T1', children: [{ title: 'T1a' }, { title: 'T1b' }] },
        { title: 'T2' },
      ],
    },
    { name: 'empty' },
  ],
};

const group = (tree: ResourceTreeNode[], type: string) =>
  tree.find(
    (node): node is ResourceGroupTreeNode =>
      node.type === 'resourceGroup' && node.name === type,
  );
const holder = (tree: ResourceTreeNode[], type: string, name: string) =>
  group(tree, type)?.children.find(
    (node): node is ModuleTreeNode => node.name === name,
  );
const resource = (tree: ResourceTreeNode[], type: string, name: string) =>
  group(tree, type)
    ?.children.flatMap((node) => node.children)
    .find((node): node is ResourceItemTreeNode => node.name === name);
const titles = (cards: CardTreeNode[]): unknown[] =>
  cards.map((card) =>
    card.children.length
      ? [card.data.metadata?.title, titles(card.children)]
      : card.data.metadata?.title,
  );

describe('resources.tree', () => {
  it('starts with the project and its modules', async () => {
    const { ws } = await open(treeSpec);

    expect((await ws.resources.tree())[0]).toEqual({
      id: 'general-project',
      type: 'general',
      name: 'project',
      data: {
        name: expect.any(String),
        cardKeyPrefix: 'test',
        modules: [{ name: expect.any(String), cardKeyPrefix: 'mod' }],
      },
      readOnly: false,
    });
  });

  it('names a module whose configuration cannot be read by its installed name', async () => {
    const { ws, path } = await open(treeSpec);
    // JSON, but with a prefix that is no safe name.
    const config = join(path, '.cards', 'modules', 'mod', 'cardsConfig.json');
    writeFileSync(
      config,
      JSON.stringify({ ...readJson(config), cardKeyPrefix: '../mod' }),
    );

    const [project] = await ws.resources.tree();

    expect(project.data).toMatchObject({
      modules: [{ name: 'mod', cardKeyPrefix: 'mod' }],
    });
  });

  it.each([
    ['is missing', (config: string) => rmSync(config)],
    ['is no JSON', (config: string) => writeFileSync(config, '{')],
    ['is empty', (config: string) => writeFileSync(config, '')],
  ])(
    'lists a module whose configuration %s by its installed name',
    async (_, breakConfig) => {
      const { ws, path } = await open(treeSpec);
      breakConfig(join(path, '.cards', 'modules', 'mod', 'cardsConfig.json'));

      const [project] = await ws.resources.tree();

      expect(project.data).toMatchObject({
        modules: [{ name: 'mod', cardKeyPrefix: 'mod' }],
      });
    },
  );

  it("groups each type's resources by the project and each module", async () => {
    const { ws, path } = await open(treeSpec);
    // The module's configuration names it apart from its prefix.
    const config = join(path, '.cards', 'modules', 'mod', 'cardsConfig.json');
    writeFileSync(
      config,
      JSON.stringify({ ...readJson(config), name: 'My module' }),
    );
    // A display name orders 'other' before 'flow'.
    const other = await ws.resources.show('test/workflows/other', 'workflows');
    await edit(ws, 'test/workflows/other', 'displayName', {
      name: 'change',
      target: other.displayName,
      to: 'Alpha flow',
    });
    const tree = await ws.resources.tree();

    expect(group(tree, 'workflows')).toMatchObject({ id: 'workflows' });
    expect(holder(tree, 'workflows', 'project')).toMatchObject({
      id: 'workflows-project',
      readOnly: false,
      children: [
        {
          id: 'workflows-test/workflows/other',
          name: 'test/workflows/other',
          type: 'workflows',
          readOnly: false,
        },
        {
          id: 'workflows-test/workflows/flow',
          name: 'test/workflows/flow',
          type: 'workflows',
          readOnly: false,
        },
      ],
    });
    const module = group(tree, 'workflows')!.children[1];
    expect(module).toMatchObject({
      id: 'workflows-module-mod',
      type: 'module',
      name: 'My module',
      prefix: 'mod',
      readOnly: true,
      children: [{ name: 'mod/workflows/mflow', readOnly: true }],
    });
    // A group per type that has resources, in this order.
    expect(tree.map((node) => node.name)).toEqual([
      'project',
      'calculations',
      'cardTypes',
      'fieldTypes',
      'linkTypes',
      'templates',
      'workflows',
    ]);
  });

  it('gives a folder resource its files', async () => {
    const { ws } = await open(treeSpec);

    expect(
      resource(
        await ws.resources.tree(),
        'calculations',
        'test/calculations/calc',
      )?.children,
    ).toEqual([
      expect.objectContaining({
        id: 'calculations-test/calculations/calc-calculation',
        type: 'file',
        resourceName: 'test/calculations/calc',
        fileName: 'calculation',
        data: { content: 'fact(1).\n' },
        readOnly: false,
      }),
    ]);
  });

  it('gives a template its cards in rank order, an empty one none', async () => {
    const { ws, templateKeys } = await open(treeSpec);
    const [t1, , t1b, t2] = templateKeys['test/templates/tpl'];
    await ws.templateCards.rankFirst(t2);
    await ws.templateCards.rankFirst(t1b);

    const tree = await ws.resources.tree();
    const cards = resource(tree, 'templates', 'test/templates/tpl')!
      .children as CardTreeNode[];

    expect(titles(cards)).toEqual(['T2', ['T1', ['T1b', 'T1a']]]);
    expect(cards[1]).toMatchObject({
      id: t1,
      type: 'card',
      name: `test/cards/${t1}`,
      readOnly: false,
    });
    expect(cards[1].data).not.toHaveProperty('childrenCards');
    expect(resource(tree, 'templates', 'test/templates/empty')).toMatchObject({
      children: [],
    });
  });

  it("gives a module template's cards as read-only", async () => {
    const { ws } = await open(treeSpec);

    const [card] = resource(
      await ws.resources.tree(),
      'templates',
      'mod/templates/mtpl',
    )!.children as CardTreeNode[];
    expect(card).toMatchObject({
      type: 'card',
      name: `mod/cards/${card.id}`,
      readOnly: true,
    });
    expect(card.data.metadata?.title).toBe('M1');
  });
});
