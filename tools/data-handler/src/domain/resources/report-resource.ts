// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { join } from 'node:path';

import { copyDir } from '../../shared/utils/file-utils.js';
import { DefaultContent } from './create-defaults.js';
import { FolderResource } from './folder-resource.js';
import { getStaticDirectoryPath } from '@cyberismo/assets';
import { resourceNameToString } from '../../shared/utils/resource-utils.js';
import { sortCards } from '../../shared/utils/card-utils.js';
import { Validate } from '../validation/validate.js';

import type {
  Card,
  Operation,
  ReportContent,
  ReportMetadata,
  ResourceName,
  UpdateKey,
} from '@cyberismo/model';
import type { Checkout } from '../../state/checkout/checkout.js';

const PARAMETER_SCHEMA_ID = 'jsonSchema';

/**
 * Report resource class.
 */
export class ReportResource extends FolderResource<
  ReportMetadata,
  ReportContent
> {
  /**
   * Creates instance of ReportResource
   * @param checkout Project to use
   * @param name Resource name
   * @internal
   */
  constructor(checkout: Checkout, name: ResourceName) {
    super(checkout, name, 'reports');

    this.contentSchemaId = 'reportSchema';
    this.contentSchema = super.contentSchemaContent(this.contentSchemaId);
  }

  // Path to content folder.
  // @todo: create the files' content dynamically.
  private async getDefaultReportLocation(): Promise<string> {
    const staticDirectoryPath = await getStaticDirectoryPath();
    return join(staticDirectoryPath, 'defaultReport');
  }

  /**
   * Sets new metadata into the report object.
   */
  public async createReport() {
    const defaultContent = DefaultContent.report(
      resourceNameToString(this.resourceName),
    );

    await super.create(defaultContent);

    // Copy report default structure to destination.
    const defaultReportLocation = await this.getDefaultReportLocation();
    await copyDir(defaultReportLocation, this.internalFolder);
    await this.loadContentFiles();
  }

  /**
   * List where this resource is used.
   * Always returns card key references first, then calculation references.
   *
   * @param cards Optional. Check these cards for usage of this resource. If undefined, will check all cards.
   * @returns array of card keys and calculation filenames that refer this resource.
   */
  public async usage(cards?: Card[]): Promise<string[]> {
    const allCards = cards ?? super.cards();
    const [relevantCards, calculations] = await Promise.all([
      super.usage(allCards),
      super.calculations(),
    ]);
    return [...relevantCards.sort(sortCards), ...calculations];
  }

  /**
   * A check report, with `"exitCode": "required"`, must have a parameter
   * schema, so that its parameters have types. The schema limits a string
   * parameter only when it gives a pattern or an enum.
   * @param metadata The metadata to check: the current metadata by default,
   *   or the metadata of an update before it is saved.
   * @returns the errors, if any.
   */
  public exitCodeErrors(metadata = this.data): string[] {
    if (metadata?.exitCode === 'required' && !this.contentData().schema) {
      return [
        `Report '${metadata.name}' has "exitCode": "required" but no parameter schema`,
      ];
    }
    return [];
  }

  /**
   * Handles the report specific 'exitCode' property. Changing it to an empty
   * value removes it.
   * @param content Content to modify in place.
   * @param updateKey Key to modify.
   * @param op Operation to perform on 'key'.
   * @returns true if the key was handled, false if it is unknown.
   */
  protected updateAdditionalProperty<Type, K extends string>(
    content: ReportMetadata,
    updateKey: UpdateKey<K>,
    op: Operation<Type>,
  ): boolean {
    if (updateKey.key !== 'exitCode') {
      return false;
    }
    const value = super.handleScalar(op);
    if (value === '' || value === undefined || value === null) {
      delete content.exitCode;
    } else {
      content.exitCode = value as ReportMetadata['exitCode'];
    }
    return true;
  }

  /**
   * Validates report.
   * @param content Content to be validated.
   * @note If content is not provided, base class validation will use resource's current content.
   * @throws when there are validation errors.
   */
  public async validate(content?: ReportMetadata) {
    const [exitCodeError] = this.exitCodeErrors(content ?? this.data);
    if (exitCodeError) {
      throw new Error(exitCodeError);
    }
    const resourceContent = this.contentData();
    if (resourceContent.schema) {
      const errors = Validate.getInstance().validateJson(
        resourceContent.schema,
        PARAMETER_SCHEMA_ID,
      );
      if (errors.length > 0) {
        throw new Error(`Invalid parameter schema: ${errors}`);
      }
    }
    return super.validate(content);
  }
}
