// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { join } from 'node:path';
import {
  rename as renameFile,
  readdir,
  readFile,
  writeFile,
} from 'node:fs/promises';

import type { Checkout } from '../../state/checkout/checkout.js';
import type { Card } from '@cyberismo/model';
import { resourceName } from '../../shared/utils/resource-utils.js';
import { ResourcesFrom } from '../../state/resources/resources-from.js';
import { renameCardAttachment } from '../cards/index.js';
import { DHValidationError } from '../../shared/exceptions/index.js';
import { updateCardMetadata as saveCardMetadata } from '../cards/index.js';
import { settleAll } from '../../shared/utils/settle.js';

const FILE_TYPES_WITH_PREFIX_REFERENCES = ['adoc', 'hbs', 'json', 'lp'];

/**
 * Renames a project's card-key prefix and the entire cascade that depends on
 * it: every local resource name, every `<oldPrefix>/<resourceType>/...`
 * reference, every `<oldPrefix>_*` card key, card metadata, attachments, and
 * file contents (adoc/hbs/json/lp).
 *
 * A prefix is a project's identity, so this never runs on behalf of a module
 * the project consumes: it only ever rewrites the project's own content.
 * Once the project has published a version, the prefix is that module's
 * identity, and a rename is refused unless `options.force` is set.
 */
export async function renameProjectPrefix(
  checkout: Checkout,
  to: string,
  { force = false }: { force?: boolean } = {},
): Promise<void> {
  // Capture before setCardPrefix changes projectPrefix.
  const from = checkout.projectPrefix;
  if (!to) {
    throw new DHValidationError(
      "Input validation error: empty 'to' is not allowed",
    );
  }
  const published = checkout.configuration.version;
  if (published && !force) {
    throw new Error(
      `Workspace prefix '${from}' is this module's ` +
        `identity and was fixed when version ${published} was published. ` +
        `Consumers reference every resource and card key by that prefix, ` +
        `so a renamed module is a new module. Create a new module, or run ` +
        `'cyberismo rename ${to} --force' to rename this one; consumers ` +
        `must then install it and remove the old one.`,
    );
  }
  if (from === to) {
    throw new DHValidationError(`Workspace prefix is already '${from}'`);
  }

  // The prefix must change first: resource renames are validated against the
  // current projectPrefix. The cache refresh is also required — local
  // registry keys are derived from projectPrefix at collection time.
  // setCardPrefix refuses a prefix that is not valid before writing it.
  await checkout.configuration.setCardPrefix(to);

  // Everything may change below, so the write is published as a reload.
  const tx = checkout.lock.currentTx();
  if (tx) {
    tx.cause = 'rename';
  }
  checkout.resources.changed();

  // Referenced resource families must rename before their referrers.
  const orderedCategories = [
    'cardTypes',
    'workflows',
    'fieldTypes',
    'graphModels',
    'graphViews',
    'linkTypes',
    'reports',
    'templates',
    'calculations',
  ] as const;

  for (const category of orderedCategories) {
    for (const resource of checkout.resources.resourceTypes(
      category,
      ResourcesFrom.localOnly,
    )) {
      const oldName = resource.data?.name ?? '';
      if (!oldName) continue;
      const parsed = resourceName(oldName);
      // The file's own name field not carrying the old prefix means the
      // resource was already renamed (e.g. a partially completed run).
      if (parsed.prefix !== from) continue;
      await resource.changePrefix(to);
    }
  }

  // Card renames must run after the resource renames above.
  for (const template of checkout.resources.templates(
    ResourcesFrom.localOnly,
  )) {
    await renameCards(checkout, template.cardTree.cards(), from, to);
  }
  await renameCards(checkout, checkout.cardTree.cards(), from, to);

  // References that renameCards did not reach: card metadata already
  // rewritten above no-ops here, file contents do not.
  const localCards = [
    ...checkout.cardTree.cards(),
    ...checkout.resources
      .templates(ResourcesFrom.localOnly)
      .flatMap((t) => t.cardTree.cards()),
  ];
  for (const card of localCards) {
    await updateCardMetadata(checkout, card, from, to);
  }
  await updateFiles(checkout.paths.cardRootFolder, from, to);
  await updateFiles(checkout.paths.resourcesFolder, from, to);

  checkout.resources.changed();
  checkout.clearCards();
  await checkout.populateCaches();
}

async function renameCards(
  checkout: Checkout,
  cards: Card[],
  from: string,
  to: string,
): Promise<void> {
  // Children must be renamed before their parents, so deepest paths first
  // and strictly sequentially.
  const pathOf = (card: Card) => checkout.treeOf(card.key).pathOf(card.key);
  const sortedCards = cards
    .map((card) => ({ card, path: pathOf(card) }))
    .sort((a, b) => b.path.length - a.path.length);

  // Negative lookahead so only the last occurrence in the path is replaced;
  // the path may contain project prefixes that must not be touched.
  const re = new RegExp(`${from}(?!.*${from})`);

  for (const { card, path } of sortedCards) {
    card.content = await updateCardAttachments(checkout, re, card, to);
    await renameOneCard(checkout, re, card, path, from, to);
  }
}

async function updateCardAttachments(
  checkout: Checkout,
  re: RegExp,
  card: Card,
  to: string,
): Promise<string | undefined> {
  if (checkout.treeOf(card.key).kind === 'project') {
    const fileNames = (card.attachments ?? []).map((item) => item.fileName);
    await settleAll(
      fileNames.map(async (fileName) => {
        // NOTE: file contents are rewritten by updateFiles.
        await renameCardAttachment(
          checkout,
          card.key,
          fileName,
          fileName.replace(re, to),
        );
      }),
    );
  }
  return card.content;
}

async function renameOneCard(
  checkout: Checkout,
  re: RegExp,
  card: Card,
  path: string,
  from: string,
  to: string,
): Promise<void> {
  await updateCardMetadata(checkout, card, from, to);
  await renameFile(path, path.replace(re, to));
}

async function updateCardMetadata(
  checkout: Checkout,
  card: Card,
  from: string,
  to: string,
): Promise<void> {
  if (card.metadata?.cardType && card.metadata.cardType.length > 0) {
    const { identifier, prefix, type } = resourceName(card.metadata.cardType);
    if (prefix === from) {
      card.metadata.cardType = `${to}/${type}/${identifier}`;
      for (const oldKey of Object.keys(card.metadata)) {
        if (oldKey.startsWith(`${from}/fieldTypes`)) {
          const parsed = resourceName(oldKey);
          const newKey = `${to}/${parsed.type}/${parsed.identifier}`;
          card.metadata[newKey] = card.metadata[oldKey];
          delete card.metadata[oldKey];
        }
      }
      await saveCardMetadata(checkout, card, card.metadata);
    }
  }
}

function scanExtensions(fileName: string): boolean {
  if (!fileName || !fileName.includes('.') || fileName.at(0) === '.') {
    return false;
  }
  const extension = fileName.split('.').pop() ?? '';
  return FILE_TYPES_WITH_PREFIX_REFERENCES.includes(extension);
}

async function updateFiles(
  location: string,
  from: string,
  to: string,
): Promise<void> {
  const conversionMap = new Map([
    [`${from}/calculations/`, `${to}/calculations/`],
    [`${from}/cardTypes/`, `${to}/cardTypes/`],
    [`${from}/fieldTypes/`, `${to}/fieldTypes/`],
    [`${from}/graphModels/`, `${to}/graphModels/`],
    [`${from}/graphViews/`, `${to}/graphViews/`],
    [`${from}/linkTypes/`, `${to}/linkTypes/`],
    [`${from}/reports/`, `${to}/reports/`],
    [`${from}/templates/`, `${to}/templates/`],
    [`${from}/workflows/`, `${to}/workflows/`],
    [`${from}_`, `${to}_`],
  ]);

  const files = (
    await readdir(location, { recursive: true, withFileTypes: true })
  ).filter(
    (item) =>
      item.isFile() && item.name !== '.schema' && scanExtensions(item.name),
  );

  await settleAll(
    files.map(async (item) => {
      const target = join(item.parentPath, item.name);
      let fileContent = await readFile(target, { encoding: 'utf-8' });
      for (const [key, value] of conversionMap) {
        // Negative lookbehind prevents matching inside a longer prefix
        // (e.g. renaming "test" to "projtest" must not re-match the "test/"
        // substring inside the already-renamed "projtest/").
        const re = new RegExp(`(?<![a-z])${key}`, 'g');
        fileContent = fileContent.replace(re, value);
      }
      await writeFile(target, fileContent);
    }),
  );
}
