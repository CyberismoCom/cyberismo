// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The background pass of one project: what its cards' macros put on the
// page, and their calculated field values and links, made again after
// writes and at midnight, and stored for the index.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MetadataContent, QueryResult } from '@cyberismo/model';

import { LogicUnavailableError } from '../../infra/logic/logic-backend.js';
import type {
  CalculatedLink,
  RenderStore,
  StoredRender,
} from '../../infra/render/render-store.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import { renderCardContent } from '../cards/index.js';
import { macroCount, userRendersDone } from '../macros/index.js';

const logger = getChildLogger({ module: 'search' });

/**
 * The version of what the pass stores. Bump it on any change to the text
 * render or to what is stored, and every card is rendered again.
 */
export const RENDERER_VERSION = 1;

/** How long a project goes without writes before its pass starts. */
const QUIET_MS = 1000;

/** The most rendered text kept of one card, in UTF-8 bytes. */
export const RENDERED_CAP = 100_000;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Milliseconds from `now` to the next midnight, local or UTC, whichever
 * comes first: answers that use @today or @daysSince change at both.
 */
export function msToNextMidnight(now: Date): number {
  const local = new Date(now);
  local.setHours(24, 0, 0, 0);
  const utc = Math.ceil((now.getTime() + 1) / DAY_MS) * DAY_MS;
  return Math.min(local.getTime(), utc) - now.getTime();
}

/** Whether a midnight, local or UTC, has passed between `then` and `now`. */
export function crossedMidnight(then: number, now: number): boolean {
  return now - then >= msToNextMidnight(new Date(then));
}

/**
 * Calls `callback` at every midnight, local or UTC, until the returned
 * function is called. The timer does not keep the process alive.
 */
export function onMidnight(callback: () => void): () => void {
  let timer: NodeJS.Timeout;
  const schedule = () => {
    timer = setTimeout(() => {
      schedule();
      callback();
    }, msToNextMidnight(new Date()));
    timer.unref?.();
  };
  schedule();
  return () => clearTimeout(timer);
}

/**
 * `text` cut to RENDERED_CAP bytes, at the end of a word; `text` itself when
 * it is shorter.
 */
export function capped(text: string): { text: string; cut: boolean } {
  const bytes = Buffer.from(text);
  if (bytes.length <= RENDERED_CAP) return { text, cut: false };
  const head = bytes.subarray(0, RENDERED_CAP + 1).toString();
  const end = head.search(/\s\S*$/);
  return { text: head.slice(0, end > 0 ? end : RENDERED_CAP), cut: true };
}

// The files of the folder, every level, by path.
async function filesIn(folder: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) files.push(...(await filesIn(path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

/**
 * A hash of the project's cards, resources and modules: the files under
 * .cards and cardRoot. A stored render made from the same hash still holds
 * after a restart.
 */
export async function projectHash(checkout: Checkout): Promise<string> {
  const hash = createHash('sha256');
  for (const folder of ['.cards', 'cardRoot']) {
    const files = (await filesIn(join(checkout.basePath, folder))).sort();
    for (const file of files) {
      hash.update(`${file.slice(checkout.basePath.length)}\0`);
      hash.update(await readFile(file));
      hash.update('\0');
    }
  }
  return hash.digest('hex');
}

type Calculated = Pick<StoredRender, 'fields' | 'links'>;
type QueryValue = QueryResult<'card'>['fields'][number]['value'];

// A value of the card query as a card's metadata holds it.
function metadataValue(value: QueryValue): MetadataContent {
  if (Array.isArray(value)) return value.map((item) => item.value);
  if (value !== null && typeof value === 'object') return value.value;
  return value;
}

// A card's calculated field values and outgoing calculated links, from the
// card query.
function calculatedOf(result: QueryResult<'card'>): Calculated {
  const fields: Record<string, MetadataContent> = {};
  for (const field of result.fields) {
    if (field.isCalculated && field.calculatedValue !== undefined)
      fields[field.key] = metadataValue(field.calculatedValue);
  }
  const links: CalculatedLink[] = result.links
    .filter(
      (link) =>
        link.linkSource === 'calculated' && link.direction === 'outbound',
    )
    .map((link) => ({
      linkType: link.linkType,
      cardKey: link.key,
      ...(link.linkDescription
        ? { linkDescription: link.linkDescription }
        : {}),
    }));
  return { fields, links };
}

type Made = Pick<StoredRender, 'rendered' | 'fields' | 'links'>;

const sameRender = (a: Made, b: Made) =>
  a.rendered === b.rendered &&
  JSON.stringify([a.fields, a.links]) === JSON.stringify([b.fields, b.links]);

// Lets the event loop run what has queued up.
const yieldToEventLoop = () =>
  new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Applies what the pass made of a card: stores it and indexes the card
 * with it, unless `current` says the card was written since.
 */
export type ApplyRender = (
  key: string,
  render: StoredRender,
  current: () => boolean,
) => Promise<void>;

/**
 * The background pass of one project. Any write makes every render and
 * calculated value of the project stale, since a report or a calculation
 * may read any card; a pass starts once the project has gone QUIET_MS
 * without writes. It works one card at a time, the cards just written
 * first, then the rest by key, and before each card waits while a user's
 * render is running. It renders a card that has macros, unless its stored
 * render was made from the same project files and renderer version on the
 * same day; every card takes its calculated values and links from one card
 * query at the start of the pass. A result is dropped if its card was
 * written since it began. A write during a pass ends it after the card at
 * hand; the next pass starts over. A logic engine that cannot answer ends
 * the pass and keeps the stored renders.
 */
export class BackgroundRenders {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  // Whether a pass was asked for while one ran.
  private again = false;
  private stopped = false;
  // Counts the changes; each card's last one, and the cards written since
  // the last pass began, in the order of their writes.
  private changes = 0;
  private readonly lastChange = new Map<string, number>();
  private readonly written = new Set<string>();

  constructor(
    private readonly checkout: Checkout,
    private readonly store: () => RenderStore,
    private readonly apply: ApplyRender,
  ) {}

  /** Whether a pass is pending or running. */
  get stale(): boolean {
    return this.timer !== undefined || this.running !== undefined;
  }

  /**
   * A change to the project: to the cards `keys`, or, when unset, to
   * anything else (or the date). A pass starts once QUIET_MS go by without
   * another.
   */
  changed(keys?: string[]) {
    if (this.stopped) return;
    this.changes++;
    for (const key of keys ?? []) {
      this.lastChange.set(key, this.changes);
      this.written.delete(key);
      this.written.add(key);
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.run(), QUIET_MS);
    this.timer.unref?.();
  }

  /** Resolves once no pass is pending or running; a pending one starts at once. */
  async idle() {
    while (this.stale) {
      if (this.timer) this.run();
      await this.running;
    }
  }

  /** Stops passes; resolves once the running one has ended. */
  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.running;
  }

  private run() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = (async () => {
      do {
        this.again = false;
        try {
          await this.pass();
        } catch (error) {
          logger.error(
            { error, project: this.checkout.projectPrefix },
            'Rendering for search failed',
          );
        }
      } while (this.again && !this.stopped);
    })().finally(() => {
      this.running = undefined;
    });
  }

  // Whether a change has come since `since`, to the card `key` when given.
  private changedSince(since: number, key?: string) {
    return key === undefined
      ? this.changes !== since
      : (this.lastChange.get(key) ?? 0) > since;
  }

  private async pass() {
    const { checkout } = this;
    const started = this.changes;
    const now = Date.now();
    const hash = await projectHash(checkout);
    let calculated: Map<string, Calculated>;
    let cards: { key: string; macros: boolean }[];
    try {
      [calculated, cards] = await checkout.lock.read(async () => {
        const results = await checkout.calculationEngine.runQuery(
          'card',
          'exportedDocument',
          {},
        );
        return [
          new Map(results.map((result) => [result.key, calculatedOf(result)])),
          checkout.cardTree.cards().map((card) => ({
            key: card.key,
            macros: macroCount(card.content ?? '') > 0,
          })),
        ];
      });
    } catch (error) {
      if (!(error instanceof LogicUnavailableError)) throw error;
      logger.warn(
        { project: checkout.projectPrefix },
        'The logic engine cannot answer; search keeps the stored renders',
      );
      return;
    }
    const store = this.store();
    const stored = await store.all();
    const first = new Set(this.written);
    this.written.clear();
    const byKey = new Map(cards.map((card) => [card.key, card]));
    const queue = [
      ...[...first].flatMap((key) => byKey.get(key) ?? []),
      ...cards
        .filter((card) => !first.has(card.key))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    ];
    for (const { key, macros } of queue) {
      await yieldToEventLoop();
      if (this.stopped || this.changedSince(started)) return;
      const before = stored.get(key);
      const made = calculated.get(key) ?? { fields: {}, links: [] };
      const holds =
        before !== undefined &&
        before.projectHash === hash &&
        before.renderer === RENDERER_VERSION &&
        !crossedMidnight(before.renderedAt, now);
      if (!macros || holds) {
        // Only the calculated values and links may have changed.
        const render: Made = {
          rendered: holds ? before.rendered : '',
          ...made,
        };
        // Nothing to store for a card with no render and nothing calculated.
        const none =
          !render.rendered &&
          Object.keys(render.fields).length === 0 &&
          render.links.length === 0;
        if (before ? sameRender(before, render) : none) continue;
        await this.apply(
          key,
          {
            ...render,
            projectHash: holds ? before.projectHash : hash,
            renderer: RENDERER_VERSION,
            renderedAt: holds ? before.renderedAt : now,
          },
          () => !this.changedSince(started, key),
        );
        continue;
      }
      await userRendersDone();
      const begun = this.changes;
      let text: string | undefined;
      try {
        text = await checkout.lock.read(async () =>
          checkout.cardTree.has(key)
            ? (
                await renderCardContent(checkout, key, {
                  context: 'exportedDocument',
                  mode: 'text',
                })
              ).content
            : undefined,
        );
      } catch (error) {
        if (error instanceof LogicUnavailableError) {
          logger.warn(
            { project: checkout.projectPrefix },
            'The logic engine cannot answer; search keeps the stored renders',
          );
          return;
        }
        // The card keeps its previous render.
        logger.warn(
          { error, project: checkout.projectPrefix, key },
          'Rendering a card for search failed',
        );
        continue;
      }
      if (text === undefined) continue;
      const kept = capped(text);
      if (kept.cut)
        logger.warn(
          { project: checkout.projectPrefix, key },
          `The rendered text of the card is over ${RENDERED_CAP} bytes; search keeps the first ${RENDERED_CAP}`,
        );
      await this.apply(
        key,
        {
          rendered: kept.text,
          ...made,
          projectHash: hash,
          renderer: RENDERER_VERSION,
          renderedAt: Date.now(),
        },
        () => !this.changedSince(begun, key),
      );
    }
  }
}
