// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ActorRef,
  AnyResourceContent,
  CreateParamsByType,
  ResourceContent,
  ResourceName,
  ResourceTreeNode,
  ResourceType,
  SkillLookupResult,
  SkillSummary,
} from '@cyberismo/model';
import { findCard } from '../domain/cards/index.js';
import { Validate } from '../domain/validation/index.js';
import type { Checkout } from '../state/checkout/checkout.js';
import type { ResourceMap } from '../state/resources/resource-cache.js';
import type { ResourcesFrom } from '../state/resources/resources-from.js';
import {
  createSubject,
  removeSubject,
  resourceTree,
  setFieldVisibility,
  type FieldVisibility,
} from '../domain/resources/index.js';
import { DHValidationError } from '../shared/exceptions/index.js';
import {
  getSkill,
  listSkills,
  renderSkillTemplates,
} from '../domain/queries/index.js';
import { runWithDefaultCommitMessage } from '../infra/tx/commit-context.js';
import { resourceName } from '../shared/utils/resource-utils.js';
import { read, write } from '../infra/tx/rw-lock.js';
import type { CommitIdentity } from '../infra/tx/tx-record.js';
import type { Changes } from './changes.js';
import type { ContextOption } from './queries.js';
import { requires, type Permits } from './authorization.js';

// Changing a resource of a type needs changing the configuration of that type.
const changingType = (_: string, type: string) => type;

/**
 * Resources of one handle. Writes go through the handle's changes. Holds no
 * state of its own.
 */
export class Resources {
  private readonly resourceFunctions: Record<
    string,
    (from?: ResourcesFrom) => string[]
  > = {
    calculations: (from) => this.resourceNames('calculations', from),
    cardTypes: (from) => this.resourceNames('cardTypes', from),
    fieldTypes: (from) => this.resourceNames('fieldTypes', from),
    graphModels: (from) => this.resourceNames('graphModels', from),
    graphViews: (from) => this.resourceNames('graphViews', from),
    linkTypes: (from) => this.resourceNames('linkTypes', from),
    reports: (from) => this.resourceNames('reports', from),
    skills: (from) => this.resourceNames('skills', from),
    templates: (from) => this.resourceNames('templates', from),
    workflows: (from) => this.resourceNames('workflows', from),
  };

  /** @internal */
  constructor(
    private readonly checkout: Checkout,
    private readonly changes: Changes,
    public readonly actor: ActorRef,
    public readonly identity: CommitIdentity | undefined,
    private readonly permits: Permits,
  ) {}

  /**
   * Creates a resource of `type`; `name` is its identifier or its full
   * resource name. Sugar for a 'create' change.
   * @throws if `name` names a resource of another type.
   */
  @requires('configuration.write', changingType)
  public async create<T extends keyof CreateParamsByType>(
    name: string,
    type: T,
    params: CreateParamsByType[T],
  ): Promise<void> {
    const target = this.qualify(name, type);
    await runWithDefaultCommitMessage(createSubject(type, name), () =>
      this.changes.apply({ kind: 'create', target, params }),
    );
  }

  /**
   * Deletes a resource of `type`, with its cascade; `name` is its identifier
   * in this project or its full resource name.
   * @throws if `name` names a resource of another type.
   */
  @requires('configuration.write', changingType)
  @write((name, type) => removeSubject(type, name))
  public async remove(name: string, type: ResourceType): Promise<void> {
    const target = this.qualify(name, type);
    await this.changes.apply({ kind: 'delete', target });
  }

  /**
   * Puts a custom field of a card type in a visibility group, optionally at
   * a position among the group's fields. A field already in the group is
   * only moved to the position.
   * @param cardTypeName The card type: its identifier in this project, or
   *   its full name.
   * @param fieldName Name of the custom field.
   * @param group 'always' or 'optional' visible, or 'hidden' (in neither).
   * @param index Position in the group; 0 is first. Last when the field
   *   comes from another group without one. Ignored for 'hidden'.
   * @throws ResourceNotFoundError if the card type, or the field in it, does
   *   not exist.
   */
  @requires({ action: 'configuration.write', resourceType: 'cardTypes' })
  @write((cardTypeName) => `Update field visibility for ${cardTypeName}`)
  public async setFieldVisibility(
    cardTypeName: string,
    fieldName: string,
    group: FieldVisibility,
    index?: number,
  ): Promise<void> {
    await setFieldVisibility(
      this.checkout,
      cardTypeName,
      fieldName,
      group,
      index,
    );
  }

  /**
   * The resource's validation issues, one message each; none when it is
   * valid.
   * @param name Full resource name.
   */
  @requires('project.read')
  @read
  public async validate(name: string): Promise<string[]> {
    const errors = await Validate.getInstance().validateResource(
      resourceName(name, true),
      this.checkout,
    );
    return errors
      .split('\n\n')
      .map((error) => error.trim())
      .filter((error) => error !== '');
  }

  /**
   * A copy of the resource's content.
   * @throws if `resourceType` is given and the resource is of another type.
   */
  public async show(name: string): Promise<AnyResourceContent>;
  public async show<T extends ResourceType>(
    name: string,
    resourceType: T,
  ): Promise<ResourceContent<T>>;
  @requires('project.read')
  @read
  public async show(
    name: string,
    resourceType?: ResourceType,
  ): Promise<AnyResourceContent> {
    const type = this.checkout.resources.extractType(name);
    if (resourceType !== undefined && resourceType !== type) {
      throw new Error(
        `While fetching '${name}': Expected type '${resourceType}', but got '${type}' instead`,
      );
    }
    return structuredClone(this.checkout.resources.byType(name, type).show());
  }

  /**
   * The names of the resources of `type`: the project's own first, then the
   * modules', each in name order.
   * @throws DHValidationError if `type` is no resource type.
   */
  @requires('project.read')
  @read
  public async list(type: string): Promise<string[]> {
    if (!Object.hasOwn(this.resourceFunctions, type)) {
      throw new DHValidationError(
        `Unknown resource type '${type}'. Must be one of: ${Object.keys(this.resourceFunctions).join(', ')}`,
      );
    }
    return this.resourceFunctions[type]();
  }

  /**
   * The project's resources as a tree: the project with its modules, then
   * per resource type the project's resources and each module's, folder
   * resources with their files and templates with their cards in rank order.
   * A module's resources and cards are read-only.
   */
  @requires('project.read')
  @read
  public async tree(): Promise<ResourceTreeNode[]> {
    return resourceTree(this.checkout);
  }

  /** Where the resource is used: card keys first, then resource names. */
  @requires('project.read')
  @read
  public async usage(name: string): Promise<string[]> {
    const type = this.checkout.resources.extractType(name);
    const usage = await this.checkout.resources.byType(name, type).usage();
    return [...usage];
  }

  /**
   * Copies of the contents of every readable resource of `type`: the
   * project's own first, then the modules', each in name order.
   */
  @requires('project.read')
  @read
  public async contents<T extends ResourceType>(
    type: T,
  ): Promise<ResourceContent<T>[]> {
    const contents = this.checkout.resources
      .resourceTypes(type)
      .map((resource) => resource.show() as ResourceContent<T>)
      // A resource whose file could not be read shows no name.
      .filter((content) => content.name);
    return structuredClone(contents);
  }

  /** The skills the project's logic programs enable, as copies. */
  @requires('project.read')
  @read
  public async skills(
    options: { cardKey?: string; category?: string } & ContextOption = {},
  ): Promise<SkillSummary[]> {
    const { context = 'localApp', ...filter } = options;
    return structuredClone(await listSkills(this.checkout, filter, context));
  }

  /** An enabled skill with its rendered instructions, as a copy. */
  @requires('project.read')
  @read
  public async skill(
    name: string,
    options: { cardKey?: string } & ContextOption = {},
  ): Promise<SkillLookupResult> {
    const { context = 'localApp', ...lookup } = options;
    return structuredClone(
      await getSkill(this.checkout, name, lookup, context),
    );
  }

  /**
   * A skill's rendered instructions, enabled or not; skillContent/skillQuery render unsaved content.
   * It previews a change to a skill, so it needs what changing skills does.
   */
  @requires({ action: 'configuration.write', resourceType: 'skills' })
  @read
  public async skillPreview(
    name: string,
    options: {
      cardKey?: string;
      skillContent?: string;
      skillQuery?: string;
    } & ContextOption = {},
  ): Promise<string> {
    const { context = 'localApp', ...preview } = options;
    const skill = this.checkout.resources.byType(name, 'skills').show();

    if (preview.cardKey) {
      findCard(this.checkout, preview.cardKey);
    }

    return renderSkillTemplates(this.checkout, skill.content, preview, context);
  }

  // The full name of the resource of `type` that `name` (an identifier in
  // this project, or a full name) names.
  private qualify(name: string, type: ResourceType): ResourceName {
    const target = resourceName(name);
    if (target.type === '') {
      target.prefix = this.checkout.projectPrefix;
      target.type = type;
    }
    if (target.type !== type) {
      throw new DHValidationError(
        `Resource '${name}' is not of type '${type}'`,
      );
    }
    return target;
  }

  // Fetch resource names as a list
  private resourceNames<T extends keyof ResourceMap>(
    resourceType: T,
    from?: ResourcesFrom,
  ): string[] {
    return this.checkout.resources
      .resourceTypes(resourceType, from)
      .map((item) => item.data?.name || '');
  }
}
