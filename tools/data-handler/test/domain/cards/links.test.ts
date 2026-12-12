// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import type { Workspace } from '../../../src/api/workspace.js';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  CardNotFoundError,
  ContainerMismatchError,
  DHValidationError,
} from '../../../src/shared/exceptions/index.js';
import { openTestWorkspace } from '../../helpers/open-test-workspace.js';
import {
  expectRefused,
  git,
  metadataOf,
  projects,
  snapshot,
} from './fixture.js';

const open = projects();

const rel = 'test/linkTypes/rel';
const note = 'test/linkTypes/note';
const described = 'test/linkTypes/described';
const jiraOnly = 'test/linkTypes/jiraOnly';
const jira = {
  linkType: rel,
  connector: 'jira',
  externalItemKey: 'P-1',
  direction: 'outbound',
};
// Cards A and B (page), C (note); A links to B (rel) and to C (described, 'why').
const spec = {
  cardTypes: [{ name: 'page' }, { name: 'memo' }],
  linkTypes: [
    { name: 'rel' },
    { name: 'described', enableLinkDescription: true },
    { name: 'note', sourceCardTypes: ['page'], destinationCardTypes: ['memo'] },
    { name: 'jiraOnly', destinationConnectors: ['jira'] },
  ],
  cards: [
    {
      links: [
        { linkType: 'rel', to: 1 },
        { linkType: 'described', to: 2, linkDescription: 'why' },
      ],
      fields: { externalLinks: [jira] },
    },
    {},
    { cardType: 'memo' },
  ],
};

type Links = Workspace['cards'];
const linksOf = async (ws: Workspace, key: string) =>
  (await metadataOf(ws, key)).links;
const externalOf = async (ws: Workspace, key: string) =>
  (await metadataOf(ws, key)).externalLinks;

describe('cards.addLink', () => {
  it('stores the link on the source card only', async () => {
    const { ws, keys } = await open(spec);

    await ws.cards.addLink(keys[1], keys[0], rel);
    await ws.cards.addLink(keys[1], keys[2], described, 'because');

    expect(await linksOf(ws, keys[1])).toEqual([
      { linkType: rel, cardKey: keys[0] },
      { linkType: described, cardKey: keys[2], linkDescription: 'because' },
    ]);
    expect(await linksOf(ws, keys[0])).toHaveLength(2);
    expect(await linksOf(ws, keys[2])).toEqual([]);
  });

  it('stores an external link on the card, in the direction given or implied', async () => {
    const { ws, keys } = await open(spec);

    await ws.cards.addLink(keys[1], 'jira:P-2', rel);
    await ws.cards.addLink('jira:P-3', keys[1], rel);
    await ws.cards.addLink(keys[1], 'jira:P-4', rel, undefined, 'inbound');

    const ext = (externalItemKey: string, direction: string) => ({
      linkType: rel,
      connector: 'jira',
      externalItemKey,
      direction,
    });
    expect(await externalOf(ws, keys[1])).toEqual([
      ext('P-2', 'outbound'),
      ext('P-3', 'inbound'),
      ext('P-4', 'inbound'),
    ]);
    expect(await linksOf(ws, keys[1])).toEqual([]);
  });

  it.each([
    [
      'a card to itself',
      (c: Links, k: string[]) => c.addLink(k[1], k[1], rel),
      /to itself/,
    ],
    [
      'two external items',
      (c: Links) => c.addLink('a:1', 'b:2', rel),
      /two external items/,
    ],
    [
      'a link that exists',
      (c: Links, k: string[]) => c.addLink(k[0], k[1], rel),
      /already exists/,
    ],
    [
      'an external link that exists',
      (c: Links, k: string[]) => c.addLink(k[0], 'jira:P-1', rel),
      /already exists/,
    ],
    [
      'an unknown link type',
      (c: Links, k: string[]) => c.addLink(k[1], k[0], 'test/linkTypes/nope'),
      /nope/,
    ],
    [
      'a description the link type does not allow',
      (c: Links, k: string[]) => c.addLink(k[1], k[0], rel, 'x'),
      /does not allow link description/,
    ],
    [
      'a source card type the link type excludes',
      (c: Links, k: string[]) => c.addLink(k[2], k[0], note),
      /cannot be used as source/,
    ],
    [
      'a destination card type the link type excludes',
      (c: Links, k: string[]) => c.addLink(k[1], k[0], note),
      /cannot be used as destination/,
    ],
    [
      'a connector the link type excludes',
      (c: Links, k: string[]) => c.addLink(k[1], 'other:1', jiraOnly),
      /does not support links to connector 'other'/,
    ],
    [
      'an external item without a key',
      (c: Links, k: string[]) => c.addLink(k[1], 'jira:', rel),
      /Invalid external item format/,
    ],
    [
      'a missing source card',
      (c: Links, k: string[]) => c.addLink('test_zzzzzzzz', k[0], rel),
      CardNotFoundError,
    ],
    [
      'a missing destination card',
      (c: Links, k: string[]) => c.addLink(k[1], 'test_zzzzzzzz', rel),
      CardNotFoundError,
    ],
  ])('refuses %s', async (_name, operation, error) => {
    const { cards, path, keys } = await open(spec);

    await expectRefused(path, () => operation(cards, keys), error);
  });

  it('refuses a link between a project card and a template card, either way', async () => {
    const { cards, templateCards, path, keys, templateKeys } = await open({
      ...spec,
      templates: [{ name: 'tpl', cards: [{}, {}] }],
    });
    const [t1] = templateKeys['test/templates/tpl'];

    await expectRefused(
      path,
      () => cards.addLink(keys[1], t1, rel),
      ContainerMismatchError,
    );
    await expectRefused(
      path,
      () => templateCards.addLink(t1, keys[1], rel),
      ContainerMismatchError,
    );
  });

  it('refuses such a link set as the links field, either way', async () => {
    const { cards, templateCards, path, keys, templateKeys } = await open({
      ...spec,
      templates: [{ name: 'tpl', cards: [{}, {}] }],
    });
    const [t1] = templateKeys['test/templates/tpl'];

    await expectRefused(
      path,
      () => cards.editField(keys[1], 'links', [{ linkType: rel, cardKey: t1 }]),
      ContainerMismatchError,
    );
    await expectRefused(
      path,
      () =>
        templateCards.editField(t1, 'links', [
          { linkType: rel, cardKey: keys[1] },
        ]),
      ContainerMismatchError,
    );
  });

  it('keeps a stored such link, and adds no other one beside it', async () => {
    const { path, keys, templateKeys } = await open({
      ...spec,
      templates: [{ name: 'tpl', cards: [{}, {}] }],
    });
    const [t1] = templateKeys['test/templates/tpl'];
    // A link stored before links like it were refused.
    const index = Object.keys(snapshot(path)).find((file) =>
      file.endsWith(join(keys[1], 'index.json')),
    )!;
    const metadata = JSON.parse(await readFile(join(path, index), 'utf-8'));
    const legacy = { linkType: rel, cardKey: t1 };
    metadata.links = [legacy];
    await writeFile(join(path, index), JSON.stringify(metadata, null, 4));
    const { cards } = await openTestWorkspace(path);

    await expectRefused(
      path,
      () =>
        cards.editField(keys[1], 'links', [
          legacy,
          { linkType: described, cardKey: t1, linkDescription: 'new' },
        ]),
      ContainerMismatchError,
    );
    // A second copy of it is a new link.
    await expectRefused(
      path,
      () => cards.editField(keys[1], 'links', [legacy, legacy]),
      ContainerMismatchError,
    );
    // An empty description is the same as none.
    await cards.editField(keys[1], 'links', [
      { ...legacy, linkDescription: '' },
      { linkType: rel, cardKey: keys[2] },
    ]);
  });

  it('refuses a links field entry that is no link', async () => {
    const { cards, path, keys } = await open(spec);

    await expectRefused(
      path,
      () => cards.editField(keys[1], 'links', [null]),
      DHValidationError,
    );
  });

  it("links a template's cards to each other", async () => {
    const { ws, templateKeys } = await open({
      ...spec,
      templates: [{ name: 'tpl', cards: [{}, {}] }],
    });
    const [t1, t2] = templateKeys['test/templates/tpl'];

    await ws.templateCards.addLink(t1, t2, rel);

    expect(await linksOf(ws, t1)).toEqual([{ linkType: rel, cardKey: t2 }]);
  });
});

// An empty description is no description, as removeLink takes it.
describe('cards.addLink: an empty description', () => {
  it.each([
    ['a local', (k: string[]) => k[1]],
    ['an external', () => 'jira:P-9'],
  ])(
    'refuses %s link without a description that the card already has',
    async (_name, target) => {
      const { cards, path, keys } = await open(spec);
      await cards.addLink(keys[0], target(keys), described);

      await expectRefused(
        path,
        () => cards.addLink(keys[0], target(keys), described, ''),
        /already exists/,
      );
    },
  );
});

describe('cards.removeLink', () => {
  it('removes the one matching link and keeps the others', async () => {
    const { ws, keys } = await open(spec);

    await ws.cards.removeLink(keys[0], keys[2], described, 'why');

    expect(await linksOf(ws, keys[0])).toEqual([
      { linkType: rel, cardKey: keys[1] },
    ]);
  });

  it('removes an external link by item, direction and type', async () => {
    const { ws, keys } = await open(spec);

    await ws.cards.removeLink(keys[0], 'jira:P-1', rel);

    expect(await externalOf(ws, keys[0])).toEqual([]);
    expect(await linksOf(ws, keys[0])).toHaveLength(2);
  });

  it.each([
    [
      'a link of another type',
      (c: Links, k: string[]) => c.removeLink(k[0], k[1], described),
      /not found/,
    ],
    [
      'a link with another description',
      (c: Links, k: string[]) => c.removeLink(k[0], k[2], described, 'else'),
      /description 'else' not found/,
    ],
    [
      'a described link without its description',
      (c: Links, k: string[]) => c.removeLink(k[0], k[2], described),
      /not found\. A link of this type has a description/,
    ],
    [
      'a link the card lacks',
      (c: Links, k: string[]) => c.removeLink(k[1], k[0], rel),
      /not found/,
    ],
    [
      'an external link in the other direction',
      (c: Links, k: string[]) =>
        c.removeLink(k[0], 'jira:P-1', rel, undefined, 'inbound'),
      /External link .* not found/,
    ],
    [
      'an external link the card lacks',
      (c: Links, k: string[]) => c.removeLink(k[0], 'jira:P-9', rel),
      /External link .* not found/,
    ],
    [
      'two external items',
      (c: Links) => c.removeLink('a:1', 'b:2', rel),
      /two external items/,
    ],
    [
      'an external item without a key',
      (c: Links, k: string[]) => c.removeLink(k[0], 'jira:', rel),
      /Invalid external item format/,
    ],
    [
      'a missing card',
      (c: Links, k: string[]) => c.removeLink('test_zzzzzzzz', k[0], rel),
      CardNotFoundError,
    ],
  ])('refuses %s', async (_name, operation, error) => {
    const { cards, path, keys } = await open(spec);

    await expectRefused(path, () => operation(cards, keys), error);
  });
});

describe('cards.editLink', () => {
  it('changes the description of a link in place of the old one', async () => {
    const { ws, keys } = await open(spec);

    await ws.cards.editLink(
      keys[0],
      { target: keys[2], linkType: described, linkDescription: 'why' },
      { target: keys[2], linkType: described, linkDescription: 'because' },
    );

    expect(await linksOf(ws, keys[0])).toEqual([
      { linkType: rel, cardKey: keys[1] },
      { linkType: described, cardKey: keys[2], linkDescription: 'because' },
    ]);
  });

  it('turns an outbound link inbound, moving it to the other card', async () => {
    const { ws, keys } = await open(spec);

    await ws.cards.editLink(
      keys[0],
      { target: keys[1], linkType: rel, direction: 'outbound' },
      { target: keys[1], linkType: rel, direction: 'inbound' },
    );

    expect(await linksOf(ws, keys[0])).toEqual([
      { linkType: described, cardKey: keys[2], linkDescription: 'why' },
    ]);
    expect(await linksOf(ws, keys[1])).toEqual([
      { linkType: rel, cardKey: keys[0] },
    ]);
  });

  it('changes the other end and type of an external link', async () => {
    const { ws, keys } = await open(spec);

    await ws.cards.editLink(
      keys[0],
      { target: 'jira:P-1', linkType: rel },
      { target: 'jira:P-2', linkType: jiraOnly, direction: 'inbound' },
    );

    expect(await externalOf(ws, keys[0])).toEqual([
      {
        ...jira,
        linkType: jiraOnly,
        externalItemKey: 'P-2',
        direction: 'inbound',
      },
    ]);
  });

  it('refuses to change into a link the card already has, writing nothing without a rollback', async () => {
    const { cards, path, keys } = await open(spec);

    await expectRefused(
      path,
      () =>
        cards.editLink(
          keys[0],
          { target: keys[2], linkType: described, linkDescription: 'why' },
          { target: keys[1], linkType: rel },
        ),
      /already exists/,
    );
  });

  it.each([
    [
      'a link the card lacks',
      (c: Links, k: string[]) =>
        c.editLink(
          k[1],
          { target: k[0], linkType: rel },
          { target: k[2], linkType: rel },
        ),
      /not found/,
    ],
    [
      'into a link its card types do not allow',
      (c: Links, k: string[]) =>
        c.editLink(
          k[0],
          { target: k[1], linkType: rel },
          { target: k[1], linkType: note },
        ),
      /cannot be used as destination/,
    ],
  ])('refuses to change %s, writing nothing', async (_name, edit, error) => {
    // A failed write is rolled back under autocommit only.
    const { cards, path, keys } = await open(
      { ...spec, git: true },
      { autocommit: true },
    );

    await expectRefused(path, () => edit(cards, keys), error);
  });

  it('is one commit', async () => {
    const { ws, path, keys } = await open(
      { ...spec, git: true },
      { autocommit: true },
    );
    const before = await git(path, 'rev-list', '--count', 'HEAD');

    await ws.cards.editLink(
      keys[0],
      { target: keys[1], linkType: rel },
      { target: keys[2], linkType: rel },
    );

    expect(await git(path, 'log', '-1', '--format=%s')).toBe(
      `Edit link of ${keys[0]}`,
    );
    expect(Number(await git(path, 'rev-list', '--count', 'HEAD'))).toBe(
      Number(before) + 1,
    );
  });

  // An omitted old description is no wildcard in an edit: it names the link
  // without one.
  it('adds a description to an external link, keeping its described siblings', async () => {
    const { ws, keys } = await open({
      ...spec,
      cards: [
        {
          fields: {
            externalLinks: [
              { ...jira, linkType: described },
              { ...jira, linkType: described, linkDescription: 'other' },
            ],
          },
        },
      ],
    });

    await ws.cards.editLink(
      keys[0],
      { target: 'jira:P-1', linkType: described },
      { target: 'jira:P-1', linkType: described, linkDescription: 'added' },
    );

    expect(await externalOf(ws, keys[0])).toEqual([
      { ...jira, linkType: described, linkDescription: 'other' },
      { ...jira, linkType: described, linkDescription: 'added' },
    ]);
  });

  // The app sends an empty description for a link without one.
  it.each([
    ['a local', (k: string[]) => k[1]],
    ['an external', () => 'jira:P-1'],
  ])(
    'keeps %s link without a description that is saved unchanged',
    async (_name, target) => {
      const { ws, path, keys } = await open(spec);
      const before = snapshot(path);

      await ws.cards.editLink(
        keys[0],
        { target: target(keys), linkType: rel, linkDescription: '' },
        { target: target(keys), linkType: rel, linkDescription: '' },
      );

      expect(snapshot(path)).toEqual(before);
    },
  );

  it('does nothing for a described link saved unchanged', async () => {
    const { ws, path, keys } = await open(spec);
    const before = snapshot(path);
    const link = {
      target: keys[2],
      linkType: described,
      linkDescription: 'why',
    };

    await ws.cards.editLink(keys[0], link, { ...link });

    expect(snapshot(path)).toEqual(before);
  });

  it('refuses to change a link the card lacks before writing anything, without a rollback', async () => {
    const { cards, path, keys } = await open(spec);

    await expectRefused(
      path,
      () =>
        cards.editLink(
          keys[1],
          { target: keys[0], linkType: rel },
          { target: keys[2], linkType: rel },
        ),
      /not found/,
    );
  });
});
