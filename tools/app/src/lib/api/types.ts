// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Project, FieldTypes } from '../definitions';
import type {
  CalculationTreeNode,
  CardTreeNode,
  CardType,
  CardTypeTreeNode,
  LinkType,
  FieldTypeTreeNode,
  FileTreeNode,
  GeneralTreeNode,
  GraphModelTreeNode,
  GraphViewTreeNode,
  LinkTypeTreeNode,
  ModuleTreeNode,
  ReportTreeNode,
  ResourceGroupTreeNode,
  ResourceItemTreeNode,
  ResourceTreeNode,
  SkillTreeNode,
  TemplateConfiguration,
  TemplateTreeNode,
  WorkflowTreeNode,
  Card,
  CardAttachment,
  ProjectModuleInfo,
  QueryResult,
  RenderedCardContent,
  RenderedParts,
} from '@cyberismo/model';
import type { SWRResponse } from 'swr';
import { RESOURCES } from '@/lib/constants';

/** The card query result joined with its rendered content and stored source. */
export type CardView = QueryResult<'card'> & {
  adocContent: string;
  /** The parts the server sent with `adocContent`, by id. */
  parts: RenderedParts;
  rawContent: string;
  attachments: CardAttachment[];
};

export type LogicProgramResponse = {
  logicProgram: string;
};

export type ValidateResourceResponse = {
  errors: string[];
};

export type User = {
  id: string;
  email: string;
  name: string;
  role: string;
};

export type ExternalItem = {
  key: string;
  title: string;
};

export type Connector = {
  name: string;
  displayName: string;
  items: ExternalItem[];
};

export type WorkflowGraphResponse = {
  svg: string;
};

export type Resources = {
  project: Project;
  card: QueryResult<'card'>;
  cardContent: RenderedCardContent;
  cardSource: Card;
  connectors: Connector[];
  fieldTypes: FieldTypes;
  cardType: CardType;
  templates: TemplateConfiguration[];
  linkTypes: LinkType[];
  tree: QueryResult<'tree'>[];
  labels: string[];
  resourceTree: AnyNode[];
  logicPrograms: LogicProgramResponse;
  validateResource: ValidateResourceResponse;
  general: GeneralSettings;
  user: User;
  workflowGraph: WorkflowGraphResponse;
};

export type ResourceName = keyof Resources;

export type AdditionalState = {
  isUpdating: boolean;
};

export type AdditionalProperties = {
  /** `error` when there is nothing to show in its place; see loadError. */
  loadError: SWRResponse['error'];
  callUpdate: <T>(fn: () => Promise<T>, key2?: string) => Promise<T>;
  isUpdating: (key2?: string) => boolean;
};

export type SwrResult<T extends ResourceName, InitialData = null> = {
  [key in T]: Resources[T] | InitialData;
} & Omit<SWRResponse<Resources[T]>, 'data'> &
  AdditionalProperties;

// An installed module; `name` is the display name, `parents` are key prefixes.
export type ProjectModule = ProjectModuleInfo & { cardKeyPrefix: string };

export interface GeneralSettings {
  name: string;
  cardKeyPrefix: string;
  description: string;
  category: string;
  modules: ProjectModule[];
  gitRemoteUrl: string | null;
}

export type ProjectSettingsUpdate = Partial<
  Pick<GeneralSettings, 'name' | 'description' | 'category'>
> & { gitRemoteUrl?: string };

export interface HubModule {
  name: string;
  displayName?: string;
  location: string;
  imported: boolean;
}

export interface Hub {
  location: string;
  displayName?: string;
  description?: string;
  modules: HubModule[];
}

// A hub that could not be read while fetching. Reachable hubs are still
// refreshed, so this reports rather than fails.
export interface UnreachableHub {
  location: string;
  message: string;
}

export interface HubFetchResult {
  message: string;
  unreachable?: UnreachableHub[];
}

// The resource tree's nodes, as the data handler builds them.
export type FileNode = FileTreeNode;
export type AnyNode = ResourceTreeNode;

export type NodeKey = AnyNode['type'];
// map key to node type
export type NodeTypeMap = {
  calculations: CalculationTreeNode;
  card: CardTreeNode;
  cardTypes: CardTypeTreeNode;
  fieldTypes: FieldTypeTreeNode;
  file: FileTreeNode;
  general: GeneralTreeNode;
  graphModels: GraphModelTreeNode;
  graphViews: GraphViewTreeNode;
  linkTypes: LinkTypeTreeNode;
  module: ModuleTreeNode;
  reports: ReportTreeNode;
  resourceGroup: ResourceGroupTreeNode;
  skills: SkillTreeNode;
  templates: TemplateTreeNode;
  workflows: WorkflowTreeNode;
};

export type GenericNode<T extends NodeKey> = NodeTypeMap[T];

export type ResourceNode = ResourceItemTreeNode;
export type NodeType = AnyNode['type'];

// Type guard helpers for working with ResourceNode
export const isResourceOfType = <T extends ResourceNode['type']>(
  node: AnyNode,
  type: T,
): node is Extract<AnyNode, { type: T }> => {
  return node.type === type;
};

/**
 * Checks if a node is a resource node.
 * @param node - The node to check.
 * @returns True if the node is a resource node, false otherwise.
 */
export const isResourceNode = (node: AnyNode): node is ResourceNode => {
  return (RESOURCES as readonly string[]).includes(node.type);
};
