// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Workspace } from './api/workspace.js';
import { ExportFormats } from './api/export.js';
import { Validate } from './domain/validation/validate.js';
export { SCHEMA_VERSION } from '@cyberismo/migrations';
export { createProject } from './api/directory/create-project.js';
export {
  localFolder,
  openProjectAt,
  type DirectoryOptions,
} from './api/directory/local-folder.js';
export type { CardSearch } from './api/directory/card-search.js';
export type {
  CalculatedLink,
  RenderStore,
  RenderStoreFactory,
  StoredRender,
} from './infra/render/render-store.js';
export { renameProject } from './api/directory/rename-project.js';
export { migrateProject } from './api/directory/migrate-project.js';
export type { ProjectDirectory } from './api/directory/project-directory.js';
export { noticesFor, type NoticeProvider } from './api/directory/notices.js';
import { macroErrorText, notExportedWarning } from './domain/macros/index.js';
import { validBumps } from './api/versions.js';
import {
  resourceName,
  resourceNameToString,
} from './shared/utils/resource-utils.js';

export {
  Workspace,
  ExportFormats,
  resourceName,
  resourceNameToString,
  Validate,
  macroErrorText,
  notExportedWarning,
  validBumps,
};

export {
  ActionDeniedError,
  ActionFailedError,
  AttachmentNotFoundError,
  CardNotFoundError,
  ContainerMismatchError,
  CycleError,
  DHValidationError,
  DomainError,
  DuplicateCardKeyError,
  MacroError,
  MissingActorError,
  ModuleRequestError,
  PermissionDeniedError,
  ProjectExistsError,
  ProjectNotFoundError,
  ReadOnlyContainerError,
  ResourceNotFoundError,
  SchemaNotFound,
  SearchUnavailableError,
  WorkspaceDisposedError,
} from './shared/exceptions/index.js';
export { AsciidoctorPdfError } from './api/export.js';
export {
  ModuleReplayFailedError,
  ModuleValidationFailedError,
} from './domain/resources/changes/replay/replay.js';
export { errorFunction } from './shared/utils/error-utils.js';
export type { WorkspaceOptions } from './api/workspace.js';
export {
  PERMIT_ALL,
  PERMIT_READ,
  allowedActions,
  allows,
  demand,
  requirementOf,
  type Permits,
} from './api/authorization.js';
export type { CardWrites } from './api/cards/writes.js';
export type { SettingsUpdate } from './api/settings.js';
export type { CardContainer, LinkEnd } from './domain/cards/index.js';
export { linkEnds, linkHolder } from './domain/cards/index.js';
export type { ContextOption, GraphRequest, ReportRun } from './api/queries.js';
export type { ShownAtoms, ShownPredicate } from './domain/queries/index.js';
export {
  queryOptions,
  type QueryOptions,
} from './state/engine/query-options.js';
export { SYSTEM_ACTOR, type CommitIdentity } from './infra/tx/tx-record.js';
export {
  LogicError,
  LogicInternalError,
  LogicInvalidError,
  LogicNonTotalError,
  LogicUnavailableError,
  type CommitOptions,
  type Diagnostic,
  type LogicBackend,
  type LogicBackendFactory,
  type LogicBackendOwner,
  type LogicTransaction,
  type Program,
  type QueryResult as LogicQueryResult,
} from './infra/logic/logic-backend.js';
export { clingoLogicBackend } from './infra/logic/clingo-backend.js';
