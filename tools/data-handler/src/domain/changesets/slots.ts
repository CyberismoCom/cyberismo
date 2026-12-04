// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  CardMetadata,
  ExternalLink,
  JsonValue,
  SlotId,
  SlotValue,
} from '@cyberismo/model';
import type { GitHistory } from '../../infra/git/git-history.js';
import { CONFIGURATION_FILE } from '../../infra/paths/project-paths.js';
import { compareText } from '../../shared/utils/common-utils.js';
import { isExternalItemKey } from '../../shared/utils/card-utils.js';
import {
  CARD_CONTENT_FILE,
  CARD_METADATA_FILE,
  CHILDREN_FOLDER,
} from '../../state/cards/card-tree-scan.js';
import { cardFileOf, resourceFileOf } from './card-paths.js';
import {
  canonicalJson,
  parseCardSlot,
  parseLinkSlot,
  parseResourceSlot,
  parseSettingsSlot,
  parseTemplateSlot,
  sha1,
  type CardPart,
} from './slot-ids.js';

/** Value of a slot that only exists or does not, while it exists. */
export const PRESENT = 'present';

/**
 * Value of a card's state slot, `state@lastTransitioned`, from its metadata;
 * null without metadata.
 */
export function stateValue(
  metadata:
    | Partial<Pick<CardMetadata, 'workflowState' | 'lastTransitioned'>>
    | undefined,
): SlotValue {
  return metadata
    ? `${metadata.workflowState}@${metadata.lastTransitioned ?? ''}`
    : null;
}

/** A card as the tree of a commit has it. */
export interface TreeCard {
  key: string;
  /** Folder of the card, relative to the project. */
  folder: string;
  /** 'project', or the folder of the template that holds the card. */
  container: string;
  /** Key of the parent card; unset at the root of the container. */
  parent?: string;
  /** Object id of index.json. */
  metadata?: string;
  /** Object id of index.adoc. */
  content?: string;
  /** Object ids of the attachments, by name. */
  attachments: Map<string, string>;
  children: string[];
}

// A resource as the tree of a commit has it: its files, relative to its
// type folder, with their object ids.
interface ResourceEntry {
  files: Map<string, string>;
  /** Path of its JSON file, relative to the project. */
  json?: string;
  /** Its folder, relative to the project. */
  folder: string;
}

/**
 * The card keys that a slot names: its card, or the card ends of a link.
 */
export function slotCards(slot: SlotId): string[] {
  const card = parseCardSlot(slot);
  if (card) {
    return [card.key];
  }
  const link = parseLinkSlot(slot);
  return link
    ? [link.source, link.destination].filter((key) => !isExternalItemKey(key))
    : [];
}

// The card that stores a link: its source, unless the source is an
// external item.
function linkHolder(link: { source: string; destination: string }): string {
  return isExternalItemKey(link.source) ? link.destination : link.source;
}

/**
 * Reads the values of slots from the tree of one commit: what a conflict
 * of an update is about, as git has it, whatever the changeset's checkout
 * holds. Make it with `at`, then `load` the slots before reading them with
 * `value`; index.json and resource files are read in one batch per load.
 */
export class SlotReader {
  private readonly cards = new Map<string, TreeCard>();
  private readonly resources = new Map<string, ResourceEntry>();
  private readonly metadata = new Map<string, CardMetadata | null>();
  private readonly resourceJson = new Map<string, JsonValue | null>();
  private config: Record<string, JsonValue> = {};

  private constructor(
    private readonly history: GitHistory,
    /** The commit read. */
    public readonly ref: string,
  ) {}

  /**
   * A reader of the tree of `ref`.
   * @param history Git history of the project.
   * @param ref Commit to read.
   */
  public static async at(history: GitHistory, ref: string) {
    const reader = new SlotReader(history, ref);
    await reader.index();
    return reader;
  }

  // Lists the commit's cards and resources.
  private async index() {
    const [config] = await this.history.readFiles([
      { ref: this.ref, path: CONFIGURATION_FILE },
    ]);
    this.config = config ? JSON.parse(config) : {};
    const prefix = String(this.config.cardKeyPrefix ?? '');
    for (const { path, oid } of await this.history.listTree(this.ref, [
      'cardRoot',
      '.cards',
    ])) {
      const card = cardFileOf(path);
      if (card) {
        const entry = this.cardEntry(card);
        if (card.attachment) {
          entry.attachments.set(card.file, oid);
        } else if (card.file === CARD_METADATA_FILE) {
          entry.metadata = oid;
        } else if (card.file === CARD_CONTENT_FILE) {
          entry.content = oid;
        }
      }
      this.indexResource(path, oid, prefix);
    }
    for (const entry of this.cards.values()) {
      entry.children.sort(compareText);
    }
  }

  private cardEntry(card: {
    key: string;
    folder: string;
    container: string;
    parent?: string;
  }): TreeCard {
    let entry = this.cards.get(card.key);
    if (!entry) {
      entry = {
        key: card.key,
        folder: card.folder,
        container: card.container,
        ...(card.parent !== undefined && { parent: card.parent }),
        attachments: new Map(),
        children: [],
      };
      this.cards.set(card.key, entry);
      if (card.parent !== undefined) {
        // A parent seen only through its children still has an entry
        const folder = card.folder.slice(
          0,
          -(card.key.length + CHILDREN_FOLDER.length + 2),
        );
        const parent = cardFileOf(`${folder}/${CARD_METADATA_FILE}`);
        if (parent) {
          this.cardEntry(parent).children.push(card.key);
        }
      }
    }
    return entry;
  }

  // Files of resources, by the resource they belong to.
  private indexResource(path: string, oid: string, prefix: string) {
    const resource = resourceFileOf(path, prefix);
    if (!resource) {
      return;
    }
    let entry = this.resources.get(resource.name);
    if (!entry) {
      entry = { files: new Map(), folder: resource.folder };
      this.resources.set(resource.name, entry);
    }
    if (resource.json) {
      entry.json = path;
    }
    entry.files.set(resource.file, oid);
  }

  /**
   * Reads what the values of `slots`, and the titles of `cards`, need: the
   * metadata of the cards the slots name and the JSON of the resources.
   * Read once each.
   */
  public async load(
    slots: Iterable<SlotId>,
    cards: Iterable<string> = [],
  ): Promise<void> {
    const keys = new Set<string>(cards);
    const resources = new Set<string>();
    for (const slot of slots) {
      // The cards a slot names are read whole: their titles are shown
      const card = parseCardSlot(slot);
      if (card) {
        const each =
          card.part === 'subtree' ? this.subtreeKeys(card.key) : [card.key];
        for (const key of each) keys.add(key);
        continue;
      }
      const link = parseLinkSlot(slot);
      if (link) {
        for (const key of slotCards(slot)) keys.add(key);
        continue;
      }
      const resource = parseResourceSlot(slot);
      if (resource?.key && resource.key.key !== 'content') {
        resources.add(resource.name);
      }
    }
    const cardPaths: { key: string; path: string }[] = [];
    for (const key of keys) {
      const card = this.cards.get(key);
      if (this.metadata.has(key)) continue;
      if (card?.metadata) {
        cardPaths.push({ key, path: `${card.folder}/${CARD_METADATA_FILE}` });
      } else {
        this.metadata.set(key, null);
      }
    }
    const resourcePaths: { name: string; path: string }[] = [];
    for (const name of resources) {
      const json = this.resources.get(name)?.json;
      if (this.resourceJson.has(name)) continue;
      if (json) {
        resourcePaths.push({ name, path: json });
      } else {
        this.resourceJson.set(name, null);
      }
    }
    const files = await this.history.readFiles(
      [...cardPaths, ...resourcePaths].map(({ path }) => ({
        ref: this.ref,
        path,
      })),
    );
    cardPaths.forEach(({ key }, at) => {
      const text = files[at];
      this.metadata.set(key, text ? (JSON.parse(text) as CardMetadata) : null);
    });
    resourcePaths.forEach(({ name }, at) => {
      const text = files[cardPaths.length + at];
      this.resourceJson.set(
        name,
        text ? (JSON.parse(text) as JsonValue) : null,
      );
    });
  }

  /** Whether the card exists at the commit. */
  public has(cardKey: string): boolean {
    return this.cards.has(cardKey);
  }

  /** The keys of the commit's cards, template cards included. */
  public cardKeys(): IterableIterator<string> {
    return this.cards.keys();
  }

  /** A card as the commit's tree has it; do not change what it returns. */
  public card(cardKey: string): Readonly<TreeCard> | undefined {
    return this.cards.get(cardKey);
  }

  /**
   * Where a card is: 'project', or the full name of the template that
   * holds it.
   */
  public containerOf(cardKey: string): string | undefined {
    const card = this.cards.get(cardKey);
    return card && this.containerName(card.container);
  }

  /** Folder of a card, relative to the project. */
  public folderOf(cardKey: string): string | undefined {
    return this.cards.get(cardKey)?.folder;
  }

  /** Object id of a card's content. */
  public contentOf(cardKey: string): string | undefined {
    return this.cards.get(cardKey)?.content;
  }

  /** Metadata of a card; load it first. */
  public metadataOf(cardKey: string): CardMetadata | undefined {
    return this.metadata.get(cardKey) ?? undefined;
  }

  /** Title of a card; load it first. */
  public titleOf(cardKey: string): string | undefined {
    return this.metadataOf(cardKey)?.title;
  }

  /** Folder of a resource, relative to the project, without '.json'. */
  public resourceFolderOf(name: string): string | undefined {
    return this.resources.get(name)?.folder;
  }

  /**
   * Value of a slot at the commit; null when it is absent. Load it first.
   * A slot this reader does not know reads as null.
   */
  public value(slot: SlotId): SlotValue {
    const card = parseCardSlot(slot);
    if (card) {
      return this.cardValue(card.key, card.part);
    }
    const link = parseLinkSlot(slot);
    if (link) {
      return this.linkValue(link);
    }
    const template = parseTemplateSlot(slot);
    if (template !== undefined) {
      return this.templateValue(template);
    }
    const resource = parseResourceSlot(slot);
    if (resource) {
      return this.resourceValue(resource.name, resource.key);
    }
    const setting = parseSettingsSlot(slot);
    if (setting !== undefined) {
      const value = this.config[setting];
      return value === undefined ? null : canonicalJson(value);
    }
    return null;
  }

  private cardValue(key: string, part: CardPart): SlotValue {
    const card = this.cards.get(key);
    if (!card) {
      return null;
    }
    const metadata = this.metadataOf(key);
    if (part === 'exists') {
      return PRESENT;
    }
    if (part === 'state') {
      return stateValue(metadata);
    }
    if (part === 'parent') {
      return `${this.containerName(card.container)}:${card.parent ?? 'root'}`;
    }
    if (part === 'content') {
      return card.content ?? null;
    }
    if (part === 'subtree') {
      return sha1(
        this.subtreeKeys(key)
          .map((each) => `${each}:${this.fingerprint(each)}`)
          .sort(compareText)
          .join('\n'),
      );
    }
    if (part.startsWith('field:')) {
      const value = (metadata as Record<string, JsonValue> | undefined)?.[
        part.slice('field:'.length)
      ];
      return value === undefined ? null : canonicalJson(value);
    }
    if (part.startsWith('label:')) {
      return metadata?.labels?.includes(part.slice('label:'.length))
        ? PRESENT
        : null;
    }
    if (part.startsWith('attachment:')) {
      return card.attachments.get(part.slice('attachment:'.length)) ?? null;
    }
    return null;
  }

  // A link is there or not, on the card that stores it.
  private linkValue(link: {
    source: string;
    linkType: string;
    destination: string;
    description: string;
  }): SlotValue {
    const metadata = this.metadataOf(linkHolder(link));
    if (!metadata) {
      return null;
    }
    const matches = (description?: string) =>
      (description ?? '') === link.description;
    const found = isExternalItemKey(link.source)
      ? externalLinkOf(metadata, link.source, 'inbound', link)
      : isExternalItemKey(link.destination)
        ? externalLinkOf(metadata, link.destination, 'outbound', link)
        : (metadata.links ?? []).some(
            (each) =>
              each.linkType === link.linkType &&
              each.cardKey === link.destination &&
              matches(each.linkDescription),
          );
    return found ? PRESENT : null;
  }

  // The files of a template's cards.
  private templateValue(name: string): SlotValue {
    const folder = this.resources.get(name)?.folder;
    if (!folder) {
      return null;
    }
    const cards = `${CHILDREN_FOLDER}/`;
    const files = [...this.resources.get(name)!.files]
      .filter(([path]) => path.split('/').slice(1).join('/').startsWith(cards))
      .map(([path, oid]) => `${path}:${oid}`)
      .sort(compareText);
    return sha1(files.join('\n'));
  }

  private resourceValue(
    name: string,
    key?: { key: string; subKey?: string },
  ): SlotValue {
    const resource = this.resources.get(name);
    if (!resource) {
      return null;
    }
    if (!key) {
      return sha1(
        [...resource.files]
          .map(([path, oid]) => `${path}:${oid}`)
          .sort(compareText)
          .join('\n'),
      );
    }
    if (key.key === 'content') {
      const identifier = name.split('/').pop()!;
      return resource.files.get(`${identifier}/${key.subKey ?? ''}`) ?? null;
    }
    const json = this.resourceJson.get(name);
    const value =
      json && typeof json === 'object' && !Array.isArray(json)
        ? json[key.key]
        : undefined;
    return value === undefined ? null : canonicalJson(value);
  }

  /**
   * The card and every card under it, each with a fingerprint of its own
   * files; empty when the card does not exist. Load the card's subtree
   * slot first.
   */
  public subtree(cardKey: string): Map<string, string> {
    return new Map(
      this.subtreeKeys(cardKey).map((key) => [key, this.fingerprint(key)]),
    );
  }

  // The card and every card under it, in the tree of the commit.
  private subtreeKeys(key: string): string[] {
    const keys: string[] = [];
    const visit = (each: string) => {
      const card = this.cards.get(each);
      if (!card) return;
      keys.push(each);
      card.children.forEach(visit);
    };
    visit(key);
    return keys;
  }

  // A card's own files, without what every write changes: its metadata
  // without 'lastUpdated' and 'rank', its content and its attachments.
  private fingerprint(key: string): string {
    const card = this.cards.get(key)!;
    const metadata = { ...(this.metadataOf(key) ?? {}) } as Record<
      string,
      JsonValue
    >;
    delete metadata.lastUpdated;
    delete metadata.rank;
    return sha1(
      [
        canonicalJson(metadata),
        card.content ?? '',
        ...[...card.attachments]
          .map(([name, oid]) => `${name}:${oid}`)
          .sort(compareText),
      ].join('\n'),
    );
  }

  // 'project', or the full name of the template that a folder holds.
  private containerName(container: string): string {
    if (container === 'project') {
      return container;
    }
    const segments = container.split('/');
    const owner =
      segments[1] === 'local'
        ? String(this.config.cardKeyPrefix ?? '')
        : segments[2];
    return `${owner}/templates/${segments[segments.length - 1]}`;
  }
}

// Whether a card has an external link to `item`, in `direction`.
function externalLinkOf(
  metadata: CardMetadata,
  item: string,
  direction: ExternalLink['direction'],
  link: { linkType: string; description: string },
): boolean {
  return (metadata.externalLinks ?? []).some(
    (each) =>
      `${each.connector}:${each.externalItemKey}` === item &&
      each.direction === direction &&
      each.linkType === link.linkType &&
      (each.linkDescription ?? '') === link.description,
  );
}
