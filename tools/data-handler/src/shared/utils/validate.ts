// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { format } from 'node:util';
import { Ajv, type SchemaObject, type ValidateFunction } from 'ajv';
import addFormatsModule from 'ajv-formats';
import { DHValidationError, SchemaNotFound } from '../exceptions/index.js';
import { schemas } from '@cyberismo/assets';
import { getLogger } from '@cyberismo/node-common/log';

// ajv-formats is CommonJS: Node hands over the callable, NodeNext types the
// default import as the module namespace.
const addFormats =
  addFormatsModule as unknown as typeof addFormatsModule.default;

let validator: Ajv | null = null;

const logger = getLogger({ module: 'ajv' });

/** Ajv's messages, sent to the logger instead of the console. */
const ajvLogger = {
  log: (...args: unknown[]) => logger.info(format(...args)),
  warn: (...args: unknown[]) => logger.warn(format(...args)),
  error: (...args: unknown[]) => logger.error(format(...args)),
};

/**
 * A validator with every asset schema registered under its own `$id` so that
 * cross-schema `$ref`s resolve.
 *
 * Non-strict: `parameterSchema.json` files and macro schemas are authored by
 * users, and unknown keywords there must be ignored rather than rejected.
 * @param coerceTypes Whether the validator converts values to the types of
 *   the schema, as `coerceToSchema` needs.
 */
function createValidator(coerceTypes: boolean): Ajv {
  // The code optimizer doubles compile time on the large generated schemas
  // without making validation any faster.
  const ajv = new Ajv({
    allErrors: true,
    strict: false,
    coerceTypes,
    code: { optimize: false },
    logger: ajvLogger,
  });
  addFormats(ajv);
  // Not a standard format; declared so that it is not reported as unknown.
  ajv.addFormat('color-hex', () => true);
  for (const schema of schemas) {
    ajv.addSchema(schema as SchemaObject, schema.$id);
  }
  return ajv;
}

/** The shared validator (see createValidator). */
export function schemaValidator(): Ajv {
  validator ??= createValidator(false);
  return validator;
}

let coercer: Ajv | null = null;
const compiledCoercing = new Map<string, ValidateFunction>();

/**
 * Converts the values of an object to the types that a schema gives them,
 * as Ajv does with `coerceTypes`: for example the string "5" to the number 5
 * for an integer property, or "true" to true for a boolean. Values that do
 * not convert stay as they are, so that a later validation reports them.
 * @param object The object; it is not changed.
 * @param schema The schema, if there is one.
 * @returns A copy of the object with the converted values.
 */
export function coerceToSchema(
  object: Record<string, unknown>,
  schema: SchemaObject | undefined,
): Record<string, unknown> {
  const copy = structuredClone(object);
  if (!schema) return copy;
  // The same asset schemas as the shared validator, so that a parameter
  // schema can refer to them.
  coercer ??= createValidator(true);
  const withoutId = { ...schema };
  delete withoutId.$id;
  const key = JSON.stringify(withoutId);
  let coerce = compiledCoercing.get(key);
  if (!coerce) {
    coerce = coercer.compile(withoutId);
    compiledCoercing.set(key, coerce);
  }
  // Only the conversion is wanted here; the report macro validates.
  coerce(copy);
  return copy;
}

/** Schema ids are stored without the leading slash that callers may pass. */
export function normalizeSchemaId(schemaId: string): string {
  return schemaId.startsWith('/') ? schemaId.slice(1) : schemaId;
}

const compiledInline = new Map<string, ValidateFunction>();

/**
 * Compiles a resource's own parameter schema, which is local to that resource
 * and shares its `$id` with every other resource made from the same template.
 * Such a schema is therefore compiled anonymously and cached by content.
 */
function compileInline(schema: SchemaObject): ValidateFunction {
  const withoutId = { ...schema };
  delete withoutId.$id;
  const key = JSON.stringify(withoutId);
  let validate = compiledInline.get(key);
  if (!validate) {
    validate = schemaValidator().compile(withoutId);
    compiledInline.set(key, validate);
  }
  return validate;
}

/**
 * Validates a JSON object against a schema
 * @param object The object to validate
 * @param schemaId The id of the schema to validate against
 * @param schema The schema to validate against. If schema is not provided, the schema with the given id will be used
 * @returns The object casted to the type T if it is valid
 * @throws DHValidationError if the object is not valid
 * @throws SchemaNotFound if the schema with the given id is not found
 */
export function validateJson<T>(
  object: unknown,
  options: {
    schemaId?: string;
    schema?: SchemaObject;
  },
): T {
  const { schemaId, schema } = options;

  if (!schema && !schemaId) {
    throw new Error('Must either specify schema or schemaId');
  }

  const validate = schema
    ? compileInline(schema)
    : schemaValidator().getSchema(normalizeSchemaId(schemaId!));

  if (!validate) {
    throw new SchemaNotFound(`Schema with id ${schemaId} not found`);
  }
  if (!validate(object)) {
    throw new DHValidationError('Validation failed', validate.errors ?? []);
  }
  // we know that the object is valid, so we can safely cast it to T
  return object as T;
}

/**
 * Checks that `index` is a position among `count` items: a whole number from
 * 0 (first) to `count` (after the last).
 * @throws DHValidationError if the index is not a whole number, is negative
 *   or is past the end
 */
export function checkPosition(index: number, count: number): void {
  if (!Number.isInteger(index)) {
    throw new DHValidationError(`Index must be a whole number`);
  }
  if (index < 0) {
    throw new DHValidationError(`Index must not be negative`);
  }
  if (index > count) {
    throw new DHValidationError(`Index ${index} is out of bounds`);
  }
}
