// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { SearchBackend, SearchDocument } from '@cyberismo/model';

import type { Checkout } from '../../state/checkout/checkout.js';
import { cardDocument } from './documents.js';

/** How many documents one upsert takes: each is one write transaction, so searches wait no longer than one batch. */
const BATCH = 200;

/**
 * Brings the index of the project up to its cards: builds each project
 * card's document, upserts those whose hash the index does not have, and
 * removes the cards the project no longer holds. Template cards and the
 * cards of modules are not indexed. Cheap when nothing changed: only the
 * hashes are compared.
 */
export async function catchUp(
  checkout: Checkout,
  backend: SearchBackend,
): Promise<void> {
  const project = checkout.projectPrefix;
  // What is left in it once the walk is done is gone from the project.
  const known = await backend.knownHashes(project);
  const changed = await checkout.lock.read(async () => {
    const out: SearchDocument[] = [];
    for (const card of checkout.cardTree.cards()) {
      const { document } = await cardDocument(checkout, card);
      if (known.get(card.key) !== document.hash) out.push(document);
      known.delete(card.key);
    }
    return out;
  });
  for (let i = 0; i < changed.length; i += BATCH)
    await backend.upsert(changed.slice(i, i + BATCH));
  await backend.remove([...known.keys()].map((key) => ({ project, key })));
}
