// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DIRECTORY_ACTIONS,
  PROJECT_ACTIONS,
  type ActionRequest,
} from '@cyberismo/model';

import {
  PERMIT_ALL,
  PERMIT_READ,
  allowedActions,
  requirementOf,
  requires,
  type Permits,
} from '../../src/api/authorization.js';
import type { Workspace } from '../../src/api/workspace.js';
import { createProject } from '../../src/api/directory/create-project.js';
import { renameProject } from '../../src/api/directory/rename-project.js';
import { localFolder } from '../../src/api/directory/local-folder.js';
import {
  ActionDeniedError,
  CardNotFoundError,
  ProjectNotFoundError,
} from '../../src/shared/exceptions/index.js';
import { SYSTEM_ACTOR } from '../../src/infra/tx/tx-record.js';
import { checkoutOf } from '../../src/state/checkout/internal.js';
import { copyDir } from '../../src/shared/utils/file-utils.js';
import { openTestWorkspace } from '../helpers/open-test-workspace.js';
import { buildProject } from '../helpers/project-builder.js';

const SRC = join(import.meta.dirname, '../../src/api');
const DECISION = join(
  import.meta.dirname,
  '../test-data/valid/decision-records',
);
const PROJECT_CARD = 'decision_5';
const TEMPLATE_CARD = 'decision_1';

const actions = (...granted: string[]): Permits => {
  return (request) => granted.includes(request.action);
};

// What the default policy gives an editor.
const EDITOR = actions('project.read', 'cards.write');
// Changes the configuration, and nothing else.
const CONFIGURATION = actions('configuration.write');

let root: string;
let path: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'actions-'));
  path = join(root, 'decision');
  await copyDir(DECISION, path);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const open = (permits: Permits) => openTestWorkspace(path, { permits });

// The error `call` throws or rejects with; undefined when it succeeds.
async function refusal(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  return undefined;
}

interface Member {
  kind: 'method' | 'getter' | 'property';
  decorators: string[];
}

// The public members (methods, accessors and properties, arrow functions
// included) of each class declared in src/api and its folders, by
// class name. TypeScript's `private` is not seen at run time, so the source
// says which members are public.
async function apiClasses(): Promise<Map<string, Map<string, Member>>> {
  const classes = new Map<string, Map<string, Member>>();
  const files = (await readdir(SRC, { recursive: true })).filter((file) =>
    file.endsWith('.ts'),
  );
  for (const file of files) {
    const source = ts.createSourceFile(
      file,
      await readFile(join(SRC, file), 'utf-8'),
      ts.ScriptTarget.Latest,
    );
    for (const node of source.statements) {
      if (!ts.isClassDeclaration(node) || !node.name) continue;
      // Errors are thrown, not operations.
      if (
        node.heritageClauses?.some((clause) =>
          /Error/.test(clause.getText(source)),
        )
      ) {
        continue;
      }
      const members = new Map<string, Member>();
      for (const member of node.members) {
        if (!ts.canHaveModifiers(member)) continue;
        const kind = ts.isMethodDeclaration(member)
          ? 'method'
          : ts.isGetAccessorDeclaration(member)
            ? 'getter'
            : ts.isPropertyDeclaration(member)
              ? 'property'
              : undefined;
        if (!kind || !member.name || !ts.isIdentifier(member.name)) continue;
        const modifiers = ts.getModifiers(member) ?? [];
        const hidden = modifiers.some(
          (modifier) =>
            modifier.kind === ts.SyntaxKind.PrivateKeyword ||
            modifier.kind === ts.SyntaxKind.ProtectedKeyword ||
            modifier.kind === ts.SyntaxKind.StaticKeyword,
        );
        if (hidden) continue;
        const decorators = (
          (ts.canHaveDecorators(member) && ts.getDecorators(member)) ||
          []
        ).map(({ expression }) =>
          (ts.isCallExpression(expression)
            ? expression.expression
            : expression
          ).getText(source),
        );
        members.set(member.name.text, { kind, decorators });
      }
      if (members.size > 0) {
        classes.set(node.name.text, members);
      }
    }
  }
  return classes;
}

function operation(instance: object, name: string): unknown {
  let proto: object | null = Object.getPrototypeOf(instance);
  while (proto) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, name);
    if (descriptor) return descriptor.get ?? descriptor.value;
    proto = Object.getPrototypeOf(proto);
  }
  return (instance as Record<string, unknown>)[name];
}

// Members of the handle itself, which are not operations on the project.
const HANDLE_MEMBERS = ['atomic', 'consistent', 'path'];

// The card facades, each with the action every write of it needs.
const CARD_FACADES: Record<string, string> = {
  Cards: 'cards.write',
  TemplateCards: 'configuration.write',
};

// The directory's operations, and how each is authorized; they are checked
// by `demand`, not `requires`, and the tests below the coverage pin it.
const DIRECTORY: Record<string, Record<string, string>> = {
  LocalFolder: {
    add: 'not on ProjectDirectory: how localFolder registers what it opens',
    list: 'lists the projects the permits for each let the caller read',
    open: 'any permit on the project, refused like an unknown project',
    openAsSystem: 'gives a read-only handle',
    replace: "the host's own upkeep",
    create: 'projects.create',
    clone: 'projects.create',
    rename: 'configuration.write',
    search: 'the directory search, below',
    close: "the host's own upkeep",
  },
  DirectorySearch: {
    query: 'only the projects the permits for each let the caller read',
    filters: 'only the projects the permits for each let the caller read',
    close: "the host's own upkeep, through the directory's close",
    catchUpInBackground: "the host's own upkeep, at its start",
    idle: 'for tests: waits for indexing, reveals nothing',
  },
};

describe('every public operation declares what it requires', () => {
  it('on the workspace and every facade it holds', async () => {
    const ws = await open(PERMIT_ALL);
    const classes = await apiClasses();
    const visited = new Set<string>();
    const missing: string[] = [];
    const weakWrites: string[] = [];
    // Card writes that skip the container check, or need another action
    // than their facade's.
    const unchecked: string[] = [];
    const misdeclared: string[] = [];
    let writes = 0;

    const visit = (instance: object) => {
      const name = instance.constructor.name;
      const members = classes.get(name);
      expect(members, `class ${name} in src/api`).toBeDefined();
      visited.add(name);
      for (const [member, { kind, decorators }] of members!) {
        if (name === 'Workspace' && HANDLE_MEMBERS.includes(member)) continue;
        if (kind !== 'method') {
          const value = (instance as Record<string, unknown>)[member];
          // A facade held by a getter or property is walked in turn.
          if (
            typeof value === 'object' &&
            value !== null &&
            classes.has(value.constructor.name)
          ) {
            if (!visited.has(value.constructor.name)) visit(value);
            continue;
          }
          // A property that holds data is not an operation; one that holds
          // a function (an arrow function member) is.
          if (kind === 'property' && typeof value !== 'function') continue;
        }
        const requirement = requirementOf(operation(instance, member));
        const writing =
          decorators.includes('write') || decorators.includes('writes');
        if (writing) writes++;
        if (!requirement) {
          missing.push(`${name}.${member}`);
        } else if (writing && requirement.action === 'project.read') {
          weakWrites.push(`${name}.${member}`);
        }
        if (name in CARD_FACADES) {
          if (decorators.includes('write')) unchecked.push(`${name}.${member}`);
          if (
            decorators.includes('writes') &&
            requirement?.action !== CARD_FACADES[name]
          ) {
            misdeclared.push(`${name}.${member}`);
          }
        }
      }
    };
    visit(ws);

    expect(missing).toEqual([]);
    // A write never needs only reading.
    expect(writes).toBeGreaterThan(0);
    expect(weakWrites).toEqual([]);
    // A card write takes its lock with `writes`, which checks that its cards
    // are in its facade's container, and needs that facade's action.
    expect(unchecked).toEqual([]);
    expect(misdeclared).toEqual([]);
    // Every class in src/api with public members is a facade walked here,
    // or one of the directory's.
    expect([...classes.keys()].sort()).toEqual(
      [...visited, ...Object.keys(DIRECTORY)].sort(),
    );
    for (const [name, operations] of Object.entries(DIRECTORY)) {
      expect([...classes.get(name)!.keys()].sort(), name).toEqual(
        Object.keys(operations).sort(),
      );
    }
  });
});

describe('a handle is refused what its permits do not allow', () => {
  // A representative operation of each facade per action.
  const cases: {
    name: string;
    needs: ActionRequest;
    run: (ws: Workspace) => Promise<unknown> | unknown;
  }[] = [
    {
      name: 'cards.details',
      needs: { action: 'project.read' },
      run: (ws) => ws.cards.details(PROJECT_CARD),
    },
    {
      name: 'cards.has',
      needs: { action: 'project.read' },
      run: (ws) => ws.cards.has(PROJECT_CARD),
    },
    {
      name: 'templateCards.trees',
      needs: { action: 'project.read' },
      run: (ws) => ws.templateCards.trees(),
    },
    {
      name: 'queries.runLogicProgram',
      needs: { action: 'project.read' },
      run: (ws) => ws.queries.runLogicProgram('a.'),
    },
    {
      name: 'resources.list',
      needs: { action: 'project.read' },
      run: (ws) => ws.resources.list('cardTypes'),
    },
    {
      name: 'render.card',
      needs: { action: 'project.read' },
      run: (ws) => ws.render.card(PROJECT_CARD),
    },
    {
      name: 'export.adoc',
      needs: { action: 'project.read' },
      run: (ws) => ws.export.adoc(PROJECT_CARD),
    },
    {
      name: 'modules.list',
      needs: { action: 'project.read' },
      run: (ws) => ws.modules.list(),
    },
    {
      name: 'settings.name',
      needs: { action: 'project.read' },
      run: (ws) => ws.settings.name,
    },
    {
      name: 'changes.subscribe',
      needs: { action: 'project.read' },
      run: (ws) => ws.changes.subscribe(() => {})(),
    },
    {
      name: 'cards.addLabel',
      needs: { action: 'cards.write' },
      run: (ws) => ws.cards.addLabel(PROJECT_CARD, 'checked'),
    },
    {
      name: 'cards.create',
      needs: { action: 'cards.write' },
      run: (ws) => ws.cards.create('decision/templates/simplepage'),
    },
    {
      name: 'cards.runAction',
      needs: { action: 'cards.write' },
      run: (ws) =>
        ws.cards.runAction(PROJECT_CARD, ['rankFirst(C) :- actionCard(C).']),
    },
    {
      name: 'resources.create',
      needs: { action: 'configuration.write' },
      run: (ws) =>
        ws.resources.create('authz', 'workflows', {
          states: [],
          transitions: [],
        } as never),
    },
    {
      name: 'settings.update',
      needs: { action: 'configuration.write' },
      run: (ws) => ws.settings.update({ description: 'Checked' }),
    },
    {
      name: 'settings.hubs.add',
      needs: { action: 'configuration.write' },
      run: (ws) => ws.settings.hubs.add('https://example.com/hub/'),
    },
    {
      name: 'modules.importable',
      needs: { action: 'configuration.write' },
      run: (ws) => ws.modules.importable(),
    },
    {
      name: 'modules.listVersions',
      needs: { action: 'configuration.write' },
      run: (ws) => ws.modules.listVersions({ module: 'none' }),
    },
    {
      name: 'clean.run (dry run)',
      needs: { action: 'configuration.write' },
      run: (ws) => ws.clean.run(true),
    },
    {
      name: 'versions.publish (dry run)',
      needs: { action: 'configuration.write' },
      run: (ws) => ws.versions.publish(true),
    },
  ];

  it.each(cases)('$name needs $needs.action', async ({ needs, run }) => {
    const asked: ActionRequest[] = [];
    const ws = await open((request) => {
      asked.push(request);
      return false;
    });
    const denied = await (async () => run(ws))().catch((error) => error);
    expect(denied).toBeInstanceOf(ActionDeniedError);
    expect((denied as ActionDeniedError).request).toEqual(needs);
    expect(asked).toEqual([needs]);
  });

  it('lets a reader read, and refuses it every change', async () => {
    const ws = await open(PERMIT_READ);
    await expect(ws.cards.details(PROJECT_CARD)).resolves.toBeDefined();
    expect(ws.settings.prefix).toBe('decision');
    await expect(async () =>
      ws.cards.edit(PROJECT_CARD, 'x'),
    ).rejects.toBeInstanceOf(ActionDeniedError);
    await expect(async () =>
      ws.settings.update({ description: 'x' }),
    ).rejects.toBeInstanceOf(ActionDeniedError);
  });

  it('refuses a synchronous operation synchronously', async () => {
    const ws = await open(() => false);
    expect(() => ws.cards.has(PROJECT_CARD)).toThrow(ActionDeniedError);
    expect(() => ws.settings.prefix).toThrow(ActionDeniedError);
    expect(() => ws.checkSchemaVersion()).toThrow(ActionDeniedError);
  });

  it('refuses an async operation at the call, before it starts', async () => {
    const ws = await open(() => false);
    expect(() => ws.cards.details(PROJECT_CARD)).toThrow(ActionDeniedError);
  });

  it.each<[string, unknown]>([
    ['a Promise', Promise.resolve(true)],
    ['a truthy value', 1],
  ])('refuses when the permits answer %s, not true', async (_, answer) => {
    const ws = await open((() => answer) as unknown as Permits);
    expect(() => ws.cards.details(PROJECT_CARD)).toThrow(ActionDeniedError);
    expect(() => ws.settings.update({ description: 'x' })).toThrow(
      ActionDeniedError,
    );
  });
});

describe('allowedActions', () => {
  it('gives the actions the permits allow, in the order asked', () => {
    expect(allowedActions(PERMIT_ALL, PROJECT_ACTIONS)).toEqual([
      'project.read',
      'cards.write',
      'configuration.write',
    ]);
    expect(allowedActions(EDITOR, PROJECT_ACTIONS)).toEqual([
      'project.read',
      'cards.write',
    ]);
    expect(allowedActions(CONFIGURATION, PROJECT_ACTIONS)).toEqual([
      'configuration.write',
    ]);
    expect(allowedActions(PERMIT_READ, PROJECT_ACTIONS)).toEqual([
      'project.read',
    ]);
    expect(allowedActions(PERMIT_READ, DIRECTORY_ACTIONS)).toEqual([]);
  });

  it('allows only a true answer', () => {
    const answers = ((request: ActionRequest) =>
      request.action === 'project.read'
        ? Promise.resolve(true)
        : 'yes') as unknown as Permits;
    expect(allowedActions(answers, PROJECT_ACTIONS)).toEqual([]);
  });
});

describe('requests given to the permits', () => {
  it('are frozen, so permits cannot change what a later check sees', async () => {
    const ws = await open((request) => {
      (request as { action: string }).action = 'project.read';
      return true;
    });
    expect(() => ws.settings.update({ description: 'x' })).toThrow(TypeError);
  });
});

describe('ws.cards writes project cards only', () => {
  const OTHER_TEMPLATE_CARD = 'decision_3';
  const link = (target: string) => ({ target, linkType: 'causes' });

  // Every write of ws.cards that names a card, on a template card.
  const writes: { name: string; run: (ws: Workspace) => unknown }[] = [
    { name: 'move', run: (ws) => ws.cards.move(TEMPLATE_CARD, 'root') },
    {
      name: 'rank',
      run: (ws) => ws.cards.rank(TEMPLATE_CARD, OTHER_TEMPLATE_CARD),
    },
    { name: 'rankFirst', run: (ws) => ws.cards.rankFirst(TEMPLATE_CARD) },
    { name: 'rankAt', run: (ws) => ws.cards.rankAt(TEMPLATE_CARD, 0) },
    { name: 'rebalance', run: (ws) => ws.cards.rebalance(TEMPLATE_CARD) },
    { name: 'edit', run: (ws) => ws.cards.edit(TEMPLATE_CARD, 'x') },
    {
      name: 'editField',
      run: (ws) => ws.cards.editField(TEMPLATE_CARD, 'title', 'x'),
    },
    {
      name: 'transition',
      run: (ws) => ws.cards.transition(TEMPLATE_CARD, 'Approve'),
    },
    {
      name: 'runAction',
      run: (ws) =>
        ws.cards.runAction(TEMPLATE_CARD, ['addLabel(decision_5, "x").']),
    },
    { name: 'remove', run: (ws) => ws.cards.remove(TEMPLATE_CARD) },
    { name: 'addLabel', run: (ws) => ws.cards.addLabel(TEMPLATE_CARD, 'x') },
    {
      name: 'removeLabel',
      run: (ws) => ws.cards.removeLabel(TEMPLATE_CARD, 'x'),
    },
    {
      name: 'addLink from a template card',
      run: (ws) => ws.cards.addLink(TEMPLATE_CARD, PROJECT_CARD, 'causes'),
    },
    {
      name: 'addLink from an external item to a template card',
      run: (ws) => ws.cards.addLink('x:y', TEMPLATE_CARD, 'causes'),
    },
    {
      name: 'editLink of an inbound link stored on a template card',
      run: (ws) =>
        ws.cards.editLink(
          PROJECT_CARD,
          { ...link(TEMPLATE_CARD), direction: 'inbound' },
          link('x:y'),
        ),
    },
    {
      name: 'editLink of a template card',
      run: (ws) =>
        ws.cards.editLink(TEMPLATE_CARD, link(PROJECT_CARD), link('x:y')),
    },
    {
      name: 'editLink to an inbound link stored on a template card',
      run: (ws) =>
        ws.cards.editLink(PROJECT_CARD, link('x:y'), {
          ...link(TEMPLATE_CARD),
          direction: 'inbound',
        }),
    },
    {
      name: 'removeLink stored on a template card',
      run: (ws) => ws.cards.removeLink(TEMPLATE_CARD, PROJECT_CARD, 'causes'),
    },
    {
      name: 'addAttachment',
      run: (ws) =>
        ws.cards.addAttachment(TEMPLATE_CARD, 'a.txt', Buffer.from('a')),
    },
    {
      name: 'addAttachments',
      run: (ws) =>
        ws.cards.addAttachments(TEMPLATE_CARD, [
          { name: 'a.txt', buffer: Buffer.from('a') },
        ]),
    },
    {
      name: 'removeAttachment',
      run: (ws) => ws.cards.removeAttachment(TEMPLATE_CARD, 'a.txt'),
    },
    {
      name: 'renameAttachment',
      run: (ws) => ws.cards.renameAttachment(TEMPLATE_CARD, 'a.txt', 'b.txt'),
    },
    {
      name: 'create under a template card',
      run: (ws) =>
        ws.cards.create('decision/templates/simplepage', TEMPLATE_CARD),
    },
    {
      name: 'importCsv under a template card',
      run: (ws) => ws.cards.importCsv('title\n', TEMPLATE_CARD),
    },
  ];

  it.each(writes)(
    '$name is refused as a card not in the project',
    async ({ run }) => {
      const ws = await open(PERMIT_ALL);
      const before = await ws.cards.details(TEMPLATE_CARD);
      const projectCard = await ws.cards.details(PROJECT_CARD);
      const error = await refusal(() => run(ws));
      expect(error).toBeInstanceOf(CardNotFoundError);
      expect((error as CardNotFoundError).details).toEqual({
        cardKey: TEMPLATE_CARD,
        container: 'project',
      });
      expect(await ws.cards.details(TEMPLATE_CARD)).toEqual(before);
      expect(await ws.cards.details(PROJECT_CARD)).toEqual(projectCard);
    },
  );

  it.each(writes)('$name needs cards.write', async ({ run }) => {
    const asked: ActionRequest[] = [];
    const ws = await open((request) => {
      asked.push(request);
      return false;
    });
    const denied = await refusal(() => run(ws));
    expect(denied).toBeInstanceOf(ActionDeniedError);
    expect(asked).toEqual([{ action: 'cards.write' }]);
  });

  it('an editor writing a card that does not exist gets not found', async () => {
    const ws = await open(EDITOR);
    await expect(async () =>
      ws.cards.edit('decision_unknown', 'x'),
    ).rejects.toBeInstanceOf(CardNotFoundError);
  });

  // The MCP server's create_card takes an empty parentKey.
  it('creates and imports under an empty parent key at the root, as under none', async () => {
    const ws = await open(PERMIT_ALL);
    const [created] = await ws.cards.create(
      'decision/templates/simplepage',
      '',
    );
    const [imported] = await ws.cards.importCsv(
      'title,template\nimported,decision/templates/decision\n',
      '',
    );
    const roots = (await ws.cards.roots()).map((card) => card.key);
    expect(roots).toEqual(expect.arrayContaining([created.key, imported]));
    await ws.cards.remove(created.key);
    await ws.cards.remove(imported);
  });

  it('an editor creates project cards from a template', async () => {
    const ws = await open(EDITOR);
    const [created] = await ws.cards.create(
      'decision/templates/simplepage',
      PROJECT_CARD,
    );
    await ws.cards.remove(created.key);
  });
});

describe('the template cards facade', () => {
  const TEMPLATES: ActionRequest = { action: 'configuration.write' };
  const OTHER_TEMPLATE_CARD = 'decision_3';
  const link = (target: string) => ({ target, linkType: 'causes' });

  // Every write of ws.templateCards, on a template card.
  const writes: { name: string; run: (ws: Workspace) => unknown }[] = [
    {
      name: 'add',
      run: (ws) =>
        ws.templateCards.add(
          'decision/cardTypes/decision',
          'decision/templates/decision',
          TEMPLATE_CARD,
        ),
    },
    { name: 'move', run: (ws) => ws.templateCards.move(TEMPLATE_CARD, 'root') },
    {
      name: 'rank',
      run: (ws) => ws.templateCards.rank(TEMPLATE_CARD, OTHER_TEMPLATE_CARD),
    },
    {
      name: 'rankFirst',
      run: (ws) => ws.templateCards.rankFirst(TEMPLATE_CARD),
    },
    { name: 'rankAt', run: (ws) => ws.templateCards.rankAt(TEMPLATE_CARD, 0) },
    {
      name: 'rebalance',
      run: (ws) => ws.templateCards.rebalance(TEMPLATE_CARD),
    },
    { name: 'rebalanceAll', run: (ws) => ws.templateCards.rebalanceAll() },
    { name: 'edit', run: (ws) => ws.templateCards.edit(TEMPLATE_CARD, 'x') },
    {
      name: 'editField',
      run: (ws) => ws.templateCards.editField(TEMPLATE_CARD, 'title', 'x'),
    },
    { name: 'remove', run: (ws) => ws.templateCards.remove(TEMPLATE_CARD) },
    {
      name: 'addLabel',
      run: (ws) => ws.templateCards.addLabel(TEMPLATE_CARD, 'x'),
    },
    {
      name: 'removeLabel',
      run: (ws) => ws.templateCards.removeLabel(TEMPLATE_CARD, 'x'),
    },
    {
      name: 'addLink',
      run: (ws) =>
        ws.templateCards.addLink(TEMPLATE_CARD, PROJECT_CARD, 'causes'),
    },
    {
      name: 'removeLink',
      run: (ws) =>
        ws.templateCards.removeLink(TEMPLATE_CARD, PROJECT_CARD, 'causes'),
    },
    {
      name: 'editLink',
      run: (ws) =>
        ws.templateCards.editLink(
          TEMPLATE_CARD,
          link(PROJECT_CARD),
          link('x:y'),
        ),
    },
    {
      name: 'addAttachment',
      run: (ws) =>
        ws.templateCards.addAttachment(
          TEMPLATE_CARD,
          'a.txt',
          Buffer.from('a'),
        ),
    },
    {
      name: 'addAttachments',
      run: (ws) =>
        ws.templateCards.addAttachments(TEMPLATE_CARD, [
          { name: 'a.txt', buffer: Buffer.from('a') },
        ]),
    },
    {
      name: 'removeAttachment',
      run: (ws) => ws.templateCards.removeAttachment(TEMPLATE_CARD, 'a.txt'),
    },
    {
      name: 'renameAttachment',
      run: (ws) =>
        ws.templateCards.renameAttachment(TEMPLATE_CARD, 'a.txt', 'b.txt'),
    },
  ];

  it.each(writes)('$name needs configuration.write', async ({ run }) => {
    const asked: ActionRequest[] = [];
    const ws = await open((request) => {
      asked.push(request);
      return false;
    });
    const denied = await refusal(() => run(ws));
    expect(denied).toBeInstanceOf(ActionDeniedError);
    expect((denied as ActionDeniedError).request).toEqual(TEMPLATES);
    expect(asked).toEqual([TEMPLATES]);
  });

  // The writes that name a card, on a project card.
  const onProjectCards: { name: string; run: (ws: Workspace) => unknown }[] = [
    { name: 'edit', run: (ws) => ws.templateCards.edit(PROJECT_CARD, 'x') },
    {
      name: 'addLabel',
      run: (ws) => ws.templateCards.addLabel(PROJECT_CARD, 'x'),
    },
    {
      name: 'move',
      run: (ws) => ws.templateCards.move(PROJECT_CARD, 'root'),
    },
    {
      name: 'addLink stored on a project card',
      run: (ws) =>
        ws.templateCards.addLink(PROJECT_CARD, TEMPLATE_CARD, 'causes'),
    },
    {
      name: 'editLink changed to be stored on a project card',
      run: (ws) =>
        ws.templateCards.editLink(TEMPLATE_CARD, link(PROJECT_CARD), {
          ...link(PROJECT_CARD),
          direction: 'inbound',
        }),
    },
    {
      name: 'add under a project card',
      run: (ws) =>
        ws.templateCards.add(
          'decision/cardTypes/decision',
          'decision/templates/decision',
          PROJECT_CARD,
        ),
    },
    {
      name: 'edit of a card that does not exist',
      run: (ws) => ws.templateCards.edit('decision_unknown', 'x'),
    },
  ];

  it.each(onProjectCards)(
    '$name is refused as not a template card',
    async ({ run }) => {
      const ws = await open(PERMIT_ALL);
      const before = await ws.cards.details(PROJECT_CARD);
      const error = await refusal(() => run(ws));
      expect(error).toBeInstanceOf(CardNotFoundError);
      expect((error as CardNotFoundError).details).toMatchObject({
        container: 'templates',
      });
      expect(await ws.cards.details(PROJECT_CARD)).toEqual(before);
    },
  );

  it('checks the container inside the write lock, as the cards are then', async () => {
    const ws = await open(PERMIT_ALL);
    const { keyRegistry, cardTree } = checkoutOf(ws);
    let release!: () => void;
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    const held = ws.atomic(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
          locked();
        }),
      'Hold the lock',
    );
    await holding;
    // Until the lock is free, the card looks like a project card.
    const ownerOf = vi
      .spyOn(keyRegistry, 'ownerOf')
      .mockImplementation(() => cardTree);
    const edit = refusal(() => ws.templateCards.edit(TEMPLATE_CARD, 'locked'));
    ownerOf.mockRestore();
    release();
    await held;

    expect(await edit).toBeUndefined();
    expect((await ws.cards.details(TEMPLATE_CARD)).content).toBe('locked');
  });

  it('an editor may not change a template card', async () => {
    const ws = await open(EDITOR);
    await expect(async () =>
      ws.templateCards.addLabel(TEMPLATE_CARD, 'editor'),
    ).rejects.toBeInstanceOf(ActionDeniedError);
    expect(
      (await ws.cards.details(TEMPLATE_CARD)).metadata?.labels ?? [],
    ).not.toContain('editor');
  });

  it('whoever may change configuration writes template cards with it', async () => {
    const ws = await open(CONFIGURATION);
    await expect(async () =>
      ws.cards.addLabel(PROJECT_CARD, 'configured'),
    ).rejects.toBeInstanceOf(ActionDeniedError);
    await ws.templateCards.addLabel(TEMPLATE_CARD, 'configured');
    await ws.templateCards.removeLabel(TEMPLATE_CARD, 'configured');
    const [added] = await ws.templateCards.add(
      'decision/cardTypes/decision',
      'decision/templates/decision',
      TEMPLATE_CARD,
    );
    await ws.templateCards.remove(added);
  });

  it('adds under an empty card key to the template root, as under none', async () => {
    const ws = await open(PERMIT_ALL);
    const template = 'decision/templates/decision';
    const [added] = await ws.templateCards.add(
      'decision/cardTypes/decision',
      template,
      '',
    );
    const [tree] = (await ws.templateCards.trees()).filter(
      (tree) => tree.name === template,
    );
    expect(tree.cards.map((card) => card.key)).toContain(added);
    await ws.templateCards.remove(added);
  });

  describe('cardsOf', () => {
    it.each([
      ['a template card', TEMPLATE_CARD, 'templateCards'],
      ['a project card', PROJECT_CARD, 'cards'],
      ['a card that does not exist', 'decision_unknown', 'cards'],
      ['no card', undefined, 'cards'],
    ] as const)('gives for %s ws.%s', async (_, key, facade) => {
      const ws = await open(PERMIT_ALL);
      expect(await ws.cardsOf(key)).toBe(ws[facade]);
    });

    it('needs project.read', async () => {
      const ws = await open(CONFIGURATION);
      expect(() => ws.cardsOf(TEMPLATE_CARD)).toThrow(ActionDeniedError);
    });
  });
});

describe('project card writes', () => {
  const LINK_TYPE = 'decision/linkTypes/test';
  const projectLink = (target: string) => ({ target, linkType: LINK_TYPE });

  // A fresh copy of the project, whose project card has a link to a card
  // that is gone and one to a template card.
  async function fresh(): Promise<string> {
    const copy = await mkdtemp(join(root, 'project-card-'));
    await copyDir(DECISION, copy);
    const index = join(copy, 'cardRoot', PROJECT_CARD, 'index.json');
    const metadata = JSON.parse(await readFile(index, 'utf-8'));
    metadata.links = [
      { linkType: LINK_TYPE, cardKey: 'decision_gone' },
      { linkType: LINK_TYPE, cardKey: TEMPLATE_CARD },
    ];
    await writeFile(index, JSON.stringify(metadata, null, 4));
    return copy;
  }

  // Writes that store nothing on a template card, though some refer to one.
  const writes: { name: string; run: (ws: Workspace) => unknown }[] = [
    {
      name: 'move to the project root',
      run: (ws) => ws.cards.move(PROJECT_CARD, 'root:project'),
    },
    {
      name: 'move into a template (refused by the domain)',
      run: (ws) =>
        ws.cards.move(PROJECT_CARD, 'root:decision/templates/decision'),
    },
    {
      name: 'addLink to an external item',
      run: (ws) => ws.cards.addLink(PROJECT_CARD, 'x:y', LINK_TYPE),
    },
    {
      name: 'addLink from an external item',
      run: (ws) => ws.cards.addLink('x:y', PROJECT_CARD, LINK_TYPE),
    },
    {
      name: 'addLink to a template card',
      run: (ws) => ws.cards.addLink(PROJECT_CARD, TEMPLATE_CARD, LINK_TYPE),
    },
    {
      name: 'removeLink of an external item',
      run: (ws) => ws.cards.removeLink(PROJECT_CARD, 'x:y', LINK_TYPE),
    },
    {
      name: 'removeLink to a template card',
      run: (ws) => ws.cards.removeLink(PROJECT_CARD, TEMPLATE_CARD, LINK_TYPE),
    },
    {
      name: 'removeLink to a card that is gone',
      run: (ws) =>
        ws.cards.removeLink(PROJECT_CARD, 'decision_gone', LINK_TYPE),
    },
    {
      name: 'editLink to an external item',
      run: (ws) =>
        ws.cards.editLink(
          PROJECT_CARD,
          projectLink(TEMPLATE_CARD),
          projectLink('x:y'),
        ),
    },
    {
      name: 'editLink of a link to a card that is gone',
      run: (ws) =>
        ws.cards.editLink(
          PROJECT_CARD,
          projectLink('decision_gone'),
          projectLink('x:z'),
        ),
    },
    {
      name: 'edit',
      run: (ws) => ws.cards.edit(PROJECT_CARD, 'edited'),
    },
    {
      name: 'create under a project card',
      run: (ws) =>
        ws.cards.create('decision/templates/simplepage', PROJECT_CARD),
    },
  ];

  it.each(writes)('$name needs only cards.write', async ({ run }) => {
    const asked: ActionRequest[] = [];
    const ws = await openTestWorkspace(await fresh(), {
      permits: (request) => {
        asked.push(request);
        return EDITOR(request);
      },
    });
    const error = await refusal(() => run(ws));
    expect(error).not.toBeInstanceOf(ActionDeniedError);
    expect(asked).toEqual([{ action: 'cards.write' }]);
  });

  it('an editor removes a link to a card that is gone', async () => {
    const ws = await openTestWorkspace(await fresh(), { permits: EDITOR });
    await ws.cards.removeLink(PROJECT_CARD, 'decision_gone', LINK_TYPE);
    const { links } = (await ws.cards.details(PROJECT_CARD)).metadata!;
    expect(links.map((l) => l.cardKey)).toEqual([TEMPLATE_CARD]);
  });
});

describe('a change listener', () => {
  it('gets no events once the permits stop allowing reading', async () => {
    let reading = true;
    const ws = await open((request) =>
      request.action === 'project.read' ? reading : EDITOR(request),
    );
    const events: unknown[] = [];
    const unsubscribe = ws.changes.subscribe((event) => events.push(event));
    try {
      await ws.cards.addLabel(PROJECT_CARD, 'heard');
      expect(events).toHaveLength(1);
      reading = false;
      await ws.cards.addLabel(PROJECT_CARD, 'unheard');
      expect(events).toHaveLength(1);
    } finally {
      unsubscribe();
    }
  });
});

describe("a write that runs the caller's logic program", () => {
  it('needs project.read too, as the program reads the project', async () => {
    const writer = await open(actions('cards.write'));
    const run = await (async () =>
      writer.cards.runAction(PROJECT_CARD, [
        'rankFirst(C) :- actionCard(C).',
      ]))().catch((error) => error);
    expect((run as ActionDeniedError).request).toEqual({
      action: 'project.read',
    });

    const configurer = await open(actions('configuration.write'));
    await configurer.resources.create('authz', 'skills', {} as never);
    const preview = await (async () =>
      configurer.resources.skillPreview('decision/skills/authz', {
        skillContent: 'x',
      }))().catch((error) => error);
    expect((preview as ActionDeniedError).request).toEqual({
      action: 'project.read',
    });

    const editor = await open(EDITOR);
    await expect(
      editor.cards.runAction(PROJECT_CARD, ['rankFirst(C) :- actionCard(C).']),
    ).resolves.toBeDefined();
  });
});

describe('configuration.write without project.read', () => {
  it('changes the configuration, and reads and writes no cards', async () => {
    const ws = await open(CONFIGURATION);
    await ws.resources.create('authz', 'calculations', {} as never);
    await ws.changes.apply({
      kind: 'edit',
      target: { prefix: 'decision', type: 'calculations', identifier: 'authz' },
      updateKey: { key: 'displayName' },
      operation: { name: 'change', target: '', to: 'Authz' },
    } as never);
    await expect(async () =>
      ws.cards.edit(PROJECT_CARD, 'x'),
    ).rejects.toBeInstanceOf(ActionDeniedError);
    await expect(async () =>
      ws.cards.details(PROJECT_CARD),
    ).rejects.toBeInstanceOf(ActionDeniedError);
  });
});

describe('a host calls operations in atomic and consistent', () => {
  it('checks each call a host makes in atomic and consistent', async () => {
    // A repository with autocommit, so a refused atomic write rolls back.
    const built = await buildProject({
      git: true,
      cards: [{ title: 'Alpha' }],
    });
    try {
      const ws = await openTestWorkspace(built.path, {
        permits: EDITOR,
        autocommit: true,
      });
      const [card] = built.keys;
      await expect(async () =>
        ws.atomic(async () => {
          await ws.cards.addLabel(card, 'atomic');
          await ws.settings.update({ description: 'atomic' });
        }, 'Atomic'),
      ).rejects.toBeInstanceOf(ActionDeniedError);
      await ws.cards.addLabel(card, 'kept');
      const { labels } = (await ws.cards.details(card)).metadata ?? {};
      expect(labels).toContain('kept');
      expect(labels).not.toContain('atomic');
    } finally {
      await built.cleanup();
    }

    const reader = await open(PERMIT_READ);
    await expect(async () =>
      reader.consistent(() => reader.cards.addLabel(PROJECT_CARD, 'x')),
    ).rejects.toBeInstanceOf(ActionDeniedError);
  });
});

describe('every decorated call is checked, nested ones included', () => {
  it('checks what an allowed operation calls', async () => {
    class Facade {
      constructor(private readonly permits: Permits) {}

      @requires('configuration.write')
      public async outer(): Promise<string> {
        return this.inner();
      }

      @requires('cards.write')
      public async inner(): Promise<string> {
        return 'inner';
      }
    }
    const asked: ActionRequest[] = [];
    const facade = new Facade((request) => {
      asked.push(request);
      return request.action === 'configuration.write';
    });
    await expect(facade.outer()).rejects.toBeInstanceOf(ActionDeniedError);
    expect(asked).toEqual([
      { action: 'configuration.write' },
      { action: 'cards.write' },
    ]);
  });

  it("checks what a change listener does, even through the writer's handle", async () => {
    const ws = await open(EDITOR);
    const refused = new Promise<unknown>((resolve) => {
      const unsubscribe = ws.changes.subscribe(() => {
        unsubscribe();
        resolve(refusal(() => ws.settings.update({ description: 'x' })));
      });
    });
    await ws.cards.addLabel(PROJECT_CARD, 'listened');
    expect(await refused).toBeInstanceOf(ActionDeniedError);
  });
});

describe('the directory', () => {
  it('opens system handles that may only read', async () => {
    const { directory } = await localFolder(root);
    const ws = await directory.openAsSystem('decision');
    await expect(ws.cards.details(PROJECT_CARD)).resolves.toBeDefined();
    await expect(async () =>
      ws.cards.addLabel(PROJECT_CARD, 'system'),
    ).rejects.toBeInstanceOf(ActionDeniedError);
  });

  it('creates, clones and renames projects only when permitted', async () => {
    const { directory } = await localFolder(root);
    {
      await expect(
        directory.create(
          { name: 'New', prefix: 'newp', skipDefaultHub: true },
          SYSTEM_ACTOR,
          actions('project.read', 'cards.write', 'configuration.write'),
        ),
      ).rejects.toBeInstanceOf(ActionDeniedError);
      await expect(
        directory.clone('file:///nowhere', PERMIT_READ),
      ).rejects.toBeInstanceOf(ActionDeniedError);
      await expect(
        directory.rename('decision', 'renamed', SYSTEM_ACTOR, EDITOR),
      ).rejects.toBeInstanceOf(ActionDeniedError);
      expect(
        (await directory.list(() => PERMIT_ALL)).map((p) => p.prefix),
      ).toEqual(['decision']);
    }
  });

  it("renameProject checks the handle's own permits", async () => {
    const ws = await open(EDITOR);
    await expect(renameProject(ws, 'renamed')).rejects.toBeInstanceOf(
      ActionDeniedError,
    );
    expect((await open(PERMIT_READ)).settings.prefix).toBe('decision');
  });

  it('opens a project only for a caller who may do something in it', async () => {
    const { directory } = await localFolder(root);
    await expect(
      directory.open('decision', SYSTEM_ACTOR, () => false),
    ).rejects.toBeInstanceOf(ProjectNotFoundError);
    await expect(
      directory.open('decision', SYSTEM_ACTOR, actions('cards.write')),
    ).resolves.toBeDefined();
    await expect(
      directory.open('decision', SYSTEM_ACTOR, EDITOR),
    ).resolves.toBeDefined();
  });

  it('createProject checks too', async () => {
    await expect(
      createProject(
        join(root, 'standalone'),
        { name: 'New', prefix: 'newp', skipDefaultHub: true },
        SYSTEM_ACTOR,
        PERMIT_READ,
      ),
    ).rejects.toBeInstanceOf(ActionDeniedError);
  });
});
