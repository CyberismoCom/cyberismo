// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { AsyncLocalStorage } from 'node:async_hooks';

import { DuplicateCardKeyError } from '../../shared/exceptions/index.js';
import { generateRandomString } from '../../shared/utils/random.js';

import type { KeyTapeEntry } from '@cyberismo/model';
import type { CardTree } from './card-tree.js';

// Random part of a card key: 8 characters of base-36 (0-9a-z).
const KEY_BASE = 36;
const KEY_LENGTH = 8;

/**
 * The project's card keys: who owns each one, and where new ones come from.
 * Card keys are unique across the project and every one of its templates.
 */
export class CardKeyRegistry {
  private owners: Map<string, CardTree> = new Map();
  // Keys handed out but not yet claimed by a tree, so two allocations in one
  // command cannot draw the same key.
  private allocated: Set<string> = new Set();

  // A function, because a project rename changes the prefix.
  constructor(private readonly prefix: () => string) {}

  /**
   * Records a tree as the owner of the given keys.
   * @throws DuplicateCardKeyError if any key is already held, by this tree or
   *   another one.
   */
  public claim(cardKeys: string[], owner: CardTree) {
    const duplicates = this.duplicatesOf(cardKeys, (cardKey) =>
      this.owners.has(cardKey),
    );
    if (duplicates.length > 0) {
      throw new DuplicateCardKeyError(duplicates);
    }
    for (const cardKey of cardKeys) {
      this.owners.set(cardKey, owner);
      this.allocated.delete(cardKey);
    }
  }

  /**
   * Forgets the keys handed out but not claimed. After a failed write,
   * nothing will claim them.
   */
  public forgetAllocated() {
    this.allocated.clear();
  }

  /**
   * Drops the given keys.
   */
  public release(cardKeys: Iterable<string>) {
    for (const cardKey of cardKeys) {
      this.owners.delete(cardKey);
    }
  }

  /**
   * Drops every key a tree holds.
   */
  public releaseOwner(owner: CardTree) {
    for (const [cardKey, tree] of this.owners) {
      if (tree === owner) {
        this.owners.delete(cardKey);
      }
    }
  }

  /**
   * Whether a card key is held by any tree.
   */
  public has(cardKey: string): boolean {
    return this.owners.has(cardKey);
  }

  /**
   * The tree that holds a card key.
   * @param cardKey Card key to look up.
   * @returns the owning tree, or undefined if no tree holds the key.
   */
  public ownerOf(cardKey: string): CardTree | undefined {
    return this.owners.get(cardKey);
  }

  /**
   * Allocates new unique card keys with the project's prefix
   * (e.g. test_x649it4x). Inside a key tape scope, the allocation is
   * recorded, or takes the keys of a recorded one.
   * @param count How many keys to allocate.
   * @param hints The template card keys the new keys are for, one per key,
   *   so `count` is their number. A played tape gives each hint the key
   *   recorded for it.
   * @returns the allocated keys, in the order of the hints.
   * @throws DuplicateCardKeyError if a played key is already held or handed
   *   out. Nothing is allocated then.
   * @throws if a unique key could not be created within the attempt budget
   */
  public allocate(count: number, hints?: string[]): string[] {
    if (count < 1) {
      return [];
    }
    const tape = running.getStore();
    const planned = tape?.take(count, hints) ?? [];

    // A planned key must be free, like a key read from disk.
    const plannedKeys = planned.filter((cardKey) => cardKey !== undefined);
    const taken = this.duplicatesOf(
      plannedKeys,
      (cardKey) => this.owners.has(cardKey) || this.allocated.has(cardKey),
    );
    if (taken.length > 0) {
      throw new DuplicateCardKeyError(taken);
    }
    for (const cardKey of plannedKeys) {
      this.allocated.add(cardKey);
    }

    const keys: string[] = [];
    const fresh: string[] = [];
    let attempts = 10 * count;
    for (let index = 0; index < count; index++) {
      const plannedKey = planned[index];
      if (plannedKey !== undefined) {
        keys.push(plannedKey);
        continue;
      }
      let cardKey: string;
      do {
        if (attempts-- <= 0) {
          throw new Error('Could not generate unique card key');
        }
        cardKey = `${this.prefix()}_${generateRandomString(KEY_BASE, KEY_LENGTH)}`;
      } while (this.owners.has(cardKey) || this.allocated.has(cardKey));
      this.allocated.add(cardKey);
      keys.push(cardKey);
      fresh.push(cardKey);
    }
    tape?.record(hints, keys, fresh);
    return keys;
  }

  // The keys that are held, or that appear more than once, each listed once.
  private duplicatesOf(
    cardKeys: string[],
    held: (cardKey: string) => boolean,
  ): string[] {
    const duplicates: string[] = [];
    const seen = new Set<string>();
    for (const cardKey of cardKeys) {
      if (
        (seen.has(cardKey) || held(cardKey)) &&
        !duplicates.includes(cardKey)
      ) {
        duplicates.push(cardKey);
      }
      seen.add(cardKey);
    }
    return duplicates;
  }
}

/** How a key tape scope treats the allocations inside it. */
export type KeyTapeMode = { record: true } | { play: KeyTapeEntry[] };

/** What a key tape scope gives back. */
export interface KeyTapeScope<T> {
  /** What the scoped work returned. */
  result: T;
  /** Every allocation in the scope, in call order. */
  tape: KeyTapeEntry[];
  /** The played keys that no allocation took. Empty when recording. */
  unused: KeyTapeEntry[];
  /**
   * Keys that a played tape had no key for, and so were made new. Empty
   * when recording.
   */
  fresh: string[];
}

// A played entry, with the positions an allocation took.
interface PlayedEntry {
  entry: KeyTapeEntry;
  used: boolean;
  taken: boolean[];
}

// The key tape of the running op.
const running = new AsyncLocalStorage<KeyTape>();

/**
 * The card keys that the writes of one op allocate. Recording keeps each
 * allocation. Playing gives each allocation the keys of a recorded one, so
 * an op made again creates its cards with the same keys.
 *
 * An allocation takes the first played entry not taken yet whose template
 * card keys are the same set as its own. If there is none, it takes the
 * first one that shares a template card key with it, so a template that
 * gained or lost cards since keeps the keys of the cards it still has.
 * Allocations without hints take entries without hints, key by position.
 * A key that a played entry has no key for is made new.
 */
export class KeyTape {
  private readonly recorded: KeyTapeEntry[] = [];
  private readonly fresh: string[] = [];
  private readonly played: PlayedEntry[];

  private constructor(
    private readonly playing: boolean,
    play: KeyTapeEntry[],
  ) {
    this.played = play.map((entry) => ({
      entry,
      used: false,
      taken: entry.keys.map(() => false),
    }));
  }

  /**
   * Runs `fn` with a key tape that records or plays its allocations.
   * @param mode Record the allocations, or play the given entries.
   * @param fn Work to run.
   */
  public static async scope<T>(
    mode: KeyTapeMode,
    fn: () => Promise<T>,
  ): Promise<KeyTapeScope<T>> {
    const tape =
      'play' in mode ? new KeyTape(true, mode.play) : new KeyTape(false, []);
    const result = await running.run(tape, fn);
    return {
      result,
      tape: tape.recorded,
      unused: tape.unused(),
      fresh: tape.fresh,
    };
  }

  // The played key of each position of an allocation; undefined where
  // there is none.
  public take(count: number, hints?: string[]): (string | undefined)[] {
    const played = this.match(hints);
    if (!played) {
      return [];
    }
    played.used = true;
    const { entry } = played;
    const planned: (string | undefined)[] = [];
    for (let index = 0; index < count; index++) {
      const position = hints
        ? (entry.hints?.indexOf(hints[index]) ?? -1)
        : index < entry.keys.length
          ? index
          : -1;
      if (position < 0) {
        planned.push(undefined);
        continue;
      }
      played.taken[position] = true;
      planned.push(entry.keys[position]);
    }
    return planned;
  }

  // Records an allocation and, when playing, the keys of it that were made
  // new.
  public record(hints: string[] | undefined, keys: string[], fresh: string[]) {
    this.recorded.push({ hints: hints ? [...hints] : null, keys: [...keys] });
    if (this.playing) {
      this.fresh.push(...fresh);
    }
  }

  // The first played entry not taken yet that fits the hints.
  private match(hints: string[] | undefined): PlayedEntry | undefined {
    const free = this.played.filter((played) => !played.used);
    if (!hints) {
      return free.find((played) => played.entry.hints === null);
    }
    const wanted = new Set(hints);
    const same = (other: string[] | null) =>
      other !== null &&
      other.length === wanted.size &&
      other.every((hint) => wanted.has(hint));
    const shared = (other: string[] | null) =>
      other !== null && other.some((hint) => wanted.has(hint));
    return (
      free.find(({ entry }) => same(entry.hints)) ??
      free.find(({ entry }) => shared(entry.hints))
    );
  }

  // The played keys that no allocation took.
  private unused(): KeyTapeEntry[] {
    const unused: KeyTapeEntry[] = [];
    for (const { entry, taken } of this.played) {
      const left = entry.keys
        .map((_, position) => position)
        .filter((position) => !taken[position]);
      if (left.length === 0) {
        continue;
      }
      const { hints, keys } = entry;
      unused.push({
        hints: hints ? left.map((position) => hints[position]) : null,
        keys: left.map((position) => keys[position]),
      });
    }
    return unused;
  }
}
