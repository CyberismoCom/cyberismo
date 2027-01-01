// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import Handlebars, { type HelperOptions } from 'handlebars';
import { createHandlebars } from '../../shared/utils/handlebars.js';
import type { CalculationEngine } from '../../state/engine/calculation-engine.js';
import {
  registerEmptyMacros,
  validateMacroContent,
} from '../macros/registry.js';
import { placeMacro } from '../macros/parts.js';
import type { PartSink } from '../../shared/interfaces/macros.js';
import type {
  ActionButtonOptions,
  ActionMacroOptions,
  Context,
} from '@cyberismo/model';
import actionMetadata from '@cyberismo/model/macros/action/metadata';
import {
  registerClingoHelpers,
  registerComparisonHelpers,
  registerMathHelpers,
  registerQuotedHelper,
  registerReportHelpers,
} from './handlebars-helpers.js';
import { DHValidationError } from '../../shared/exceptions/index.js';
import { LogicInvalidError } from '../../infra/logic/logic-backend.js';
import { encodeClingoValue } from '../../infra/engine/clingo-fact-builder.js';

/** The rendered report and the exit codes that its query emitted. */
export interface GeneratedReport {
  content: string;
  /** The values of the `exitCode(Code)` facts; empty when there are none. */
  exitCodes: number[];
}

/** The lowest exit code that a check report can emit, other than 0. */
export const REPORT_EXIT_CODE_MIN = 10;
/** The highest exit code that a check report can emit. */
export const REPORT_EXIT_CODE_MAX = 99;

/**
 * The exit code of a report run: the highest of its codes for a check report,
 * and none for another report.
 * @param reportName The name of the report, for the errors.
 * @param check Whether the report is a check (`"exitCode": "required"`).
 * @param codes The exit codes that the query emitted.
 * @throws DHValidationError if a check emits no code or a code outside 0 and
 *   10 to 99, or if another report emits a code.
 */
export function reportExitCode(
  reportName: string,
  check: boolean,
  codes: number[],
): number | undefined {
  if (!check) {
    if (codes.length > 0) {
      throw new DHValidationError(
        `Report '${reportName}' emitted an exitCode fact, but its metadata does not have "exitCode": "required"`,
      );
    }
    return undefined;
  }
  if (codes.length === 0) {
    throw new DHValidationError(
      `Report '${reportName}' has "exitCode": "required" but its query emitted no exitCode fact`,
    );
  }
  const invalid = codes.filter(
    (code) =>
      code !== 0 &&
      !(
        Number.isInteger(code) &&
        code >= REPORT_EXIT_CODE_MIN &&
        code <= REPORT_EXIT_CODE_MAX
      ),
  );
  if (invalid.length > 0) {
    throw new DHValidationError(
      `Report '${reportName}' emitted an exit code outside the allowed values (0, or ${REPORT_EXIT_CODE_MIN} to ${REPORT_EXIT_CODE_MAX}): ${invalid.join(', ')}`,
    );
  }
  return Math.max(...codes);
}

// The helper that escapes a value for Clingo in a query template.
const CLINGO_ESCAPE = '__clingoEscape';

// Helpers whose output is already safe in Clingo, so that it is not escaped
// twice.
const CLINGO_SAFE_HELPERS = new Set(['logicEscape']);

/**
 * Tells whether a path names the card key: `cardKey`, `this.cardKey`, or
 * `@root.cardKey`.
 * @param path the path.
 */
function isCardKeyPath(path: hbs.AST.PathExpression): boolean {
  const parts = path.parts;
  if (path.data) {
    return parts.length === 2 && parts[0] === 'root' && parts[1] === 'cardKey';
  }
  return path.depth === 0 && parts.length === 1 && parts[0] === 'cardKey';
}

/**
 * Marks each card key among the arguments of a helper, also in nested
 * helper calls, for a strict lookup.
 * @param params the arguments of the helper.
 * @param hash the named arguments of the helper.
 * @param bare whether a card key that is itself an argument is marked too.
 *   A block helper such as `{{#if cardKey}}` tests whether there is a card,
 *   so there it is not.
 */
function strictCardKey(
  params: hbs.AST.Expression[],
  hash?: hbs.AST.Hash,
  bare = true,
) {
  const values = [...params, ...(hash?.pairs ?? []).map((pair) => pair.value)];
  for (const value of values) {
    if (value.type === 'PathExpression') {
      const path = value as hbs.AST.PathExpression & { strict?: boolean };
      if (bare && isCardKeyPath(path)) {
        path.strict = true;
      }
    } else if (value.type === 'SubExpression') {
      const sub = value as hbs.AST.SubExpression;
      strictCardKey(sub.params, sub.hash);
    }
  }
}

/**
 * Parses a query template so that each `{{x}}` escapes for a Clingo string,
 * not for HTML. Inside quotes, as in `"{{x}}"`, a parameter value cannot end
 * the string. The escaping adds no quotes, so outside quotes the value is
 * logic. `{{{x}}}` stays raw, as before.
 * @param handlebars the instance that renders the query; gets the escaping
 *   helper.
 * @param template the query template.
 */
function clingoEscapedQuery(
  handlebars: typeof Handlebars,
  template: string,
): hbs.AST.Program {
  handlebars.registerHelper(CLINGO_ESCAPE, (value: unknown) => {
    if (value === undefined || value === null) return '';
    if (value instanceof handlebars.SafeString) return value.toHTML();
    return encodeClingoValue(String(value));
  });
  const ast = handlebars.parse(template);
  const visitor = new Handlebars.Visitor();
  visitor.MustacheStatement = function (node: hbs.AST.MustacheStatement) {
    const path = node.path as hbs.AST.PathExpression;
    // A helper accepts a missing value, so `{{logicEscape cardKey}}` would
    // render an empty string without a card. Look up `cardKey` strictly in
    // the arguments too, so that the query fails as needing a card.
    strictCardKey(node.params, node.hash);
    if (!node.escaped) {
      return;
    }
    // The output of a safe helper is already escaped for Clingo.
    if (
      path.type === 'PathExpression' &&
      CLINGO_SAFE_HELPERS.has(path.original)
    ) {
      node.escaped = false;
      return;
    }
    const plain = node.params.length === 0 && !node.hash;
    // A parameter is looked up leniently; keep the strict lookup of `{{x}}`.
    if (plain && node.path.type === 'PathExpression') {
      (node.path as hbs.AST.PathExpression & { strict?: boolean }).strict =
        true;
    }
    // `{{x}}` passes its value; `{{helper x}}` passes the helper call.
    const argument: hbs.AST.Expression = plain
      ? node.path
      : ({
          type: 'SubExpression',
          path: node.path,
          params: node.params,
          hash: node.hash,
          loc: node.loc,
        } as hbs.AST.SubExpression);
    node.path = {
      type: 'PathExpression',
      data: false,
      depth: 0,
      parts: [CLINGO_ESCAPE],
      original: CLINGO_ESCAPE,
      loc: node.loc,
    } as hbs.AST.PathExpression;
    node.params = [argument];
    node.hash = undefined as unknown as hbs.AST.Hash;
    node.escaped = false;
  };
  // In a block, `{{#if cardKey}}` is how a query handles a missing card, so
  // only the card key in a helper call is strict: `{{#if (eq cardKey "x")}}`.
  visitor.BlockStatement = function (node: hbs.AST.BlockStatement) {
    strictCardKey(node.params, node.hash, false);
    Handlebars.Visitor.prototype.BlockStatement.call(this, node);
  };
  visitor.accept(ast);
  return ast;
}

/**
 * Parameters for the core generation function
 */
interface GenerateReportContentParams {
  calculate: CalculationEngine;
  contentTemplate: string;
  queryTemplate: string;
  options: Record<string, string | number | boolean | undefined>;
  context: Context;
  /**
   * The query template comes with the request, not from the project: one
   * that does not render fails as a validation error, and a query that is
   * wrong as an invalid logic failure.
   */
  requested?: boolean;
  /**
   * The content template comes with the request: one that does not render
   * fails as a validation error.
   */
  contentRequested?: boolean;
  /**
   * Given only when action buttons are rendered: the card the report is
   * rendered on, and the parts of the render the report is in, where each
   * button is placed. Inside an `action` block, `cardKey` is this card,
   * whatever the report parameters say. Without it, an action block renders
   * nothing.
   */
  action?: { cardKey: string; parts: PartSink };
}

/**
 * Generates report content based on a report definition, project context, and options,
 * by utilizing the ReportRunner class.
 *
 * @param params - The parameters for report generation.
 * @returns The rendered report content as a string.
 * @throws Error if the report definition is invalid, schema validation fails, or logic program execution fails.
 */
export async function generateReportContent(
  params: GenerateReportContentParams,
): Promise<string> {
  return (await generateReport(params)).content;
}

/**
 * Generates report content, as generateReportContent does, and returns the
 * exit codes that the query emitted too.
 * @param params - The parameters for report generation.
 */
export async function generateReport(
  params: GenerateReportContentParams,
): Promise<GeneratedReport> {
  const {
    calculate,
    contentTemplate,
    queryTemplate,
    options,
    context,
    requested,
    contentRequested,
    action,
  } = params;

  const handlebars = createHandlebars();
  registerComparisonHelpers(handlebars);
  registerMathHelpers(handlebars);
  registerQuotedHelper(handlebars);
  registerClingoHelpers(handlebars);

  const render = (
    template: string | (() => hbs.AST.Program),
    data: object,
    fromRequest: boolean | undefined,
    strict = false,
  ) => {
    try {
      const input = typeof template === 'string' ? template : template();
      return handlebars.compile(input, { strict })(data);
    } catch (error) {
      if (fromRequest && error instanceof Error) {
        throw new DHValidationError(error.message);
      }
      throw error;
    }
  };

  // When the query is empty, skip the logic program entirely and render the
  // content template using only the macro parameter context.
  const result =
    (queryTemplate ?? '').trim() === ''
      ? { results: [], error: null }
      : await calculate.runLogicProgram(
          render(
            () => clingoEscapedQuery(handlebars, queryTemplate),
            options,
            requested,
            true,
          ),
          context,
          requested,
        );

  if (result.error) {
    throw requested
      ? new LogicInvalidError(result.error)
      : new Error(result.error);
  }
  // register empty macros so that other macros aren't touched yet
  registerEmptyMacros(handlebars);
  registerReportHelpers(handlebars);
  // Inside an action block, `{{{cardKey}}}` is the action card; elsewhere
  // it is what the context holds, as without the helper. The context itself
  // is left as it is. A section, `{{#cardKey}}` or `{{^cardKey}}`, works on
  // that value as it would without the helper.
  let inAction = false;
  handlebars.registerHelper(
    'cardKey',
    function (this: unknown, options: HelperOptions) {
      const value = inAction
        ? action?.cardKey
        : (this as { cardKey?: unknown } | null | undefined)?.cardKey;
      // A plain `{{cardKey}}` has no section to render.
      return (options as Partial<HelperOptions>).fn
        ? handlebars.helpers.blockHelperMissing.call(this, value, options)
        : value;
    },
  );
  // Replaces the re-emitting helper: an action block never leaves a report.
  handlebars.registerHelper(
    actionMetadata.name,
    function (this: unknown, options: HelperOptions) {
      // Without the card, nothing is rendered, whatever the body would be.
      if (!action) return '';
      let body: string;
      inAction = true;
      try {
        body = options.fn(this);
      } finally {
        inAction = false;
      }
      let input: unknown;
      try {
        input = JSON.parse(`{${body}}`);
      } catch (error) {
        throw new Error(
          `${actionMetadata.name} macro JSON error: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      const { buttonLabel, actions, variant } =
        validateMacroContent<ActionMacroOptions>(actionMetadata, input);
      return placeMacro(
        action,
        actionMetadata,
        {
          buttonLabel,
          cardKey: action.cardKey,
          programs: actions,
          ...(variant && { variant }),
        } satisfies ActionButtonOptions,
        'inline',
      );
    },
  );

  const { exitCodes = [], ...data } = result;
  return {
    content: render(contentTemplate, { ...options, ...data }, contentRequested),
    exitCodes,
  };
}
