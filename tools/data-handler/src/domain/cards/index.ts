// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** The door of this domain: api/ imports it only through here. */

export {
  addAttachment,
  addAttachments,
  removeAttachment,
  renameCardAttachment,
} from './attachments.js';
export {
  assertInContainer,
  containerOf,
  type CardContainer,
} from './container.js';
export { removeCard } from './delete.js';
export { importCsv, type CsvImportResult } from './import-csv.js';
export { addCards, createCard } from './instantiate.js';
export {
  moveCard,
  rankAfter,
  rankAt,
  rankFirst,
  rebalanceProject,
  rebalanceTemplates,
  rebalanceUnder,
} from './move.js';
export {
  attachment,
  attachments,
  cardsByKeys,
  findCard,
  hasCard,
  labels,
  listCards,
  rootCards,
  templateCardTrees,
  visibleCardTree,
  type CardTreeOptions,
} from './read.js';
export { performTransition } from './transition.js';
export {
  cardView,
  cardViews,
  renderCardContent,
  type CardContentOptions,
} from './view.js';
export {
  addLabel,
  addLink,
  editCardContent,
  editCardMetadata,
  editLink,
  linkEnds,
  linkHolder,
  removeLabel,
  removeLink,
  updateCardMetadata,
} from './update.js';
export type { LinkEnd } from './update.js';
