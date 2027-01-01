// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createHandlebars } from '../shared/utils/handlebars.js';
import { workflowGraph } from '@cyberismo/assets';

import { queries } from '@cyberismo/model';
import type {
  Context,
  LinkCandidate,
  QueryName,
  QueryResult,
  ReportParameters,
} from '@cyberismo/model';
import type { Checkout } from '../state/checkout/checkout.js';
import {
  CardNotFoundError,
  DHValidationError,
} from '../shared/exceptions/index.js';
import {
  evaluateMacros,
  ReportMacro,
  TaskQueue,
} from '../domain/macros/index.js';
import { hasCard } from '../domain/cards/index.js';
import {
  groupShownAtoms,
  registerClingoHelpers,
  renderGraph,
  reportExitCode,
  type ShownAtoms,
  toLinkCandidates,
  validateGraphOptions,
} from '../domain/queries/index.js';
import { read } from '../infra/tx/rw-lock.js';
import { requires, type Permits } from './authorization.js';
import { svgBase64 } from '../shared/utils/sanitize-svg.js';
import { resourceName } from '../shared/utils/resource-utils.js';
import { coerceToSchema } from '../shared/utils/validate.js';
import {
  parseQueryOptions,
  type QueryOptions,
} from '../state/engine/query-options.js';

/** The result of a report run. */
export interface ReportRun {
  /** The rendered report. */
  content: string;
  /**
   * The exit code of a check report: 0, or a value from 10 to 99. Only check
   * reports have one.
   */
  exitCode?: number;
}

/** In which type of context an operation runs; 'localApp' by default. */
export interface ContextOption {
  context?: Context;
}

/** A graph to render from graph model and graph view resources. */
export interface GraphRequest {
  /** Graph model resource name. */
  model: string;
  /** Graph view resource name. */
  view: string;
  /** Card the graph is drawn for; must exist. */
  cardKey?: string;
  /** Parameters of the view, checked against the view's schema. */
  parameters?: Record<string, unknown>;
}

const workflowGraphHandlebars = createHandlebars();
registerClingoHelpers(workflowGraphHandlebars);
const workflowGraphView = workflowGraphHandlebars.compile<{
  workflow: string;
  currentState?: string;
}>(workflowGraph.view);

/**
 * Queries and logic programs of one handle. Holds no state of its own.
 */
export class Queries {
  /** @internal */
  constructor(
    private checkout: Checkout,
    private readonly permits: Permits,
  ) {}

  /**
   * The project's whole logic program, with a named query first if given.
   * @throws if the query is not a known one.
   */
  @requires('project.read')
  @read
  public async program(query?: string): Promise<string> {
    if (query && !(queries as readonly string[]).includes(query)) {
      throw new DHValidationError(
        `Unknown query '${query}'. Must be one of: ${queries.join(', ')}`,
      );
    }
    return this.checkout.calculationEngine.logicProgram(
      query as QueryName | undefined,
    );
  }

  /**
   * Renders a graph from a graph model and a graph view resource, the way
   * the graph macro does in card content.
   * @param request Model and view resource names, the card the graph is
   *   drawn for (filled into the view's `{{cardKey}}`), and the view's
   *   parameters, checked against the view's schema.
   * @param options.context In which type of context the graph is rendered;
   *   'localApp' by default.
   * @returns sanitized SVG.
   * @throws if a resource or the card does not exist, the parameters do not
   *   validate or the logic program fails.
   */
  @requires('project.read')
  @read
  public async runGraph(
    request: GraphRequest,
    { context = 'localApp' }: ContextOption = {},
  ): Promise<string> {
    const { model, view, cardKey, parameters } = request;
    if (cardKey !== undefined) {
      this.assertCardExists(cardKey);
    }
    const options = validateGraphOptions(this.checkout, {
      ...parameters,
      model,
      view,
    });
    return renderGraph(this.checkout, options, cardKey, context);
  }

  /**
   * Renders the built-in workflow state-machine graph for a single workflow.
   * @param workflowName Fully qualified workflow resource name (e.g. "base/workflows/foo").
   * @param options Optional `currentState` to highlight, and the `context`;
   *   'localApp' by default.
   * @returns base64-encoded sanitized SVG string.
   */
  @requires('project.read')
  @read
  public async runWorkflowGraph(
    workflowName: string,
    options: { currentState?: string } & ContextOption = {},
  ) {
    const view = workflowGraphView({
      workflow: workflowName,
      currentState: options.currentState,
    });
    const svg = await this.checkout.calculationEngine.runGraph(
      workflowGraph.model,
      view,
      options.context ?? 'localApp',
    );
    return svgBase64(svg);
  }

  /**
   * Runs a logic program using clingo.
   * @param query Logic program to be run; a mistake in it is invalid.
   * @param options.context 'localApp' by default.
   * @returns parsed program output
   */
  @requires('project.read')
  @read
  public async runLogicProgram(
    query: string,
    { context = 'localApp' }: ContextOption = {},
  ) {
    return this.checkout.calculationEngine.runLogicProgram(
      query,
      context,
      true,
    );
  }

  /**
   * Solves a logic program and gives every atom it shows, grouped by
   * predicate. Unlike `runLogicProgram`, it reads no query language: what
   * the program shows with `#show` is the answer. Large answers are cut
   * short, and the counts stay complete.
   * @param program Logic program to be solved; a mistake in it is invalid.
   * @param options.context 'localApp' by default.
   */
  @requires('project.read')
  @read
  public async solve(
    program: string,
    { context = 'localApp' }: ContextOption = {},
  ): Promise<ShownAtoms> {
    return groupShownAtoms(
      await this.checkout.calculationEngine.solveProgram(program, context),
    );
  }

  /**
   * Runs a logic program and lists the card and connector rows it returns:
   * the candidates to link a card to. A read, as any logic program is.
   * @param query Logic program to be run
   * @throws DHValidationError if the query language rejects the program.
   */
  @requires('project.read')
  @read
  public async linkCandidates(query: string): Promise<LinkCandidate[]> {
    const { results, error } = await this.runLogicProgram(query);
    if (error) {
      throw new DHValidationError(error);
    }
    return toLinkCandidates(results);
  }

  /**
   * Runs a pre-defined query.
   * @param queryName Name of the query file without extension
   * @param options The query's inputs; see queryOptions for what each
   *   query takes. `context` is 'localApp' by default.
   * @returns parsed program output
   * @throws DHValidationError if the options do not fit the query.
   * @throws CardNotFoundError if a card in the options does not exist.
   */
  @requires('project.read')
  @read
  public async runQuery<T extends QueryName>(
    queryName: T,
    options?: QueryOptions<T> & ContextOption,
  ): Promise<QueryResult<T>[]> {
    const { context = 'localApp', ...inputs } = options ?? {};
    const parsed = parseQueryOptions(queryName, inputs);
    const { cardKey, cardKeys = [] } = parsed as {
      cardKey?: string;
      cardKeys?: string[];
    };
    for (const key of [cardKey ?? [], cardKeys].flat()) {
      this.assertCardExists(key);
    }
    return this.checkout.calculationEngine.runQuery(queryName, context, parsed);
  }

  /**
   * The logic program of a resource.
   * @param name Full resource name.
   */
  @requires('project.read')
  @read
  public async logicProgram(name: string): Promise<string> {
    return this.checkout.calculationEngine.resourceLogicProgram(
      resourceName(name, true),
    );
  }

  /**
   * Runs a report, for a card or without one.
   * @param reportName Name of the report.
   * @param parameters The parameters of the report macro. `cardKey`, when
   *   given, is the card the report runs for; without it, the report has no
   *   card. A string parameter is converted first to the type that the
   *   report schema gives it, such as a number or a boolean.
   * @param options.context 'localApp' by default.
   * @returns The rendered report, and the exit code when the report is a
   *   check (its metadata has `"exitCode": "required"`): the highest value
   *   of the `exitCode` facts of its query.
   * @throws DHValidationError if the report does not exist, the parameters
   *   do not fit its schema, or a check report breaks the exit code rules.
   * @throws CardNotFoundError if the card does not exist.
   */
  @requires('project.read')
  @read
  public async runReport(
    reportName: string,
    parameters: ReportParameters = {},
    { context = 'localApp' }: ContextOption = {},
  ): Promise<ReportRun> {
    if (!reportName) {
      throw new DHValidationError('A report name is required.');
    }
    const { cardKey, ...options } = parameters;
    if (cardKey) {
      this.assertCardExists(cardKey);
    }
    const report = this.checkout.resources
      .reports()
      .find((resource) => resource.data?.name === reportName);
    if (!report) {
      throw new DHValidationError(`Report '${reportName}' does not exist`);
    }
    const [schemaError] = report.exitCodeErrors();
    if (schemaError) {
      throw new DHValidationError(schemaError);
    }
    const { exitCode: required, content: reportContent } = report.show();

    const macroContext = {
      checkout: this.checkout,
      cardKey: cardKey ?? '',
      mode: 'static' as const,
      context,
      // A check report must not pass with a macro error in its output.
      failOnMacroError: required === 'required',
    };
    // The schema checks the card key too, as the report macro does.
    const generated = await new ReportMacro(new TaskQueue()).run(macroContext, {
      ...coerceToSchema(options, reportContent.schema),
      ...(cardKey && { cardKey }),
      name: reportName,
    });
    const exitCode = reportExitCode(
      reportName,
      required === 'required',
      generated.exitCodes,
    );
    const content =
      (await evaluateMacros(generated.content, macroContext)) ?? '';
    return exitCode === undefined ? { content } : { content, exitCode };
  }

  // The card key is pasted into the logic program unquoted, so only a key
  // the project holds may reach it.
  private assertCardExists(cardKey: string) {
    if (!hasCard(this.checkout, cardKey)) {
      throw new CardNotFoundError(cardKey);
    }
  }
}
