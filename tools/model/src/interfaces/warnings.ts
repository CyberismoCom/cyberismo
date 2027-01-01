// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** What an operation that succeeded left out or could not do. */
export const WARNING_CODES = [
  // Creating a project
  'gitignore-not-written',
  'hub-not-fetched',
  // Importing cards from CSV
  'csv-row-skipped',
  'label-not-added',
  // Changing a field type's data type
  'field-value-not-converted',
  'card-not-updated',
  // Changing a card type's workflow
  'workflow-state-not-mapped',
  // Opening the projects of a folder
  'invalid-project-folder',
  'duplicate-project-prefix',
  // Exporting
  'card-not-exported',
  'xref-unresolved',
  'xref-anchor-dropped',
  'mermaid-cli-missing',
  'mermaid-not-rendered',
  'pdf-rendering',
] as const;

export type WarningCode = (typeof WARNING_CODES)[number];

/**
 * A warning an operation returns with its result, for the caller to show the
 * user. Shaped like an error body.
 */
export interface Warning {
  code: WarningCode;
  message: string;
  details?: Record<string, unknown>;
}

/** A warning as a line for a terminal. */
export function formatWarning(warning: Warning): string {
  return `Warning: ${warning.message}`;
}
