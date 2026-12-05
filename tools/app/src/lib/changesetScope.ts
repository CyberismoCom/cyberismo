// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Where the app reads and writes: the project itself, or one of its
 * changesets. The app follows a changeset only through its URLs, under
 * `/projects/:prefix/changesets/:id/`; a plain project URL is the project.
 */
export interface Scope {
  projectPrefix: string;
  changeSetId?: string;
}

// A query or a fragment can follow the scope in an API path or a link.
const SCOPE_PATH = /^\/projects\/([^/?#]+)(?:\/changesets\/([^/?#]+))?/;

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/**
 * Splits a path under `/projects/` into its scope and the rest of the path
 * after it, such as `/cards/KEY`; undefined for a path outside every
 * project. The path of an API route works too, without its `/api`.
 */
export function splitScopePath(
  path: string,
): { scope: Scope; rest: string } | undefined {
  const match = path.match(SCOPE_PATH);
  if (!match) return undefined;
  return {
    scope: {
      projectPrefix: decode(match[1]),
      ...(match[2] && { changeSetId: decode(match[2]) }),
    },
    rest: path.slice(match[0].length),
  };
}

/** The scope that an app URL is in, or undefined outside every project. */
export function scopeFromPath(pathname: string): Scope | undefined {
  return splitScopePath(pathname)?.scope;
}

/** The app URL that the pages of a scope are under, without a trailing slash. */
export function scopeBasePath(scope: Scope): string {
  const project = `/projects/${encodeURIComponent(scope.projectPrefix)}`;
  return scope.changeSetId
    ? `${project}/changesets/${encodeURIComponent(scope.changeSetId)}`
    : project;
}

/** The URL of the API of a scope: the project's, or the changeset mount. */
export function scopeApiBase(scope: Scope): string {
  return `/api${scopeBasePath(scope)}`;
}

// Pages that only a changeset has; in the project they have no page.
const CHANGESET_ONLY_SECTIONS = new Set(['review']);

/**
 * The page of `pathname` within its scope, such as `/cards/KEY`, or
 * `/cards` when the URL names no page of a scope.
 */
export function pageOfPath(pathname: string): string {
  const page = splitScopePath(pathname)?.rest ?? '';
  return page && page !== '/' ? page : '/cards';
}

// The sections of the pages of a scope.
const SCOPE_SECTIONS = new Set(['cards', 'configuration', 'review']);

/**
 * The URL of a page of the scope under `basePath`, for a page given as the
 * app's links name it, such as `/cards/KEY`. Any other path is returned as
 * it is. A link with it names its scope itself, so that a link in a
 * changeset opened in a new tab or copied stays in the changeset.
 */
export function scopedPath(basePath: string, page: string): string {
  const section = page.split(/[/?#]/)[1];
  return basePath && page.startsWith('/') && SCOPE_SECTIONS.has(section)
    ? `${basePath}${page}`
    : page;
}

/** The card that a page shows, if it is the page of a card. */
export function cardKeyOfPage(page: string): string | undefined {
  const match = page.match(/^\/cards\/([^/]+)\/?$/);
  return match ? decode(match[1]) : undefined;
}

/**
 * The same page as `pathname` in the scope `target`. A page that only a
 * changeset has becomes the cards page of the project.
 */
export function pathInScope(pathname: string, target: Scope): string {
  let page = pageOfPath(pathname);
  const section = page.split('/')[1];
  if (!target.changeSetId && CHANGESET_ONLY_SECTIONS.has(section)) {
    page = '/cards';
  }
  return `${scopeBasePath(target)}${page}`;
}
