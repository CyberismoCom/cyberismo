// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  Card,
  ResourceFolderType,
  ResourceType,
} from './project-interfaces.js';
import type {
  Calculation,
  CardType,
  FieldType,
  GraphModel,
  GraphView,
  LinkType,
  Report,
  Skill,
  TemplateConfiguration,
  Workflow,
} from './resource-interfaces.js';

// A module of the project as the resource tree names it.
export interface ResourceTreeModule {
  name: string;
  cardKeyPrefix: string;
}

// What every node has: children and read-only only where they apply.
interface TreeNodeBase {
  id: string;
  name: string;
  children?: ResourceTreeNode[];
  readOnly?: boolean;
}

// The project itself: its name, prefix and modules.
export interface GeneralTreeNode extends TreeNodeBase {
  type: 'general';
  name: 'project';
  data: { name: string; cardKeyPrefix: string; modules: ResourceTreeModule[] };
  readOnly: false;
}

// The resources of one type.
export interface ResourceGroupTreeNode extends TreeNodeBase {
  type: 'resourceGroup';
  name: ResourceFolderType;
  children: ModuleTreeNode[];
}

// The resources of one type that the project ('project') or a module holds.
export interface ModuleTreeNode extends TreeNodeBase {
  type: 'module';
  name: string;
  prefix?: string;
  children: ResourceTreeNode[];
  readOnly: boolean;
}

// One resource of `T`; a folder resource has its files, a template its cards.
export interface ResourceTreeNodeOf<
  T extends ResourceType,
  D,
> extends TreeNodeBase {
  type: T;
  name: string;
  data: D;
  children?: ResourceTreeNode[];
  readOnly: boolean;
}

export type CalculationTreeNode = ResourceTreeNodeOf<
  'calculations',
  Calculation
>;
export type CardTypeTreeNode = ResourceTreeNodeOf<'cardTypes', CardType>;
export type FieldTypeTreeNode = ResourceTreeNodeOf<'fieldTypes', FieldType>;
export type GraphModelTreeNode = ResourceTreeNodeOf<'graphModels', GraphModel>;
export type GraphViewTreeNode = ResourceTreeNodeOf<'graphViews', GraphView>;
export type LinkTypeTreeNode = ResourceTreeNodeOf<'linkTypes', LinkType>;
export type ReportTreeNode = ResourceTreeNodeOf<'reports', Report>;
export type SkillTreeNode = ResourceTreeNodeOf<'skills', Skill>;
export type TemplateTreeNode = ResourceTreeNodeOf<
  'templates',
  TemplateConfiguration
>;
export type WorkflowTreeNode = ResourceTreeNodeOf<'workflows', Workflow>;

// A resource of any type.
export type ResourceItemTreeNode =
  | CalculationTreeNode
  | CardTypeTreeNode
  | FieldTypeTreeNode
  | GraphModelTreeNode
  | GraphViewTreeNode
  | LinkTypeTreeNode
  | ReportTreeNode
  | SkillTreeNode
  | TemplateTreeNode
  | WorkflowTreeNode;

// A file of a folder resource, with its content as text.
export interface FileTreeNode extends TreeNodeBase {
  type: 'file';
  name: string;
  resourceName: string;
  fileName: string;
  displayName: string;
  data: { content: string };
  readOnly: boolean;
}

// A template card, its children in rank order.
export interface CardTreeNode extends TreeNodeBase {
  type: 'card';
  name: string;
  data: Card;
  children: CardTreeNode[];
  readOnly: boolean;
}

// A node of the resource tree: the project's resources, grouped by type and
// by the module that holds them. A module's resources are read-only.
export type ResourceTreeNode =
  | GeneralTreeNode
  | ResourceGroupTreeNode
  | ModuleTreeNode
  | ResourceItemTreeNode
  | FileTreeNode
  | CardTreeNode;
