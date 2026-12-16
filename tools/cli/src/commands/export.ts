// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdir, truncate, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import cliProgress from 'cli-progress';
import { Argument, InvalidArgumentError, type Command } from 'commander';

import { exportSite, formatExportWarnings } from '@cyberismo/backend';
import { formatProjectErrors, MAX_TOC_LEVELS } from '@cyberismo/model';
import {
  AsciidoctorPdfError,
  ExportFormats,
  localFolder,
  PERMIT_READ,
  type Workspace,
} from '@cyberismo/data-handler';
import type { AdocFiles } from '@cyberismo/model';

import { CommandWithPath } from '../lib/args.js';
import { onProject } from '../lib/errors.js';
import { handleResponse, printResult } from '../lib/output.js';
import type { ExportCommandOptions } from '../options.js';

// Writes the PDF of a card (or the project) to 'destination'.
async function exportPdf(
  ws: Workspace,
  destination: string,
  cardKey: string | undefined,
  options: ExportCommandOptions,
): Promise<string> {
  let rendered;
  try {
    // 'version' is read rather than '--doc-version', kept as it was under
    // the dispatcher.
    rendered = await ws.export.pdf({
      title: options.title,
      name: options.name,
      version: options.version,
      revremark: options.revremark,
      cardKey,
      recursive: options.recursive,
      includeHidden: options.includeHidden,
      date: options.date,
      showMetadata: options.metadata,
      tocLevels: options.tocLevels,
    });
  } catch (error) {
    if (error instanceof AsciidoctorPdfError) {
      throw new Error([error.message, ...error.diagnostics].join('\n'), {
        cause: error,
      });
    }
    throw error;
  }
  const { pdf, warnings } = rendered;
  await writeFile(destination, pdf);
  return `Content exported as PDF to ${destination}${warningSummary(warnings.length)}`;
}

// The --toc-levels value: a whole number from 1 to MAX_TOC_LEVELS.
function parseTocLevels(value: string): number {
  const levels = Number(value);
  if (!/^\d+$/.test(value) || levels < 1 || levels > MAX_TOC_LEVELS) {
    throw new InvalidArgumentError(
      `Must be a whole number from 1 to ${MAX_TOC_LEVELS}.`,
    );
  }
  return levels;
}

// ' with N rendering warnings' (or another kind), or nothing when there are none.
function warningSummary(count: number, kind = 'rendering warning'): string {
  return count === 1
    ? ` with 1 ${kind}`
    : count > 1
      ? ` with ${count} ${kind}s`
      : '';
}

// Writes the AsciiDoc export of a card (or the project) into 'destination'.
async function exportAdoc(
  ws: Workspace,
  destination: string,
  cardKey: string | undefined,
  includeHidden: boolean | undefined,
): Promise<string> {
  const files: AdocFiles = await ws.export.adoc(cardKey, { includeHidden });
  // The document's imagesdir exists even when no card has attachments.
  await mkdir(join(destination, 'a'), { recursive: true });
  const document = join(destination, 'index.adoc');
  let message: string;
  try {
    await truncate(document, 0);
    message = `Using existing output file '${document}'`;
  } catch {
    message = `Creating output file '${document}'`;
  }
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(destination, path)), { recursive: true });
    await writeFile(join(destination, path), content);
  }
  return message;
}

export function registerExport(program: Command) {
  // Export command
  const exportCmd = new CommandWithPath('export').description(
    'Export a project or a card',
  );
  program.addCommand(exportCmd);
  exportCmd
    .addArgument(
      new Argument('<format>', 'Export format').choices(
        Object.values(ExportFormats),
      ),
    )
    .argument('<output>', 'Output path')
    .argument(
      '[cardKey]',
      'Export a specific card by card key. If omitted, exports the whole site.',
    )
    .option(
      '-r, --recursive',
      'Export cards under the specified card recursively',
    )
    .option(
      '--include-hidden',
      'Export the cards hidden from the tree view too; a pdf leaves them out of its table of contents and a site out of its navigation. From a card, a pdf or site export needs -r to hold its descendants',
    )
    .option(
      '-t, --title [title]',
      'Title of the exported document(pdf export only)',
    )
    .option(
      '-n, --name [name]',
      'Name of the exported document(pdf export only)',
    )
    .option(
      '-d, --date [date]',
      'Date of the exported document(pdf export only)',
    )
    .option(
      '--doc-version [version]',
      'Version of the exported document(pdf export only)',
    )
    .option(
      '-m, --revremark [revremark]',
      'Revision remark of the exported document(pdf export only)',
    )
    .option(
      '--no-metadata',
      'Leave out the metadata table of each card(pdf export only)',
    )
    .option(
      '--toc-levels <levels>',
      `Section levels in the table of contents, 1 to ${MAX_TOC_LEVELS} (pdf export only)`,
      parseTocLevels,
    )
    .option(
      '--default-project <prefix>',
      'Default project prefix for exported site (site export only)',
    )
    .action(
      async (
        format: string,
        output: ExportFormats,
        cardKey: string,
        options: ExportCommandOptions,
      ) => {
        if (format === 'site') {
          const progress = new cliProgress.SingleBar(
            {},
            cliProgress.Presets.shades_classic,
          );
          try {
            const projectPath = options.projectPath
              ? resolve(options.projectPath)
              : process.cwd();
            const { directory, failed } = await localFolder(projectPath);
            const projects = await directory.list(() => PERMIT_READ);
            if (projects.length === 0 && failed.length === 0) {
              handleResponse({
                statusCode: 400,
                message: `No projects found in '${projectPath}'.`,
              });
              return;
            }
            const defaultProjectFailed = failed.some(
              (f) => f.prefix === options.defaultProject,
            );
            if (projects.length === 0 || defaultProjectFailed) {
              handleResponse({
                statusCode: 500,
                message: `Export failed:\n${formatProjectErrors(failed)}`,
              });
              return;
            }
            const { errors: exportErrors, warnings } = await exportSite(
              directory,
              output,
              {
                recursive: options.recursive,
                cardKey: cardKey,
                includeHidden: options.includeHidden,
                defaultProject: options.defaultProject,
              },
              (current?: number, total?: number) => {
                if (!progress.isActive && total !== undefined) {
                  progress.start(total, 0);
                }
                if (total !== undefined && progress.getTotal() !== total) {
                  progress.setTotal(total);
                }
                if (current !== undefined) {
                  progress.update(current);
                }
              },
            );
            progress.stop();
            const warningText = formatExportWarnings(warnings);
            if (warningText) {
              console.warn(warningText);
            }
            const errors = [...failed, ...exportErrors];
            if (errors.length > 0) {
              handleResponse({
                statusCode: 500,
                message: `Export completed with errors:\n${formatProjectErrors(errors)}`,
              });
              return;
            }
            const warningCount = warnings.reduce(
              (count, project) => count + project.warnings.length,
              0,
            );
            console.log(
              `Exported site to ${output}${warningSummary(warningCount, 'warning')}`,
            );
            console.log(`Run 'cyberismo preview ${output}' to view the site`);
            return;
          } catch (e) {
            handleResponse({
              statusCode: 500,
              message: e instanceof Error ? e.message : String(e),
            });
          } finally {
            progress.stop();
          }
        }
        const merged = Object.assign({}, options, program.opts());
        printResult(
          await onProject(merged, (ws) =>
            format === 'pdf'
              ? exportPdf(ws, output, cardKey, merged)
              : exportAdoc(ws, output, cardKey, merged.includeHidden),
          ),
        );
      },
    );
}
