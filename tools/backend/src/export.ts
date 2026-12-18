// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import fs from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

import {
  notExportedWarning,
  PERMIT_READ,
  type ProjectDirectory,
  type Workspace,
} from '@cyberismo/data-handler';
import { createApp } from './app.js';
import { MockAuthProvider } from './auth/mock.js';
import type { AccessPolicy } from './auth/policy.js';
import { cp } from 'node:fs/promises';
import { staticFrontendDirRelative } from './utils.js';
import {
  formatProjectErrors,
  type QueryResult,
  type ProjectErrors,
} from '@cyberismo/model';
import { toSSG } from 'hono/ssg';
import type { TreeOptions } from './types.js';

export interface ExportSiteOptions extends TreeOptions {
  defaultProject?: string;
}

/** Warnings of a site export, for one project. */
export interface ProjectWarnings {
  prefix: string;
  warnings: string[];
}

/** The warnings of a site export by project, for printing; none without warnings. */
export function formatExportWarnings(
  warnings: ProjectWarnings[],
): string | undefined {
  if (warnings.length === 0) return undefined;
  return formatProjectErrors(
    warnings.map(({ prefix, warnings }) => ({ prefix, errors: warnings })),
    10,
    'warnings',
  );
}

/**
 * What the static site is built with: it publishes what a reader sees, so
 * every project may only be read, and its project list says so.
 */
const EXPORT_POLICY: AccessPolicy = {
  project: () => PERMIT_READ,
  directory: () => () => false,
};

/** Routes exported per card: data, content and source. */
const CARD_ROUTES_PER_KEY = 3;

const _cardQueryCache = new Map<string, Promise<QueryResult<'card'>[]>>();
const _exportedKeysCache = new Map<string, Promise<Set<string>>>();
const _warnings = new Map<string, Set<string>>();
/** Label for errors from routes that belong to no project. */
const SHARED_ROUTES = '(shared)';
const OVERHEAD_CALLS = 6; // estimated number of overhead calls during export in addition to card exports

/**
 *  DO NO USE DIRECTLY. This resets the callOnce map, allowing you to redo the export.
 * Also resets the card query promise.
 */
export function reset() {
  _cardQueryCache.clear();
  _exportedKeysCache.clear();
  _warnings.clear();
}

/**
 * The keys of the cards a site export holds in a project. Should only be
 * called during static site generation.
 * @param ws - Handle of the project.
 * @param options - The export's tree options.
 */
export async function exportedKeys(
  ws: Workspace,
  options?: TreeOptions,
): Promise<Set<string>> {
  const prefix = ws.settings.prefix;
  if (!_exportedKeysCache.has(prefix)) {
    _exportedKeysCache.set(prefix, treeKeys(ws, options));
  }
  return _exportedKeysCache.get(prefix)!;
}

async function treeKeys(
  ws: Workspace,
  options?: TreeOptions,
): Promise<Set<string>> {
  const keys = new Set<string>();
  const { cardKey, recursive, includeHidden } = options ?? {};
  // An export applies one card key to every project; most do not hold it.
  if (cardKey && !ws.cards.has(cardKey)) {
    return keys;
  }
  const collect = (cards: QueryResult<'tree'>[]) => {
    for (const card of cards) {
      keys.add(card.key);
      collect(card.children ?? []);
    }
  };
  collect(
    await ws.cards.tree({
      context: 'exportedSite',
      cardKey,
      recursive,
      includeHidden,
    }),
  );
  return keys;
}

/**
 * Writes the search index of the project's exported cards to
 * `search/<prefix>.sqlite.gz`, the file the site's search opens. It is
 * gzipped, since many hosts do not compress .sqlite files.
 */
export async function writeSearchIndex(
  ws: Workspace,
  options: TreeOptions,
  exportDir: string,
) {
  const index = await ws.export.searchIndex(await exportedKeys(ws, options));
  const target = join(exportDir, 'search', `${ws.settings.prefix}.sqlite.gz`);
  await fs.mkdir(dirname(target), { recursive: true });
  await fs.writeFile(target, await promisify(gzip)(index));
}

/** Keeps a warning of the running site export; each one is kept once. */
export function addExportWarning(prefix: string, message: string) {
  const warnings = _warnings.get(prefix) ?? new Set<string>();
  warnings.add(message);
  _warnings.set(prefix, warnings);
}

// The links section of an exported card shows a link to a card the site does
// not hold as text.
async function warnLinksOutsideExport(ws: Workspace, options: TreeOptions) {
  let exported: Set<string>;
  let cards: QueryResult<'card'>[];
  try {
    exported = await exportedKeys(ws, options);
    cards = await getCardQueryResult(ws);
  } catch {
    return; // the project's routes have reported the failure
  }
  for (const card of cards) {
    if (!exported.has(card.key)) continue;
    for (const link of card.links) {
      if (!link.connector && !exported.has(link.key)) {
        addExportWarning(ws.settings.prefix, notExportedWarning(link.key));
      }
    }
  }
}

/**
 * Get the card query result for a given card key. Should only be called during
 * static site generation
 * @param ws - Handle of the project.
 * @param cardKey - Key of the card to get the query result for.
 * @returns The card query result for the given card key.
 */
export async function getCardQueryResult(
  ws: Workspace,
  cardKey?: string,
): Promise<QueryResult<'card'>[]> {
  const prefix = ws.settings.prefix;
  if (!_cardQueryCache.has(prefix)) {
    _cardQueryCache.set(
      prefix,
      ws.queries.runQuery('card', { context: 'exportedSite' }),
    );
  }
  return _cardQueryCache.get(prefix)!.then((results) => {
    if (!cardKey) {
      return results;
    }
    const card = results.find((r) => r.key === cardKey);
    if (!card) {
      throw new Error(`Card ${cardKey} not found`);
    }
    return [card];
  });
}

/**
 * Export the site to a given directory.
 * Note: Do not call this function in parallel.
 * @param directory - Directory the exported projects are opened from.
 * @param exportDir - Directory to export to.
 * @param options - Export options.
 * @param options.recursive - Whether to export cards recursively.
 * @param options.cardKey - Key of the card to export. If not provided, all cards will be exported.
 * @param options.includeHidden - Whether to export the hidden cards too; they are marked as hidden, so the site leaves them out of its navigation.
 * @param options.defaultProject - Default project prefix to write into config.json.
 * @param onProgress - Optional progress callback function.
 * @returns Errors that occurred during export, and warnings, such as links to
 * cards the site does not hold, which it shows as text; both grouped by project.
 */
export async function exportSite(
  directory: ProjectDirectory,
  exportDir?: string,
  options?: ExportSiteOptions,
  onProgress?: (current: number, total: number) => void,
): Promise<{ errors: ProjectErrors[]; warnings: ProjectWarnings[] }> {
  exportDir = exportDir || 'static';
  const { defaultProject, ...treeOpts } = options ?? {};
  const opts: TreeOptions = {
    recursive: false,
    ...treeOpts,
  };

  const prefixes = (await directory.list(() => PERMIT_READ)).map(
    (p) => p.prefix,
  );
  if (defaultProject && !prefixes.includes(defaultProject)) {
    throw new Error(
      `Default project '${defaultProject}' is not in the registry. Available: ${prefixes.join(', ')}`,
    );
  }

  if (defaultProject) {
    process.env.CYBERISMO_DEFAULT_PROJECT = defaultProject;
  }

  const app = createApp(
    new MockAuthProvider(),
    directory,
    EXPORT_POLICY,
    opts,
    prefixes,
  );

  // copy whole frontend to the same directory
  await cp(staticFrontendDirRelative, exportDir, { recursive: true });

  reset();

  // estimate total based on the number of cards to export across all projects
  let total = OVERHEAD_CALLS;
  const attachmentsByPrefix = new Map<
    string,
    { ws: Workspace; attachments: { key: string; fileName: string }[] }
  >();
  for (const prefix of prefixes) {
    const ws = await directory.openAsSystem(prefix);
    const exported = await exportedKeys(ws, opts);
    const attachments = (await ws.cards.attachments())
      .filter(({ card }) => exported.has(card))
      .map(({ card, fileName }) => ({ key: card, fileName }));
    attachmentsByPrefix.set(prefix, { ws, attachments });
    total += exported.size * CARD_ROUTES_PER_KEY + attachments.length;
  }

  // One pass per project so an error is attributed to the project whose route
  // produced it (the response itself carries no project). Shared routes get
  // their own pass so each route is emitted exactly once.
  const projectOf = (pathname: string) =>
    prefixes.find((p) => {
      const base = `/api/projects/${p}`;
      return pathname === base || pathname.startsWith(`${base}/`);
    });

  let done = 0;
  onProgress?.(done, total);
  const errors: ProjectErrors[] = [];
  for (const scope of [undefined, ...prefixes]) {
    const scopeErrors: string[] = [];
    await toSSG(app, fs, {
      dir: exportDir,
      // The app limits the requests that run at once (createApp).
      concurrency: Infinity,
      plugins: [
        {
          beforeRequestHook: (req) => {
            const url = new URL(req.url);
            // Skip MCP routes — they require session state and are not part of the static site
            if (url.pathname.startsWith('/mcp')) {
              return false;
            }
            // Skip OIDC/well-known routes — not relevant for static export
            if (url.pathname.startsWith('/.well-known')) {
              return false;
            }
            return projectOf(url.pathname) === scope ? req : false;
          },
          afterResponseHook: async (response) => {
            if (![200, 201, 204].includes(response.status)) {
              const error = await response.json();
              if (
                typeof error === 'object' &&
                error != null &&
                'error' in error &&
                typeof error.error === 'string'
              ) {
                scopeErrors.push(error.error);
              }
              return false; // ignore route
            }
            done++;
            if (done > total) {
              total = done; // adjust total if underestimated
            }
            onProgress?.(done, total);
            return response;
          },
        },
      ],
    });
    // Written directly: toSSG would append an extension derived from the
    // Content-Type, so the files would not land under their own names.
    const project =
      scope === undefined ? undefined : attachmentsByPrefix.get(scope);
    if (scope !== undefined && project) {
      for (const { key, fileName } of project.attachments) {
        try {
          const { fileBuffer } = await project.ws.cards.attachment(
            key,
            fileName,
          );
          const target = join(
            exportDir,
            'api',
            'projects',
            scope,
            'cards',
            key,
            'a',
            fileName,
          );
          await fs.mkdir(dirname(target), { recursive: true });
          await fs.writeFile(target, fileBuffer);
          done++;
          if (done > total) total = done;
          onProgress?.(done, total);
        } catch (error) {
          scopeErrors.push(
            `${key}/${fileName}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      try {
        await writeSearchIndex(project.ws, opts, exportDir);
      } catch (error) {
        scopeErrors.push(
          `Search index: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (scopeErrors.length > 0) {
      errors.push({ prefix: scope ?? SHARED_ROUTES, errors: scopeErrors });
    }
  }
  for (const prefix of prefixes) {
    await warnLinksOutsideExport(await directory.openAsSystem(prefix), opts);
  }
  const warnings = prefixes
    .filter((prefix) => _warnings.has(prefix))
    .map((prefix) => ({ prefix, warnings: [..._warnings.get(prefix)!] }));
  return {
    errors,
    warnings,
  };
}
