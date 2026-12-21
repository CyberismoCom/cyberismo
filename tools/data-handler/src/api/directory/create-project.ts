// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { join, resolve } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

import { DEFAULT_HUB } from '@cyberismo/assets';
import { SCHEMA_VERSION } from '@cyberismo/migrations';
import type {
  ActorRef,
  CreateProjectParams,
  CreateProjectResult,
  ProjectFile,
  Warning,
} from '@cyberismo/model';
import { getLogger, withLogContext } from '@cyberismo/node-common/log';
import { Validate } from '../../domain/validation/index.js';
import {
  Checkout,
  type CheckoutOptions,
} from '../../state/checkout/checkout.js';
import { errorFunction, hasCode } from '../../shared/utils/error-utils.js';
import { isValidFolderName } from '../../shared/utils/file-utils.js';
import { GitManager } from '../../infra/git/git-manager.js';
import { writeJsonFile } from '../../shared/utils/json.js';
import type { CommitIdentity } from '../../infra/tx/tx-record.js';
import { Workspace } from '../workspace.js';
import { demand, PERMIT_ALL, type Permits } from '../authorization.js';

const logger = getLogger({ module: 'createProject' });

// todo: Is there a easy to way to make JSON schema into a TypeScript interface/type?
//       Check this out: https://www.npmjs.com/package/json-schema-to-ts

const JSONFileContent: ProjectFile[] = [
  {
    path: '.cards/local',
    content: [{ id: 'cardsConfigSchema', version: 1 }],
    name: Checkout.schemaContentFile,
  },
  {
    path: '.cards/local',
    content: {
      schemaVersion: SCHEMA_VERSION,
      cardKeyPrefix: '$PROJECT-PREFIX',
      name: '$PROJECT-NAME',
      description: '',
      modules: [],
      hubs: [],
    },
    name: Checkout.projectConfigFileName,
  },
];

const gitIgnoreContent: string[] = [
  '.calc',
  '.asciidoctor',
  '.vscode',
  '*.html',
  '*.pdf',
  '*.puml',
  '**/.DS_Store',
  '*-debug.log',
  '*-error.log',
  '.temp',
  '.logs',
  '.cache',
];

/**
 * Creates a project at `projectPath` as the actor: its files, a repository
 * with an initial commit, and unless `params.skipDefaultHub` the default hub
 * and its module list.
 * @param permits The host's policy for the actor; needs 'projects.create'.
 * @param identity Git author of the actor's commits; unset makes the initial
 *   commit the Cyberismo Bot's.
 * @throws ActionDeniedError if `permits` do not allow it.
 * @throws if `params` or the path is invalid, a project is there already, or
 *   git is not installed (the project's files are then left in place).
 */
export async function createProject(
  projectPath: string,
  params: CreateProjectParams,
  actor: ActorRef,
  permits: Permits,
  identity?: CommitIdentity,
  options?: Omit<CheckoutOptions, 'watchResourceChanges'>,
): Promise<CreateProjectResult> {
  demand(permits, { action: 'projects.create' });
  const { result } = await createAndOpen(
    projectPath,
    params,
    actor,
    identity,
    options,
  );
  return result;
}

/**
 * As `createProject`, leaving the new project's checkout to the caller, who
 * has checked that the actor may create it.
 */
export function createAndOpen(
  projectPath: string,
  params: CreateProjectParams,
  actor: ActorRef,
  identity?: CommitIdentity,
  options?: CheckoutOptions,
): Promise<{ checkout: Checkout; result: CreateProjectResult }> {
  // What creating logs belongs to the new project, as in openFolder.
  return withLogContext({ project: params.prefix }, () =>
    createAndOpenProject(projectPath, params, actor, identity, options),
  );
}

async function createAndOpenProject(
  projectPath: string,
  params: CreateProjectParams,
  actor: ActorRef,
  identity?: CommitIdentity,
  options?: CheckoutOptions,
): Promise<{ checkout: Checkout; result: CreateProjectResult }> {
  const path = resolve(projectPath);
  const fileWarnings = await writeProjectFiles(path, params);
  // Before the checkout opens: with autocommit it would make the initial
  // commit itself, without the actor's identity.
  try {
    await new GitManager(path).initialize(identity);
  } catch (error) {
    if (errorFunction(error).includes('ENOENT')) {
      throw new Error(
        'git is required to create a project, but it was not found. Install git and make sure it is on PATH.',
        { cause: error },
      );
    }
    throw error;
  }
  const checkout = await Checkout.open(path, options);

  const outcome = params.skipDefaultHub
    ? { failures: [], warnings: [] }
    : // Part of creating the project, which the actor was allowed.
      await addDefaultHub(
        Workspace.over(checkout, actor, PERMIT_ALL, identity),
      );
  return {
    checkout,
    result: {
      path,
      prefix: params.prefix,
      failures: outcome.failures,
      warnings: [...fileWarnings, ...outcome.warnings],
    },
  };
}

// Adds the default hub and fetches its module list.
async function addDefaultHub(
  ws: Workspace,
): Promise<Pick<CreateProjectResult, 'failures' | 'warnings'>> {
  try {
    await ws.settings.hubs.add(DEFAULT_HUB);
  } catch (error) {
    return {
      failures: [`Could not add default hub - ${errorFunction(error)}`],
      warnings: [],
    };
  }
  try {
    const unread = await ws.modules.fetchHubs();
    return {
      failures: [],
      warnings: unread.map((hub) => ({
        code: 'hub-not-fetched',
        message: `Could not fetch hub data - ${hub.location}: ${hub.message}`,
        details: { location: hub.location },
      })),
    };
  } catch (error) {
    // The error can name server paths, which the warning's reader must not see.
    logger.warn(error, 'Could not fetch hub data');
    return {
      failures: [],
      warnings: [
        {
          code: 'hub-not-fetched',
          message: `Could not fetch hub data - ${hasCode(error) ? error.code : 'unknown error'}`,
        },
      ],
    };
  }
}

// Writes a new project's files at `projectPath`; returns a warning for a
// file that could not be written but does not stop the project from working.
async function writeProjectFiles(
  projectPath: string,
  params: CreateProjectParams,
): Promise<Warning[]> {
  const {
    prefix: projectPrefix,
    name: projectName,
    category: projectCategory,
    description: projectDescription,
  } = params;
  // No lock required, since we are creating a new project
  projectPath = resolve(projectPath);

  if (!projectPath) {
    throw new Error('Cannot create project without a path');
  }

  const projectFolders: string[] = ['.cards/local', 'cardRoot'];

  if (!isValidFolderName(projectPath)) {
    throw new Error(
      `Input validation error: folder name '${projectPath}' is invalid`,
    );
  }

  if (
    projectPrefix === undefined ||
    projectPrefix.length < 3 ||
    projectPrefix.length > 10
  ) {
    throw new Error(
      `Input validation error: prefix must be from 3 to 10 characters long. '${projectPrefix}' does not fulfill the condition.`,
    );
  }
  if (!Validate.isValidProjectName(projectName)) {
    throw new Error(
      `Input validation error: invalid project name '${projectName}'`,
    );
  }
  if (!Validate.validatePrefix(projectPrefix)) {
    throw new Error(
      `Input validation error: invalid prefix '${projectPrefix}'`,
    );
  }

  if (Checkout.isCreated(projectPath)) {
    throw new Error('Project already exists');
  }

  if (!Validate.isValidProjectName(projectName)) {
    throw new Error(
      `Input validation error: invalid project name '${projectName}'`,
    );
  }

  await mkdir(projectPath, { recursive: true }).then(async () => {
    return await Promise.all(
      projectFolders.map((folder) =>
        mkdir(`${projectPath}/${folder}`, { recursive: true }),
      ),
    );
  });

  await Promise.all(
    // Deep clone to avoid mutating the static template
    structuredClone(JSONFileContent).map(async (entry: ProjectFile) => {
      if ('cardKeyPrefix' in entry.content) {
        if (entry.content.cardKeyPrefix.includes('$PROJECT-PREFIX')) {
          entry.content.cardKeyPrefix = projectPrefix.toLowerCase();
        }
        if (entry.content.name.includes('$PROJECT-NAME')) {
          entry.content.name = projectName;
        }
        if (projectCategory) {
          entry.content.category = projectCategory;
        }
        if (projectDescription) {
          entry.content.description = projectDescription;
        }
      }
      await writeJsonFile(
        join(projectPath, entry.path, entry.name),
        entry.content,
      );
    }),
  );

  try {
    await writeFile(
      join(projectPath, '.gitignore'),
      gitIgnoreContent.join('\n') + '\n',
    );
  } catch (error) {
    // The error can name server paths, which the warning's reader must not see.
    logger.warn(error, 'Could not write .gitignore');
    return [
      {
        code: 'gitignore-not-written',
        message: `Could not write .gitignore - ${hasCode(error) ? error.code : 'unknown error'}`,
      },
    ];
  }
  return [];
}
