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

const SCOPE_PATH = /^\/projects\/([^/]+)(?:\/changesets\/([^/]+))?/;

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** The scope that an app URL is in, or undefined outside every project. */
export function scopeFromPath(pathname: string): Scope | undefined {
  const match = pathname.match(SCOPE_PATH);
  if (!match) return undefined;
  return {
    projectPrefix: decode(match[1]),
    ...(match[2] && { changeSetId: decode(match[2]) }),
  };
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
  const match = pathname.match(SCOPE_PATH);
  const page = match ? pathname.slice(match[0].length) : '';
  return page && page !== '/' ? page : '/cards';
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
