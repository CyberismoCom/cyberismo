// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// node
import { join, sep } from 'node:path';

import type { Checkout } from '../../state/checkout/checkout.js';
import type { ResourceMap } from '../../state/resources/resource-cache.js';
import type { WorkflowTransition, ResourceName } from '@cyberismo/model';
import { stripExtension } from './file-utils.js';
import { DHValidationError } from '../exceptions/index.js';

/** The new-card transition: fromState is [''] or empty. */
export function isInitialTransition(transition: WorkflowTransition): boolean {
  return transition.fromState.includes('') || transition.fromState.length === 0;
}

// Indexes of resource name parts
const PREFIX_INDEX = 0;
const TYPE_INDEX = 1;
const IDENTIFIER_INDEX = 2;
// Valid resource name has three parts
const RESOURCE_NAME_PARTS = 3;
const RESOURCE_FOLDER_TYPES = [
  'calculations',
  'graphModels',
  'graphViews',
  'reports',
  'skills',
  'templates',
];

export function isResourceFolderType(type: string): boolean {
  return RESOURCE_FOLDER_TYPES.includes(type);
}

/** Whether a resource of the type exists; a malformed name does not. */
export function resourceExists(
  checkout: Checkout,
  name: string,
  type: string,
): boolean {
  const parts = name.split('/');
  return (
    parts.length === RESOURCE_NAME_PARTS &&
    parts.every(Boolean) &&
    parts[TYPE_INDEX] === type &&
    checkout.resources.exists(name)
  );
}

/** The resource `name` of `type`, or undefined when the project lacks it. */
export function resourceOf<
  T extends 'cardTypes' | 'fieldTypes' | 'linkTypes' | 'workflows',
>(
  checkout: Checkout,
  name: string,
  type: T,
): ReturnType<ResourceMap[T]['show']> | undefined {
  return resourceExists(checkout, name, type)
    ? (checkout.resources.byType(name, type).show() as ReturnType<
        ResourceMap[T]['show']
      >)
    : undefined;
}

// Checks if name is valid (3 parts, separated by '/').
export function isResourceName(name: string): boolean {
  const partsCount = name.split('/').length;
  return partsCount === RESOURCE_NAME_PARTS;
}

/**
 * Returns resource name parts (project prefix, type in plural, name of the resource).
 * The identifier is kept whole: 'a/b/c.d' has identifier 'c.d'.
 * @param resourceName Name of the resource (e.g. <prefix>/<type>/<name>)
 * @param strict If true, does not allow names without 'prefix' and 'type'.
 * @throws DHValidationError if 'resourceName' is not valid resource name.
 * @returns resource name parts: project or module prefix, resource type (plural) and actual name of the resource.
 * @todo: In the future, switch the default value of 'strict' to true. Only in certain cases should we accept names with just 'identifier'.
 */
export function resourceName(
  resourceName: string,
  strict: boolean = false,
): ResourceName {
  if (resourceName === '') {
    throw new DHValidationError(
      'Must define resource name to query its details',
    );
  }
  const parts = resourceName.split('/');
  // just resource identifier - type and prefix are unknown
  if (parts.length === 1 && !strict) {
    return {
      prefix: '',
      type: '',
      identifier: resourceName,
    };
  }
  if (
    parts.length !== RESOURCE_NAME_PARTS ||
    parts.some((part) => part === '')
  ) {
    throw new DHValidationError(
      `Name '${resourceName}' is not valid resource name`,
    );
  }
  return {
    prefix: parts[PREFIX_INDEX],
    type: parts[TYPE_INDEX],
    identifier: parts[IDENTIFIER_INDEX],
  };
}

/**
 * Converts resource name to path.
 * @param checkout Project
 * @param resourceName Name of the resource (e.g. <prefix>/<type>/<name>)
 * @param extension Extension of resource. By default '.json'.
 * @returns path to resource metadata file
 */
export function resourceNameToPath(
  checkout: Checkout,
  resourceName: ResourceName,
  extension: string = '.json',
): string {
  if (checkout.projectPrefix === resourceName.prefix) {
    return join(
      checkout.paths.resourcesFolder,
      resourceName.type,
      resourceName.identifier + extension,
    );
  } else if (resourceName.prefix !== '') {
    return join(
      checkout.paths.modulesFolder,
      resourceName.prefix,
      resourceName.type,
      resourceName.identifier + extension,
    );
  }
  throw new Error('resourceName does not contain prefix');
}

/**
 * Return path to a file in a folder resource
 * @param checkout Project
 * @param resourceName Resource name
 * @param fileName File name
 * @returns Path to file in folder resource
 */
export function resourceFilePath(
  checkout: Checkout,
  resourceName: ResourceName,
  fileName: string,
): string {
  const resourcePath = resourceNameToPath(checkout, resourceName, '');
  return join(resourcePath, fileName);
}

/**
 * Resource metadata file path to resource name (e.g. <prefix>/<type>/<name>)
 * @param checkout Project where resource is in
 * @param path Path to resource metadata file
 * @returns Resource name (<prefix>/<type>/<name>)
 */
export function pathToResourceName(
  checkout: Checkout,
  path: string,
): ResourceName {
  const parts = path.split(sep);
  const modulesIndex = parts.lastIndexOf('modules');
  const localIndex = parts.lastIndexOf('local');
  // Check that either 'local' or 'modules' is included in path (but not both).
  // And after that there is required amount of parts.
  if (
    (modulesIndex === -1 && localIndex === -1) ||
    (modulesIndex !== -1 && localIndex !== -1) ||
    (modulesIndex !== -1 &&
      localIndex === 1 &&
      parts.length === modulesIndex + 3) ||
    (modulesIndex === -1 &&
      localIndex !== -1 &&
      parts.length === localIndex + 2)
  ) {
    throw new Error(`invalid path: ${path}`);
  }
  // Finally check that all relevant parts are defined.
  const prefix =
    modulesIndex !== -1 ? parts.at(modulesIndex + 1) : checkout.projectPrefix;
  const typeIndex = modulesIndex !== -1 ? modulesIndex + 2 : localIndex + 1;
  const identifierIndex =
    modulesIndex !== -1 ? modulesIndex + 3 : localIndex + 2;
  const type = parts.at(typeIndex);
  const identifier = stripExtension(parts.at(identifierIndex)!);
  if (!identifier || !type || !prefix) {
    throw new Error(`invalid path: ${path}`);
  }
  if (identifierIndex + 1 !== parts.length) {
    throw new Error(`not a resource path: ${path}`);
  }

  return {
    prefix: prefix,
    type: type,
    identifier: identifier,
  };
}

/**
 * Returns ResourceName as a single string.
 * @param resourceName Resource name to convert.
 * @returns resource name as a single string.
 * @note that valid resource names are: empty string, identifier alone and prefix/type/identifier combination.
 */
export function resourceNameToString(resourceName: ResourceName): string {
  if (!resourceName.prefix && !resourceName.type && !resourceName.identifier) {
    return '';
  }
  if (resourceName.identifier === '') {
    throw new Error(`Not a valid resource name. Identifier is missing.`);
  }
  if (
    resourceName.prefix &&
    resourceName.identifier &&
    resourceName.type === ''
  ) {
    throw new Error(`Not a valid resource name. Type is missing.`);
  }
  if (
    resourceName.prefix === '' &&
    resourceName.identifier &&
    resourceName.type
  ) {
    throw new Error(`Not a valid resource name. Prefix is missing.`);
  }
  return resourceName.prefix && resourceName.type && resourceName.identifier
    ? `${resourceName.prefix}/${resourceName.type}/${resourceName.identifier}`
    : `${resourceName.identifier}`;
}
