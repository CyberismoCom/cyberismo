// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { join } from 'node:path';

import type { ResourceFolderType } from '@cyberismo/model';

/**
 * The project's configuration file, relative to the project, with '/'
 * between folders, as the tree of a commit names it.
 */
export const CONFIGURATION_FILE = '.cards/local/cardsConfig.json';

/**
 * Handles paths for a project.
 */
export class ProjectPaths {
  private pathMap: Map<ResourceFolderType, string>;

  constructor(private path: string) {
    this.pathMap = new Map([
      ['calculations', this.calculationProjectFolder],
      ['cardTypes', this.cardTypesFolder],
      ['fieldTypes', this.fieldTypesFolder],
      ['graphModels', this.graphModelsFolder],
      ['graphViews', this.graphViewsFolder],
      ['linkTypes', this.linkTypesFolder],
      ['modules', this.modulesFolder],
      ['reports', this.reportsFolder],
      ['skills', this.skillsFolder],
      ['templates', this.templatesFolder],
      ['workflows', this.workflowsFolder],
    ]);
  }

  public get calculationCardsFolder(): string {
    return join(this.calculationFolder, 'cards');
  }

  public get calculationFolder(): string {
    return join(this.path, '.calc');
  }

  public get calculationProjectFolder(): string {
    return join(this.resourcesFolder, 'calculations');
  }

  public get calculationResourcesFolder(): string {
    return join(this.calculationFolder, 'resources');
  }

  public get cardRootFolder(): string {
    return join(this.path, 'cardRoot');
  }

  public get cardTypesFolder(): string {
    return join(this.resourcesFolder, 'cardTypes');
  }

  public get configurationFile(): string {
    return join(this.resourcesFolder, 'cardsConfig.json');
  }

  public get configurationChangesLog(): string {
    return join(this.migrationLogFolder, 'current', 'migrationLog.jsonl');
  }

  public get fieldTypesFolder(): string {
    return join(this.resourcesFolder, 'fieldTypes');
  }

  public get graphModelsFolder(): string {
    return join(this.resourcesFolder, 'graphModels');
  }

  public get graphViewsFolder(): string {
    return join(this.resourcesFolder, 'graphViews');
  }

  public get internalRootFolder(): string {
    return join(this.path, '.cards');
  }

  public get linkTypesFolder(): string {
    return join(this.resourcesFolder, 'linkTypes');
  }

  public get logPath(): string {
    return join(this.path, '.logs', 'cyberismo_data-handler.log');
  }

  public get migrationLogFolder(): string {
    return join(this.resourcesFolder, 'migrations');
  }

  public get modulesFolder(): string {
    return join(this.internalRootFolder, 'modules');
  }

  public moduleConfigurationFile(modulePrefix: string): string {
    return join(this.modulesFolder, modulePrefix, 'cardsConfig.json');
  }

  public moduleResourcePath(
    modulePrefix: string,
    resourceType: ResourceFolderType,
  ) {
    const moduleRoot = join(this.modulesFolder, modulePrefix);
    return join(moduleRoot, resourceType);
  }

  public get resourcesFolder(): string {
    return join(this.internalRootFolder, 'local');
  }

  public get reportsFolder(): string {
    return join(this.resourcesFolder, 'reports');
  }

  public get skillsFolder(): string {
    return join(this.resourcesFolder, 'skills');
  }

  /**
   * Return path to a resource type folder.
   * @param resourceType Type of resource
   * @returns path to a resources folder (e.g. '.cards/local/cardTypes')
   */
  public resourcePath(resourceType: ResourceFolderType): string {
    const resourcePath = this.pathMap.get(resourceType);
    if (!resourcePath) {
      throw new Error(`unknown resourceType: ${resourceType}`);
    }
    return resourcePath;
  }

  public get tempCardFolder(): string {
    return join(this.tempFolder, 'cards');
  }

  public get tempFolder(): string {
    return join(this.path, '.temp');
  }

  public get templatesFolder(): string {
    return join(this.resourcesFolder, 'templates');
  }

  public get workflowsFolder(): string {
    return join(this.resourcesFolder, 'workflows');
  }
}
