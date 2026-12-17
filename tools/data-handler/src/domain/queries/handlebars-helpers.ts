// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type Handlebars from 'handlebars';
import type { HelperOptions } from 'handlebars';
import { escapeJsonString } from '../../shared/utils/json.js';
import { escapeCsvField } from '../../shared/utils/csv.js';
import { resourceName } from '../../shared/utils/resource-utils.js';
import { encodeClingoValue } from '../../infra/engine/clingo-fact-builder.js';

/**
 * Formats a value from a logic program for use in graphviz
 * @param value - The value to format
 * @returns The formatted value
 */
function formatAttributeValue(value?: string) {
  if (!value) {
    return '';
  }
  // value is an html-like string
  if (value.length > 1 && value.startsWith('<') && value.endsWith('>')) {
    return value;
  }
  // value is a normal string and needs to be wrapped in quotes
  return `"${value}"`;
}

/**
 * Checks if a field is a custom field
 * @param field - The field to check
 * @returns True if the field is a custom field, false otherwise
 */
function isCustomField(field: string) {
  try {
    const { type } = resourceName(field, true);
    return type === 'fieldTypes';
  } catch {
    return false;
  }
}

/**
 * Formats a value for display in a report
 * @param value - The value to format
 * @returns The formatted value
 */
export function formatValue(value: unknown): string {
  if (typeof value === 'object') {
    if (Array.isArray(value)) {
      return value.map((v) => formatValue(v)).join(', ');
    }
    if (
      value != null &&
      'displayValue' in value &&
      typeof value.displayValue === 'string'
    ) {
      return value.displayValue;
    }
    if (value != null && 'value' in value && typeof value.value === 'string') {
      return formatValue(value.value);
    }
    return JSON.stringify(value, null, 2);
  }
  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No';
  }
  return value?.toString() ?? '';
}

/**
 * Registers comparison helpers (eq and ne) with a Handlebars instance
 * @param instance handlebars instance
 */
export function registerComparisonHelpers(instance: typeof Handlebars) {
  instance.registerHelper('eq', (a: unknown, b: unknown) => a === b);
  instance.registerHelper('ne', (a: unknown, b: unknown) => a !== b);
}

/**
 * Registers helpers for templating Clingo source.
 *
 * `logicEscape` escapes a string so it is safe to interpolate inside a
 * Clingo string literal (`"..."`), preserving newlines and quotes. In a query
 * template, `"{{x}}"` escapes the same way, and `"{{logicEscape x}}"` and
 * `"{{{logicEscape x}}}"` give the same result.
 * @param instance handlebars instance
 */
export function registerClingoHelpers(instance: typeof Handlebars) {
  instance.registerHelper('logicEscape', (value: unknown) =>
    typeof value === 'string' ? encodeClingoValue(value) : '',
  );
}

/**
 * Registers the block helper `quoted`, which renders its body as one quoted
 * string valid both as a Clingo string and as a JSON string (so it can hold a
 * query inside a macro body). Only `\n`, `\\` and `\"` are emitted; tabs become
 * two spaces and CRLF becomes LF. Other control characters are unsupported.
 * Interpolations inside the body need `{{{x}}}`: the helper escapes the whole
 * body, so `{{x}}` would be escaped twice (for Clingo in a query template,
 * for HTML in a content template).
 * @param instance handlebars instance
 */
export function registerQuotedHelper(instance: typeof Handlebars) {
  instance.registerHelper(
    'quoted',
    function (this: unknown, options: HelperOptions) {
      const body = options
        .fn(this)
        .replace(/\r\n?/g, '\n')
        .replace(/\t/g, '  ')
        .trim();
      return `"${encodeClingoValue(body)}"`;
    },
  );
}

/**
 * Coerces a Handlebars helper argument into a finite number.
 * @param value - The value to coerce (a number or numeric string)
 * @returns The value as a finite number
 * @throws Error if the value is not a finite number
 */
function toNumber(value: unknown): number {
  const result = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(result)) {
    throw new Error(`Expected a number but got '${String(value)}'`);
  }
  return result;
}

/**
 * Extracts and coerces the numeric arguments passed to a variadic helper.
 * The final argument is always the Handlebars options object, so it is dropped.
 * @param args - The arguments Handlebars passed to the helper
 * @returns The leading arguments as finite numbers
 * @throws Error if fewer than two operands are given or a value is not numeric
 */
function numericArgs(args: unknown[]): number[] {
  const operands = args.slice(0, -1);
  if (operands.length < 2) {
    throw new Error('Expected at least two numeric operands');
  }
  return operands.map(toNumber);
}

/**
 * Registers basic math helpers with a Handlebars instance.
 *
 * These let report templates compute values inline without a logic program, in
 * both the query template and the content template. Arithmetic uses native
 * JavaScript numbers and helpers return numbers, so results are never quoted.
 * `divide` always performs normal (non-integer) division and throws on
 * divide-by-zero, which surfaces as an inline error where the report macro is
 * rendered. `round` rounds to the given number of decimal digits (0 by default).
 * @param instance handlebars instance
 */
export function registerMathHelpers(instance: typeof Handlebars) {
  instance.registerHelper('multiply', (...args: unknown[]) =>
    numericArgs(args).reduce((a, b) => a * b),
  );
  instance.registerHelper('add', (...args: unknown[]) =>
    numericArgs(args).reduce((a, b) => a + b),
  );
  instance.registerHelper(
    'subtract',
    (a: unknown, b: unknown) => toNumber(a) - toNumber(b),
  );
  instance.registerHelper('divide', (a: unknown, b: unknown) => {
    const divisor = toNumber(b);
    if (divisor === 0) {
      throw new Error('Division by zero');
    }
    return toNumber(a) / divisor;
  });
  instance.registerHelper('round', (...args: unknown[]) => {
    const operands = args.slice(0, -1);
    if (operands.length < 1) {
      throw new Error('Expected at least one numeric operand');
    }
    const value = toNumber(operands[0]);
    const digits = operands.length > 1 ? toNumber(operands[1]) : 0;
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
  });
  instance.registerHelper('max', (...args: unknown[]) =>
    Math.max(...numericArgs(args)),
  );
  instance.registerHelper('min', (...args: unknown[]) =>
    Math.min(...numericArgs(args)),
  );
}

/**
 * Registers report-specific helpers with a Handlebars instance
 * @param instance handlebars instance
 */
export function registerReportHelpers(instance: typeof Handlebars) {
  instance.registerHelper('formatAttributeValue', formatAttributeValue);
  instance.registerHelper('isCustomField', isCustomField);
  instance.registerHelper('formatValue', formatValue);
  instance.registerHelper('jsonEscape', escapeJsonString);
  instance.registerHelper('csvEscape', escapeCsvField);
  instance.registerHelper(
    'xmlEscape',
    (value: unknown) =>
      // The default escaping of `{{x}}` gives entities that XML accepts too.
      new instance.SafeString(instance.escapeExpression(xmlText(value))),
  );
  instance.registerHelper(
    'shellEscape',
    (value: unknown) => new instance.SafeString(shellQuote(value)),
  );
}

/**
 * Quotes a value as one literal argument of a POSIX shell command, such as
 * a command that a report shows for a CI pipeline. The value goes in single
 * quotes, so the shell expands nothing in it, and each single quote in the
 * value becomes `'\''`. Macros run on the output of a report after its
 * content template, so `''` goes between two braces in a row, as in
 * `{''{`: the value cannot start a macro, and the shell reads it back
 * unchanged. Both `{{shellEscape value}}` and `{{{shellEscape value}}}`
 * work.
 * @param value - The value
 * @returns The quoted value; `''` for null and undefined
 */
export function shellQuote(value: unknown): string {
  const text = value === undefined || value === null ? '' : String(value);
  const quoted = text.replaceAll("'", `'\\''`).replace(/([{}])(?=\1)/g, "$1''");
  return `'${quoted}'`;
}

/**
 * Removes the characters that XML 1.0 does not allow, such as most control
 * characters. The `xmlEscape` helper removes them and then escapes the value
 * as `{{x}}` does, for XML text and attribute values, such as in a JUnit
 * report. Both `{{xmlEscape value}}` and `{{{xmlEscape value}}}` work.
 * @param value - The value
 * @returns The value as text; an empty string for null and undefined
 */
export function xmlText(value: unknown): string {
  if (value === undefined || value === null) return '';
  return String(value).replace(
    /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,
    '',
  );
}
