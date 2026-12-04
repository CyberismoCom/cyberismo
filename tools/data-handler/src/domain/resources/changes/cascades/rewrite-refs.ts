// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { ResourcesFrom } from '../../../../state/resources/resources-from.js';
import { filename } from '@cyberismo/model';

import type { Checkout } from '../../../../state/checkout/checkout.js';
import { updateCardContent } from '../../../cards/update.js';
import { settleAll } from '../../../../shared/utils/settle.js';

// A resource name in text: `from` where it is not part of a longer name, so
// renaming 'p/calculations/test' leaves 'p/calculations/testing' alone. A
// name is letters, digits, '_', '-' and '.' (dots may repeat); a single '.'
// followed by none of those ends a sentence, not a name.
function nameIn(from: string): RegExp {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w.-])${escaped}(?![\\w-]|\\.[\\w.-])`, 'g');
}

/** `text` with every reference to the resource `from` renamed to `to`. */
export function renameRefs(text: string, from: string, to: string): string {
  return text.replace(nameIn(from), () => to);
}

/**
 * Update the content files of every local folder resource (calculations,
 * graph models, graph views, reports): replace all occurrences of `from`
 * with `to`. Goes through each resource's own content-file interface
 * (`contentData`/`updateFile`) so the in-memory state stays in sync with
 * disk. Non-string content (e.g. a report's parameter schema) is skipped.
 * @param checkout Project whose folder resources should be rewritten
 * @param from Resource name to update
 * @param to New name for resource
 * @throws if 'from' or 'to' is empty string
 */
export async function rewriteContentFileRefs(
  checkout: Checkout,
  from: string,
  to: string,
) {
  if (!from.trim() || !to.trim()) {
    throw new Error(
      'rewriteContentFileRefs: "from" and "to" parameters must not be empty',
    );
  }

  // Local folder resources only: module content is migrated by the owning module.
  const resources = [
    ...checkout.resources.calculations(ResourcesFrom.localOnly),
    ...checkout.resources.graphModels(ResourcesFrom.localOnly),
    ...checkout.resources.graphViews(ResourcesFrom.localOnly),
    ...checkout.resources.reports(ResourcesFrom.localOnly),
  ];

  await settleAll(
    resources.map(async (resource) => {
      const content = resource.contentData() as Record<string, unknown>;
      for (const [key, value] of Object.entries(content)) {
        if (typeof value !== 'string') continue;
        const renamed = renameRefs(value, from, to);
        if (renamed !== value) {
          await resource.updateFile(filename(key)!, renamed);
        }
      }
    }),
  );
}

/**
 * Update references in card content.
 * Searches through all card content in the cache and replaces references to the old resource name.
 * @param checkout Project whose card content should be rewritten
 * @param from Resource name to update
 * @param to New name for resource
 * @throws if 'from' or 'to' is empty string
 */
export async function rewriteCardContentRefs(
  checkout: Checkout,
  from: string,
  to: string,
) {
  if (!from.trim() || !to.trim()) {
    throw new Error(
      'rewriteCardContentRefs: "from" and "to" parameters must not be empty',
    );
  }

  // Local templates only: module content is migrated by the owning module.
  const localTemplateCards = checkout.resources
    .templates(ResourcesFrom.localOnly)
    .flatMap((template) => template.cardTree.cards());
  const allCards = [...checkout.cardTree.cards(), ...localTemplateCards];
  const updates = allCards.flatMap((card) => {
    const content = card.content ?? '';
    const renamed = renameRefs(content, from, to);
    return renamed === content ? [] : [{ key: card.key, renamed }];
  });

  await settleAll(
    updates.map(({ key, renamed }) =>
      updateCardContent(checkout, key, renamed),
    ),
  );
}
