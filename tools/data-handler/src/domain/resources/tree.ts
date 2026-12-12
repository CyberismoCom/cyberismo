// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  AnyResourceContent,
  CardTreeNode,
  CardWithChildrenCards,
  FileTreeNode,
  ModuleTreeNode,
  ResourceItemTreeNode,
  ResourceTreeModule,
  ResourceTreeNode,
  ResourceType,
} from '@cyberismo/model';
import type { Checkout } from '../../state/checkout/checkout.js';
import { templateCardTrees } from '../cards/index.js';
import { moduleInfos } from '../modules/index.js';
import {
  isResourceFolderType,
  resourceName,
} from '../../shared/utils/resource-utils.js';
import { moduleNameFromCardKey } from '../../shared/utils/card-utils.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';

const logger = getChildLogger({ module: 'resourceTree' });

// The resource types in the order the tree lists them.
const RESOURCE_TYPES: ResourceType[] = [
  'calculations',
  'cardTypes',
  'fieldTypes',
  'graphModels',
  'graphViews',
  'linkTypes',
  'reports',
  'skills',
  'templates',
  'workflows',
];

// The installed modules, named as their configuration names them. A module
// whose configuration cannot be read goes by its installed name, so that
// one broken module does not take the tree down. The inventory leaves out a
// module without a readable configuration, and refuses an invalid one, so
// the installed module folders are listed too.
async function treeModules(checkout: Checkout): Promise<ResourceTreeModule[]> {
  let listed: string[] = [];
  try {
    listed = (await moduleInfos(checkout)).map(({ name }) => name);
  } catch (error) {
    logger.warn({ error }, 'Cannot list the modules for the resource tree');
  }
  const installed = checkout
    .allModulePrefixes()
    .filter((name) => name !== checkout.projectPrefix);
  const names = [...new Set([...listed, ...installed])].sort();
  return Promise.all(
    names.map(async (name) => {
      try {
        const module = await checkout.module(name);
        if (module) {
          return { name: module.name, cardKeyPrefix: module.cardKeyPrefix };
        }
      } catch (error) {
        logger.warn({ error, module: name }, 'Cannot read module');
      }
      return { name, cardKeyPrefix: name };
    }),
  );
}

// Template cards in rank order, then by key; their children too.
function byRank(cards: CardWithChildrenCards[]): CardWithChildrenCards[] {
  return [...cards].sort((a, b) => {
    const rankA = a.metadata?.rank ?? '';
    const rankB = b.metadata?.rank ?? '';
    return rankA === rankB
      ? a.key.localeCompare(b.key)
      : rankA.localeCompare(rankB);
  });
}

function cardNode(
  card: CardWithChildrenCards,
  prefix: string,
  projectPrefix: string,
): CardTreeNode {
  const { childrenCards, ...data } = card;
  return {
    id: card.key,
    type: 'card',
    name: `${prefix}/cards/${card.key}`,
    data,
    children: byRank(childrenCards ?? []).map((child) =>
      cardNode(child, prefix, projectPrefix),
    ),
    readOnly: moduleNameFromCardKey(card.key) !== projectPrefix,
  };
}

// The files of a folder resource, as text.
function fileNodes(
  type: ResourceType,
  name: string,
  data: AnyResourceContent,
  readOnly: boolean,
): FileTreeNode[] {
  if (!('content' in data)) return [];
  return Object.entries(data.content ?? {}).map(([fileName, content]) => ({
    id: `${type}-${name}-${fileName}`,
    type: 'file',
    name: `${name}/${fileName}`,
    resourceName: name,
    fileName,
    displayName: fileName,
    data: {
      content:
        typeof content === 'string'
          ? content
          : JSON.stringify(content, null, 2),
    },
    readOnly,
  }));
}

function resourceNode(
  checkout: Checkout,
  type: ResourceType,
  name: string,
  templateCards: Map<string, CardWithChildrenCards[]>,
): ResourceItemTreeNode {
  const data = structuredClone(
    checkout.resources.byType(name, type).show(),
  ) as AnyResourceContent;
  const { prefix } = resourceName(name);
  const readOnly = prefix !== checkout.projectPrefix;
  // The resource of `type` shows content of that type.
  const node = {
    id: `${type}-${name}`,
    type,
    name,
    data,
    readOnly,
  } as ResourceItemTreeNode;
  if (type === 'templates') {
    // An empty template has no children, so that it takes dropped cards.
    node.children = byRank(templateCards.get(name) ?? []).map((card) =>
      cardNode(card, prefix, checkout.projectPrefix),
    );
  } else if (isResourceFolderType(type)) {
    node.children = fileNodes(type, name, data, readOnly);
  }
  return node;
}

// By display name, or by identifier when there is none.
function byDisplayName(a: ResourceItemTreeNode, b: ResourceItemTreeNode) {
  const label = (node: ResourceItemTreeNode) =>
    node.data.displayName || resourceName(node.name).identifier;
  return label(a).localeCompare(label(b));
}

/**
 * The project's resources as a tree: the project with its modules first, then
 * per resource type a group holding the project's resources and those of each
 * module, by display name. Folder resources have their files as children,
 * templates their cards in rank order. A module's resources and cards are
 * read-only.
 */
export async function resourceTree(
  checkout: Checkout,
): Promise<ResourceTreeNode[]> {
  const projectPrefix = checkout.projectPrefix;
  const modules = await treeModules(checkout);
  const templateCards = new Map(
    (await templateCardTrees(checkout)).map(({ name, cards }) => [name, cards]),
  );

  const tree: ResourceTreeNode[] = [
    {
      id: 'general-project',
      type: 'general',
      name: 'project',
      data: {
        name: checkout.projectName,
        cardKeyPrefix: projectPrefix,
        modules,
      },
      readOnly: false,
    },
  ];

  for (const type of RESOURCE_TYPES) {
    const byPrefix = new Map<string, ResourceItemTreeNode[]>();
    const names = checkout.resources
      .resourceTypes(type)
      .map((item) => item.data?.name || '')
      .sort();
    for (const name of names) {
      const { prefix } = resourceName(name);
      const nodes = byPrefix.get(prefix) ?? [];
      nodes.push(resourceNode(checkout, type, name, templateCards));
      byPrefix.set(prefix, nodes);
    }

    const project = byPrefix.get(projectPrefix);
    byPrefix.delete(projectPrefix);
    const groups: ModuleTreeNode[] = [];
    if (project) {
      groups.push({
        id: `${type}-project`,
        type: 'module',
        name: 'project',
        children: project.sort(byDisplayName),
        readOnly: false,
      });
    }
    groups.push(
      ...[...byPrefix]
        .map(([prefix, nodes]) => ({
          id: `${type}-module-${prefix}`,
          type: 'module' as const,
          name:
            modules.find((module) => module.cardKeyPrefix === prefix)?.name ||
            prefix,
          prefix,
          children: nodes.sort(byDisplayName),
          readOnly: true,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    );

    if (groups.length > 0) {
      tree.push({
        id: type,
        type: 'resourceGroup',
        name: type,
        children: groups,
      });
    }
  }
  return tree;
}
