// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { SearchBackend, SearchDocument } from '@cyberismo/model';

import type { RenderStore } from '../../infra/render/render-store.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import { cardDocument } from './documents.js';

/**
 * How many cards one step reads and upserts. Building a document is
 * synchronous work of a few milliseconds, so a step stays short, and the
 * event loop serves others between steps.
 */
const STEP = 25;

// Lets the event loop run what has queued up (requests, timers).
const yieldToEventLoop = () =>
  new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Brings the index of the project up to its cards: builds each project
 * card's document, with its stored render from `renders`, upserts those whose hash the index does not have, and
 * removes the cards the project no longer holds. Template cards and the
 * cards of modules are not indexed. Cheap when nothing changed: only the
 * hashes are compared. The stored renders of cards the project no longer
 * holds go too. It reads the cards a step at a time, each under
 * its own read lock, so writes and other work go on in between; a card
 * written meanwhile may be indexed as it was before the write, and the
 * caller indexes it again after (ProjectIndexer).
 * @returns The hash of each card indexed, by key.
 */
export async function catchUp(
  checkout: Checkout,
  backend: SearchBackend,
  renders: RenderStore,
): Promise<Map<string, string>> {
  const project = checkout.projectPrefix;
  // What is left in it once the walk is done is gone from the project.
  const known = await backend.knownHashes(project);
  const stored = await renders.all();
  const keys = await checkout.lock.read(async () =>
    checkout.cardTree.cards().map((card) => card.key),
  );
  const seen = new Map<string, string>();
  for (let i = 0; i < keys.length; i += STEP) {
    if (i > 0) await yieldToEventLoop();
    const changed = await checkout.lock.read(async () => {
      const out: SearchDocument[] = [];
      for (const key of keys.slice(i, i + STEP)) {
        // A card removed since the walk began stays in `known`, to go.
        if (!checkout.cardTree.has(key)) continue;
        const { document } = await cardDocument(
          checkout,
          checkout.cardTree.card(key),
          stored.get(key),
        );
        if (known.get(key) !== document.hash) out.push(document);
        known.delete(key);
        seen.set(key, document.hash);
      }
      return out;
    });
    if (changed.length > 0) await backend.upsert(changed);
  }
  await backend.remove([...known.keys()].map((key) => ({ project, key })));
  await renders.remove([...stored.keys()].filter((key) => !seen.has(key)));
  return seen;
}
