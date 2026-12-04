// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  ATTACHMENT_FOLDER,
  CHILDREN_FOLDER,
} from '../../state/cards/card-tree-scan.js';

/** A file of a card, as a path in the project names it. */
export interface CardFile {
  key: string;
  /** Folder of the card, relative to the project, with '/' between folders. */
  folder: string;
  /**
   * 'project' for a card of the project; for a template's card, the folder
   * of the template, such as '.cards/local/templates/page'.
   */
  container: string;
  /** Key of the parent card; unset at the root of the container. */
  parent?: string;
  /**
   * The file inside the card folder, such as 'index.json'; for an
   * attachment, its name.
   */
  file: string;
  attachment: boolean;
}

// Where the cards of a path are kept, and how many segments that takes:
// 'cardRoot', or the 'c' folder of a template of the project or of a module.
function containerOf(
  segments: string[],
): { container: string; length: number } | undefined {
  if (segments[0] === 'cardRoot') {
    return { container: 'project', length: 1 };
  }
  if (segments[0] !== '.cards') {
    return undefined;
  }
  // .cards/local/templates/<name>/c, or .cards/modules/<prefix>/templates/<name>/c
  const at = segments[1] === 'local' ? 2 : segments[1] === 'modules' ? 3 : -1;
  if (
    at < 0 ||
    segments[at] !== 'templates' ||
    segments[at + 2] !== CHILDREN_FOLDER
  ) {
    return undefined;
  }
  return {
    container: segments.slice(0, at + 2).join('/'),
    length: at + 3,
  };
}

/**
 * The card a project file belongs to, and which of its files it is.
 * @param path Path relative to the project, with '/' between folders.
 * @returns undefined for a path that is not a card's file, such as a card
 *   folder itself or a resource file.
 */
export function cardFileOf(path: string): CardFile | undefined {
  const segments = path.split('/');
  const found = containerOf(segments);
  if (!found) {
    return undefined;
  }
  let parent: string | undefined;
  for (let at = found.length; at < segments.length - 1; at += 2) {
    const key = segments[at];
    const next = segments[at + 1];
    const last = at + 1 === segments.length - 1;
    const base = {
      key,
      folder: segments.slice(0, at + 1).join('/'),
      container: found.container,
      ...(parent !== undefined && { parent }),
    };
    if (last) {
      return { ...base, file: next, attachment: false };
    }
    if (next === ATTACHMENT_FOLDER) {
      return {
        ...base,
        file: segments.slice(at + 2).join('/'),
        attachment: true,
      };
    }
    if (next !== CHILDREN_FOLDER) {
      return undefined;
    }
    parent = key;
  }
  return undefined;
}

/** A file of a resource, as a path in the project names it. */
export interface ResourceFile {
  /** Name of the resource: `<prefix>/<type>/<identifier>`. */
  name: string;
  /** Path of the resource relative to the project, without '.json'. */
  folder: string;
  /** Whether the file is the resource's JSON file. */
  json: boolean;
  /** The file relative to its type folder, such as 'page.json'. */
  file: string;
}

/**
 * The resource a project file belongs to: '.cards/local/<type>/<id>.json'
 * and the files in '.cards/local/<type>/<id>/', and the same under
 * '.cards/modules/<prefix>'.
 * @param path Path relative to the project, with '/' between folders.
 * @param prefix Prefix of the project, which owns the local resources.
 * @returns undefined for a path that is not a resource's file.
 */
export function resourceFileOf(
  path: string,
  prefix: string,
): ResourceFile | undefined {
  const segments = path.split('/');
  if (segments[0] !== '.cards') {
    return undefined;
  }
  const local = segments[1] === 'local';
  if (!local && segments[1] !== 'modules') {
    return undefined;
  }
  const at = local ? 2 : 3;
  const owner = local ? prefix : segments[2];
  if (segments.length < at + 2) {
    return undefined;
  }
  const json = segments.length === at + 2;
  const file = segments[at + 1];
  if (json && !file.endsWith('.json')) {
    return undefined;
  }
  const identifier = json ? file.slice(0, -'.json'.length) : file;
  if (identifier === '' || identifier.startsWith('.')) {
    return undefined;
  }
  return {
    name: `${owner}/${segments[at]}/${identifier}`,
    folder: segments
      .slice(0, at + 2)
      .join('/')
      .replace(/\.json$/, ''),
    json,
    file: segments.slice(at + 1).join('/'),
  };
}
