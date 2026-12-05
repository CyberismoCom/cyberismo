// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import path from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import type { ChangeSetOptions } from '@cyberismo/data-handler';

/**
 * The static frontend directory. The single-binary build points
 * CYBERISMO_PUBLIC_DIR at its embedded copy.
 */
export const staticFrontendDir =
  process.env.CYBERISMO_PUBLIC_DIR ||
  path.resolve(import.meta.dirname, 'public');

/**
 * The relative path to the static frontend directory.
 */
export const staticFrontendDirRelative = path.relative(
  process.cwd(),
  staticFrontendDir,
);

/**
 * Starts the server, moving to the next port while the current one is taken.
 * The bind itself is the check, so a port can't be taken between check and use.
 * @param fetch - Request handler.
 * @param port - The first port to try.
 * @param host - The host to bind.
 * @param maxPort - The last port to try; defaults to `port` (no retry).
 * @returns The listening server and the port it bound.
 */
export function listen(
  fetch: Parameters<typeof serve>[0]['fetch'],
  port: number,
  host: string,
  maxPort: number = port,
): Promise<{ server: ServerType; port: number }> {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch, port, hostname: host }, (info) =>
      resolve({ server, port: info.port }),
    );
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && port < maxPort) {
        console.log(`Port ${port} is already in use, trying next port...`);
        resolve(listen(fetch, port + 1, host, maxPort));
      } else {
        reject(err);
      }
    });
  });
}

export function gitOptionsFromEnv(): {
  autocommit: boolean;
  autopush: boolean;
} {
  return {
    autocommit: process.env.CYBERISMO_AUTOCOMMIT === 'true',
    autopush: process.env.CYBERISMO_AUTOPUSH === 'true',
  };
}

/**
 * Where changeset worktrees go, how many changesets stay open, and whether
 * their writes are pushed, from the environment:
 * - CYBERISMO_CHANGESETS_DIR: the folder for worktrees; the data handler's
 *   default when unset. A relative path is taken from the working folder.
 *   A folder set here that cannot be used stops the projects from opening,
 *   where the default only turns changesets off.
 * - CYBERISMO_CHANGESETS_MAX_OPEN: a positive integer; 3 when unset.
 * - CYBERISMO_CHANGESETS_AUTOPUSH: 'true' or 'false'; off when unset.
 * An empty value counts as unset.
 * @throws if a value is not one of these, naming the variable.
 */
export function changeSetOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): ChangeSetOptions {
  const dir = env.CYBERISMO_CHANGESETS_DIR?.trim();
  const maxOpen = env.CYBERISMO_CHANGESETS_MAX_OPEN?.trim();
  const autopush = env.CYBERISMO_CHANGESETS_AUTOPUSH?.trim();
  if (
    maxOpen &&
    !(/^[1-9][0-9]*$/.test(maxOpen) && Number.isSafeInteger(Number(maxOpen)))
  ) {
    throw new Error(
      `CYBERISMO_CHANGESETS_MAX_OPEN must be a positive integer, not '${maxOpen}'`,
    );
  }
  if (autopush && autopush !== 'true' && autopush !== 'false') {
    throw new Error(
      `CYBERISMO_CHANGESETS_AUTOPUSH must be 'true' or 'false', not '${autopush}'`,
    );
  }
  return {
    ...(dir && { dir: path.resolve(dir) }),
    ...(maxOpen && { maxOpen: Number(maxOpen) }),
    ...(autopush && { autopush: autopush === 'true' }),
  };
}
