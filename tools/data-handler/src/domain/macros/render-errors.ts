// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { LogicUnavailableError } from '../../infra/logic/logic-backend.js';
import { MacroNeedsCardError } from '../../shared/exceptions/index.js';

/**
 * Whether an error is not the failure of one macro, so that it fails the
 * whole render: the logic backend cannot answer now, or a macro needs a card
 * and the render has none.
 * @param error The error
 */
export function failsWholeRender(
  error: unknown,
): error is LogicUnavailableError | MacroNeedsCardError {
  return (
    error instanceof LogicUnavailableError ||
    error instanceof MacroNeedsCardError
  );
}
