// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { LogicUnavailableError } from '../../infra/logic/logic-backend.js';
import {
  MacroFailsCheckError,
  MacroNeedsCardError,
} from '../../shared/exceptions/index.js';

/**
 * Whether an error is not the failure of one macro, so that it fails the
 * whole render: the logic backend cannot answer now, a macro needs a card
 * and the render has none, or a macro failed in a check report.
 * @param error The error
 */
export function failsWholeRender(
  error: unknown,
): error is LogicUnavailableError | MacroNeedsCardError | MacroFailsCheckError {
  return (
    error instanceof LogicUnavailableError ||
    error instanceof MacroNeedsCardError ||
    error instanceof MacroFailsCheckError
  );
}
