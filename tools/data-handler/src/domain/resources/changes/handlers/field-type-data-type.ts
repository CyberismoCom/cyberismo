// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { getLogger } from '@cyberismo/node-common/log';

import type { Handler, MutationContext } from '../handler.js';
import type { EditInput } from '../types.js';
import { resourceNameToString } from '../../../../shared/utils/resource-utils.js';
import {
  fromDate,
  fromNumber,
  fromString,
} from '../../../../shared/utils/value-utils.js';
import type { Card, MetadataContent, DataType } from '@cyberismo/model';
import { updateCardMetadata } from '../../../cards/update.js';
import { allTemplateCards } from '../../../cards/read.js';

const logger = getLogger({ module: 'fieldTypeDataType' });

const SHORT_TEXT_MAX_LENGTH = 80;

/**
 * FieldTypeResource.update validates the conversion as a type PAIR, not per
 * value: a value that will not convert is left in place and returned as a
 * warning rather than refusing the edit.
 */
export class FieldTypeDataTypeHandler implements Handler<EditInput> {
  async apply(ctx: MutationContext<EditInput>): Promise<void> {
    const fieldName = resourceNameToString(ctx.input.target);
    const resource = ctx.checkout.resources.byType(fieldName, 'fieldTypes');
    if (!resource) {
      throw new Error(`Field type '${fieldName}' not found`);
    }

    // Validate the conversion and persist the new dataType
    // (FieldTypeResource.update throws on a disallowed conversion).
    await resource.update(ctx.input.updateKey, ctx.input.operation);

    await this.applyCascade(ctx);
  }

  // Cascade: convert every affected card's value to the new type. Old and new
  // types come from the operation (target/to), not from the resource: during
  // replay the resource already carries the new dataType, so reading it would
  // silently no-op the conversion.
  async applyCascade(ctx: MutationContext<EditInput>): Promise<void> {
    const fieldName = resourceNameToString(ctx.input.target);
    const op = ctx.input.operation as { target: DataType; to: DataType };
    const fromType = op.target;
    const toType = op.to;

    for (const card of this.affectedCards(ctx, fieldName)) {
      const metadata = card.metadata!;
      let converted;
      try {
        converted = this.convertValue(metadata[fieldName], fromType, toType);
      } catch (error) {
        const message = `Could not convert field '${fieldName}' in card '${card.key}' from ${fromType} to ${toType}; left it unchanged`;
        logger.warn({ err: error }, message);
        ctx.warnings.push({
          code: 'field-value-not-converted',
          message,
          details: { cardKey: card.key, field: fieldName, fromType, toType },
        });
        continue;
      }
      // Conversion indeterminate — leave the card untouched.
      if (converted === null || converted === undefined) continue;
      metadata[fieldName] = converted as MetadataContent;
      try {
        await updateCardMetadata(ctx.checkout, card, metadata);
      } catch (error) {
        const message = `Could not update card '${card.key}' after converting field '${fieldName}' from ${fromType} to ${toType}`;
        logger.warn({ err: error }, message);
        ctx.warnings.push({
          code: 'card-not-updated',
          message,
          details: { cardKey: card.key, field: fieldName, fromType, toType },
        });
      }
    }
  }

  // Local project cards plus local (non-module) template cards that hold a
  // value under this field. Selection is by the metadata KEY, not by the
  // (possibly-renamed) card type name: a card type rename elsewhere in the
  // same update must not hide a card from this cascade.
  private affectedCards(ctx: MutationContext, fieldName: string): Card[] {
    const holdsField = (card: Card): boolean =>
      card.metadata != null && fieldName in card.metadata;

    const projectCards = ctx.checkout.cardTree.cards().filter(holdsField);
    const templateCards = allTemplateCards(ctx.checkout)
      .filter((card) => ctx.checkout.treeOf(card.key).writable)
      .filter(holdsField);
    return [...projectCards, ...templateCards];
  }

  // Converts a value from one data type to another. Returns null if the value
  // cannot be converted; throws on an unsupported conversion.
  private convertValue<T>(value: T, fromType: DataType, toType: DataType) {
    if (value === null) return null;
    if (value === undefined) return undefined;

    const converted = this.doConvertValue(value, fromType, toType);
    if (converted === null) {
      // The value is card content: keep it out of the message, which is logged.
      throw new Error(`Cannot convert from '${fromType}' to '${toType}'`);
    }
    return converted;
  }

  private doConvertValue<T>(value: T, fromType: DataType, toType: DataType) {
    if (fromType === 'date' || fromType === 'dateTime') {
      return fromDate(value, toType);
    }
    if (fromType === 'integer' || fromType === 'number') {
      return fromNumber(value, toType);
    }
    if (fromType === 'shortText' || fromType === 'longText') {
      return fromString(value, toType);
    }
    if (toType === 'shortText' || toType === 'longText') {
      let tempValue = String(value);
      tempValue = tempValue.replace(/(\\")/g, '');
      if (toType === 'shortText' && tempValue.length > SHORT_TEXT_MAX_LENGTH) {
        return null;
      }
      return tempValue;
    }
  }
}
