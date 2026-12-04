// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from 'node:crypto';

import type {
  CardMetadata,
  ExternalLink,
  JsonValue,
  SlotId,
  SlotValue,
} from '@cyberismo/model';
import type { GitHistory } from '../../infra/git/git-history.js';
import { compareText } from '../../shared/utils/common-utils.js';
import {
  CARD_CONTENT_FILE,
  CARD_METADATA_FILE,
  CHILDREN_FOLDER,
} from '../../state/cards/card-tree-scan.js';
import { cardFileOf } from './card-paths.js';
import { canonicalJson } from './slot-ids.js';

/** Value of a slot that only exists or does not, while it exists. */
export const PRESENT = 'present';

const CONFIG = '.cards/local/cardsConfig.json';

// A card as the tree of a commit has it.
interface CardEntry {
  key: string;
  folder: string;
  container: string;
  parent?: string;
  /** Object id of index.json. */
  metadata?: string;
  /** Object id of index.adoc. */
  content?: string;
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

/** The parts of a card slot: its card, and which part of the card. */
export function parseCardSlot(
  slot: SlotId,
): { key: string; part: string } | undefined {
  if (!slot.startsWith('card:')) {
    return undefined;
  }
  const at = slot.indexOf(':', 'card:'.length);
  return at < 0
    ? undefined
    : { key: slot.slice('card:'.length, at), part: slot.slice(at + 1) };
}

/** The ends, type and description of a link slot. */
export function parseLinkSlot(slot: SlotId):
  | {
      source: string;
      linkType: string;
      destination: string;
      description: string;
    }
  | undefined {
  if (!slot.startsWith('link:')) {
    return undefined;
  }
  const [source, linkType, destination, ...rest] = slot
    .slice('link:'.length)
    .split('|');
  return destination === undefined
    ? undefined
    : { source, linkType, destination, description: rest.join('|') };
}

/** The resource of a resource slot, and the key of it, if one is named. */
export function parseResourceSlot(
  slot: SlotId,
): { name: string; key?: { key: string; subKey?: string } } | undefined {
  if (!slot.startsWith('resource:')) {
    return undefined;
  }
  const rest = slot.slice('resource:'.length);
  const at = rest.indexOf(':');
  if (at < 0) {
    return { name: rest };
  }
  return { name: rest.slice(0, at), key: JSON.parse(rest.slice(at + 1)) };
}

// Whether a key names a card (and not an external item 'connector:item').
function isCardKey(key: string): boolean {
  return !key.includes(':');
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
  return link ? [link.source, link.destination].filter(isCardKey) : [];
}

// The card that stores a link: its source, unless the source is an
// external item.
function linkHolder(link: { source: string; destination: string }): string {
  return isCardKey(link.source) ? link.source : link.destination;
}

function sha1(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}

/**
 * Reads the values of slots from the tree of one commit: what a conflict
 * of an update is about, as git has it, whatever the changeset's checkout
 * holds. Make it with `at`, then `load` the slots before reading them with
 * `value`; index.json and resource files are read in one batch per load.
 */
export class SlotReader {
  private readonly cards = new Map<string, CardEntry>();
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
      { ref: this.ref, path: CONFIG },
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
  }): CardEntry {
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

  // Files of resources: '.cards/local/<type>/<id>.json' and the files in
  // '.cards/local/<type>/<id>/', and the same under '.cards/modules/<prefix>'.
  private indexResource(path: string, oid: string, prefix: string) {
    const segments = path.split('/');
    if (segments[0] !== '.cards') {
      return;
    }
    const local = segments[1] === 'local';
    if (!local && segments[1] !== 'modules') {
      return;
    }
    const at = local ? 2 : 3;
    const owner = local ? prefix : segments[2];
    if (segments.length < at + 2) {
      return;
    }
    const json = segments.length === at + 2;
    const file = segments[at + 1];
    if (json && !file.endsWith('.json')) {
      return;
    }
    const identifier = json ? file.slice(0, -'.json'.length) : file;
    if (identifier === '' || identifier.startsWith('.')) {
      return;
    }
    const name = `${owner}/${segments[at]}/${identifier}`;
    let entry = this.resources.get(name);
    if (!entry) {
      entry = {
        files: new Map(),
        folder: segments
          .slice(0, at + 2)
          .join('/')
          .replace(/\.json$/, ''),
      };
      this.resources.set(name, entry);
    }
    if (json) {
      entry.json = path;
    }
    entry.files.set(segments.slice(at + 1).join('/'), oid);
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
    if (slot.startsWith('template:') && slot.endsWith(':cards')) {
      return this.templateValue(
        slot.slice('template:'.length, -':cards'.length),
      );
    }
    const resource = parseResourceSlot(slot);
    if (resource) {
      return this.resourceValue(resource.name, resource.key);
    }
    if (slot.startsWith('settings:')) {
      const value = this.config[slot.slice('settings:'.length)];
      return value === undefined ? null : canonicalJson(value);
    }
    return null;
  }

  private cardValue(key: string, part: string): SlotValue {
    const card = this.cards.get(key);
    if (!card) {
      return null;
    }
    const metadata = this.metadataOf(key);
    if (part === 'exists') {
      return PRESENT;
    }
    if (part === 'state') {
      return metadata
        ? `${metadata.workflowState}@${metadata.lastTransitioned ?? ''}`
        : null;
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
    const found = !isCardKey(link.source)
      ? externalLinkOf(metadata, link.source, 'inbound', link)
      : !isCardKey(link.destination)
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
