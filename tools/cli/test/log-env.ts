// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The environment of a CLI process that keeps its logs under `state`, so
 * that a test reads only the records it makes.
 */
export function logEnv(state: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    XDG_STATE_HOME: state,
    LOCALAPPDATA: state,
    // macOS keeps logs under the home folder.
    ...(process.platform === 'darwin' && { HOME: state }),
  };
}
