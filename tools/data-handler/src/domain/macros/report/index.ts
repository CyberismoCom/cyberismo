// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { validateMacroContent } from '../registry.js';

import type { MacroGenerationContext } from '../../../shared/interfaces/macros.js';
import macroMetadata from '@cyberismo/model/macros/report/metadata';
import BaseMacro from '../base-macro.js';
import { validateJson } from '../../../shared/utils/validate.js';
import type TaskQueue from '../task-queue.js';
import { generateReport, type GeneratedReport } from '../../queries/report.js';
import {
  LogicError,
  LogicUnavailableError,
} from '../../../infra/logic/logic-backend.js';
import type { ReportOptions } from '@cyberismo/model';
import { MacroNeedsCardError } from '../../../shared/exceptions/index.js';

class ReportMacro extends BaseMacro {
  constructor(tasks: TaskQueue) {
    super(macroMetadata, tasks);
  }
  handleValidate = (_: MacroGenerationContext, input: unknown) => {
    this.validate(input);
  };

  handleStatic = async (context: MacroGenerationContext, data: unknown) =>
    (await this.run(context, data)).content;

  /**
   * Renders the report, and returns the exit codes that its query emitted
   * too. An empty card key in the context means that there is no card: the
   * options then have no `cardKey`, so a query that uses it fails.
   */
  run = async (
    context: MacroGenerationContext,
    data: unknown,
  ): Promise<GeneratedReport> => {
    const options = this.validate(data);
    const report = context.checkout.resources
      .byType(options.name, 'reports')
      .show();

    if (report.content.schema) {
      validateJson(options, {
        schema: report.content.schema,
      });
    }
    try {
      return await generateReport({
        calculate: context.checkout.calculationEngine,
        contentTemplate: report.content.contentTemplate,
        queryTemplate: report.content.queryTemplate,
        options: {
          ...(context.cardKey && { cardKey: context.cardKey }),
          ...options,
        },
        context: context.context,
        // Only an injected render shows action buttons.
        action:
          context.mode === 'inject' && context.parts
            ? { cardKey: context.cardKey, parts: context.parts }
            : undefined,
      });
    } catch (error) {
      // The query is rendered in strict mode, so it fails on a missing card.
      if (
        !context.cardKey &&
        error instanceof Error &&
        /"cardKey" not defined/.test(error.message)
      ) {
        // As for the field and image macros, this fails the whole render,
        // also when the report is nested in the content of another report.
        throw new MacroNeedsCardError(
          'report',
          `Report '${options.name}' needs a card, but it runs without one`,
        );
      }
      // A backend that cannot answer now fails the whole render.
      if (
        error instanceof LogicError &&
        !(error instanceof LogicUnavailableError)
      ) {
        throw new Error(
          `Error running logic program in report '${options.name}':${error.errors.join('\n')}`,
          { cause: error },
        );
      }
      throw error;
    }
  };

  protected override handleText = this.handleStatic;

  private validate(data: unknown): ReportOptions {
    return validateMacroContent<ReportOptions>(this.metadata, data);
  }
}

export default ReportMacro;
