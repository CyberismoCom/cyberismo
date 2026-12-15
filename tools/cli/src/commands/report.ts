// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { stat, writeFile } from 'node:fs/promises';

import { type Command, Option } from 'commander';
import { readJsonFile } from '@cyberismo/data-handler/utils/json';
import type { Context, ReportParameters } from '@cyberismo/model';

import { CommandWithPath, contextOption } from '../lib/args.js';
import { fail, onProject } from '../lib/errors.js';
import { printResult } from '../lib/output.js';
import type { ReportCommandOptions } from '../options.js';

// Collects the repeated `--param key=value` options.
function collectParam(
  value: string,
  previous: Record<string, string> = {},
): Record<string, string> {
  const separator = value.indexOf('=');
  if (separator <= 0) {
    fail(`Invalid parameter '${value}': use the form key=value`);
  }
  const key = value.slice(0, separator);
  if (key === 'cardKey' || key === 'name') {
    fail(
      `Invalid parameter '${key}': ${key === 'cardKey' ? 'use --card' : 'give the report name as the first argument'}`,
    );
  }
  return { ...previous, [key]: value.slice(separator + 1) };
}

// Whether the argument names a parameters file, the old form of the command.
async function isParametersFile(argument: string): Promise<boolean> {
  try {
    return (await stat(argument)).isFile();
  } catch {
    return false;
  }
}

// The report name and parameters, from a parameters file or the options.
async function reportRequest(
  report: string,
  options: ReportCommandOptions,
): Promise<{ name: string; parameters: ReportParameters }> {
  if (await isParametersFile(report)) {
    if (options.param || options.card) {
      fail('--param and --card cannot be used with a parameters file');
    }
    const file = await readJsonFile(report);
    if (!file?.name) {
      fail('The parameters file must include a "name" field (report name).');
    }
    return { name: file.name, parameters: file.parameters ?? {} };
  }
  return {
    name: report,
    parameters: {
      ...options.param,
      ...(options.card && { cardKey: options.card }),
    },
  };
}

export function registerReport(program: Command) {
  // Report command
  const reportCmd = new CommandWithPath('report')
    .description('Runs a report')
    .addHelpText(
      'after',
      `
A check report has "exitCode": "required" in its metadata. Its query emits
exitCode(Code) facts, and the command exits with the highest code: 0, or a
value from 10 to 99. A tool error exits with 1.

Examples:
  cyberismo report test/reports/releaseCheck --param version=1.4.0 > check.xml
  cyberismo report test/reports/children --card test_abcd1234 out.adoc
  cyberismo report parameters.json`,
    )
    .argument(
      '<report>',
      'Report name, or the path to a parameters file that defines the report and its parameters',
    )
    .argument(
      '[output]',
      'Optional output file; if omitted output will be directed to stdout',
    )
    .addOption(
      new Option(
        '--param <key=value>',
        'Report parameter; repeat for each parameter. The report schema converts numbers and booleans.',
      ).argParser(collectParam),
    )
    .addOption(new Option('--card <cardKey>', 'Card to run the report for'))
    .addOption(contextOption);
  program.addCommand(reportCmd);
  reportCmd.action(
    async (report: string, output: string, options: ReportCommandOptions) => {
      const { text, exitCode } = await onProject(
        Object.assign({}, options, program.opts()),
        async (ws) => {
          const { name, parameters } = await reportRequest(report, options);
          const result = await ws.queries.runReport(name, parameters, {
            context: (options.context || 'commandLine') as Context,
          });
          if (output) {
            try {
              await writeFile(output, result.content, 'utf-8');
            } catch (error) {
              if (error instanceof Error) {
                throw new Error(
                  `Failed to write report to ${output}: ${error.message}`,
                  { cause: error },
                );
              }
            }
            return { text: '', exitCode: result.exitCode };
          }
          return {
            text: result.content || 'No report results',
            exitCode: result.exitCode,
          };
        },
      );
      printResult(text);
      if (exitCode) {
        process.exitCode = exitCode;
      }
    },
  );
}
