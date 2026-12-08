// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The card commands' mapping: arguments to a Cards call, its result to
// stdout, its error to stderr and an exit code. Card behaviour is tested in
// data-handler's test/cards.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { CommanderError } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CardNotFoundError } from '@cyberismo/data-handler';

import program from '../src/index.js';
import { exitCodeFor } from '../src/lib/errors.js';

const ws = vi.hoisted(() => {
  const ws = {
    cards: {} as Record<string, ReturnType<typeof vi.fn>>,
    templateCards: {} as Record<string, ReturnType<typeof vi.fn>>,
    // The facade ws.cardsOf gives, apart from both, so that a write by key
    // that does not go through it is caught.
    byKey: {} as Record<string, ReturnType<typeof vi.fn>>,
    cardsOf: async () => ws.byKey,
    atomic: (fn: () => Promise<unknown>) => fn(),
  };
  return ws;
});
vi.mock('../src/lib/open.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openWorkspace: async () => ws,
}));

const card = () => ({ key: 'a', content: 'x' });
const json = (value: unknown) => JSON.stringify(value, null, 2);

// argv, method (of ws.cards unless it names its facade; byKey for the
// facade ws.cardsOf gives), its arguments, its result, stdout
const TABLE: [string, string, unknown[], unknown, string][] = [
  ['move a b', 'byKey.move', ['a', 'b'], undefined, 'Done'],
  ['move a root', 'byKey.move', ['a', 'root'], undefined, 'Done'],
  ['rank card a first', 'byKey.rankFirst', ['a'], undefined, 'Done'],
  ['rank card a b', 'byKey.rank', ['a', 'b'], undefined, 'Done'],
  ['rank rebalance', 'rebalanceAll', [], undefined, 'Done'],
  ['rank rebalance a', 'byKey.rebalance', ['a'], undefined, 'Done'],
  ['transition a t', 'transition', ['a', 't'], undefined, 'Done'],
  ['create label a l', 'byKey.addLabel', ['a', 'l'], undefined, 'Done'],
  [
    'create link a b t',
    'byKey.addLink',
    ['a', 'b', 't', undefined],
    undefined,
    'Done',
  ],
  [
    'create link a b t d',
    'byKey.addLink',
    ['a', 'b', 't', 'd'],
    undefined,
    'Done',
  ],
  [
    'create card tpl',
    'create',
    ['tpl', undefined],
    [{ key: 'k1' }],
    'Created cards ["k1"]',
  ],
  [
    'create card tpl p',
    'create',
    ['tpl', 'p'],
    [{ key: 'k1' }, { key: 'k2' }],
    'Created cards ["k1","k2"]',
  ],
  [
    'add card tpl ct',
    'templateCards.add',
    ['ct', 'tpl', undefined, undefined],
    ['k1'],
    "card 'k1' was added to the template 'tpl'",
  ],
  [
    'add card tpl ct p -r 2',
    'templateCards.add',
    ['ct', 'tpl', 'p', '2'],
    ['k1', 'k2'],
    `2 cards were added to the template 'tpl : ["k1","k2"]'`,
  ],
  ['remove card a', 'byKey.remove', ['a'], undefined, 'Done'],
  ['remove label a l', 'byKey.removeLabel', ['a', 'l'], undefined, 'Done'],
  [
    'remove link a b t',
    'byKey.removeLink',
    ['a', 'b', 't', undefined, undefined],
    undefined,
    'Done',
  ],
  [
    'remove link a b t why',
    'byKey.removeLink',
    ['a', 'b', 't', 'why', undefined],
    undefined,
    'Done',
  ],
  [
    'remove attachment a f',
    'byKey.removeAttachment',
    ['a', 'f'],
    undefined,
    'Done',
  ],
  [
    'show card a',
    'details',
    ['a'],
    card(),
    json({ ...card(), content: undefined }),
  ],
  ['show card a -d', 'details', ['a'], card(), json(card())],
  [
    'show test/cards/a',
    'details',
    ['test/cards/a'],
    card(),
    json({ ...card(), content: undefined }),
  ],
  ['show cards', 'list', [], [{ cards: ['a'] }], json([{ cards: ['a'] }])],
  ['show attachments', 'attachments', [], [], '[]'],
  ['show labels', 'labels', [], ['l'], json(['l'])],
];

let stdout: string;
let stderr: string;
let dir: string;

async function cli(argv: string) {
  stdout = stderr = '';
  try {
    await program.parseAsync(argv.split(' '), { from: 'user' });
    return 0;
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode;
    throw error;
  }
}

beforeEach(() => {
  ws.cards = {};
  // `rank rebalance` rebalances the templates after the project.
  ws.templateCards = { rebalanceAll: vi.fn(async () => undefined) };
  ws.byKey = {};
  dir = mkdtempSync(join(tmpdir(), 'cyberismo-cards-'));
  program
    .exitOverride()
    .configureOutput({ writeErr: (text) => (stderr += text) });
  vi.spyOn(console, 'log').mockImplementation(
    (text) => (stdout += `${text}\n`),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

// The facade a TABLE method is on, and its name there.
function facadeOf(
  method: string,
): [Record<string, ReturnType<typeof vi.fn>>, string] {
  const [facade, name] = method.includes('.')
    ? (method.split('.') as ['cards' | 'templateCards' | 'byKey', string])
    : (['cards', method] as const);
  return [ws[facade], name];
}

describe('card commands', () => {
  it.each(TABLE)('%s calls %s', async (argv, method, args, result, out) => {
    const [facade, name] = facadeOf(method);
    facade[name] = vi.fn(async () => structuredClone(result));

    expect(await cli(argv)).toBe(0);
    expect(facade[name]).toHaveBeenCalledExactlyOnceWith(...args);
    expect({ stdout, stderr }).toEqual({ stdout: `${out}\n`, stderr: '' });
  });

  it.each(TABLE)('%s fails with the error of %s', async (argv, method) => {
    const error = new CardNotFoundError('a');
    const [facade, name] = facadeOf(method);
    facade[name] = vi.fn(async () => {
      throw error;
    });

    expect(await cli(argv)).toBe(exitCodeFor(error.code));
    expect({ stdout, stderr }).toEqual({
      stdout: '',
      stderr: `${error.message}\n`,
    });
  });
});

describe('a link', () => {
  it('is written through the facade of the card it is stored on', async () => {
    const cardsOf = vi.spyOn(ws, 'cardsOf');
    ws.byKey.addLink = vi.fn(async () => undefined);

    expect(await cli('create link x:y a t')).toBe(0);
    expect(cardsOf).toHaveBeenCalledExactlyOnceWith('a');
  });
});

describe('rank rebalance', () => {
  it('rebalances the templates too', async () => {
    ws.cards.rebalanceAll = vi.fn(async () => undefined);

    expect(await cli('rank rebalance')).toBe(0);
    expect(ws.templateCards.rebalanceAll).toHaveBeenCalledExactlyOnceWith();
  });
});

describe('create attachment', () => {
  it("passes the file's bytes under its path", async () => {
    const file = join(dir, 'note.txt');
    writeFileSync(file, 'bytes');
    ws.byKey.addAttachment = vi.fn(async () => undefined);

    expect(await cli(`create attachment a ${file}`)).toBe(0);
    expect(ws.byKey.addAttachment).toHaveBeenCalledExactlyOnceWith(
      'a',
      file,
      Buffer.from('bytes'),
    );
    expect(stdout).toBe('Done\n');
  });

  it('fails with the error of addAttachment', async () => {
    const file = join(dir, 'note.txt');
    writeFileSync(file, 'bytes');
    const error = new CardNotFoundError('a');
    ws.byKey.addAttachment = vi.fn(async () => {
      throw error;
    });
    expect(await cli(`create attachment a ${file}`)).toBe(1);
    expect(stderr).toBe(`${error.message}\n`);
  });

  it('refuses a file it cannot read', async () => {
    const file = join(dir, 'nope.txt');
    ws.byKey.addAttachment = vi.fn();

    expect(await cli(`create attachment a ${file}`)).toBe(1);
    expect(stderr).toBe(`Attachment file not found: ${file}\n`);
    expect(ws.byKey.addAttachment).not.toHaveBeenCalled();
  });
});

describe('edit', () => {
  // Replaces process.stdin with a stream of chunks; not a terminal.
  const stdin = (chunks: string[]) => {
    const stream = Readable.from(chunks) as typeof process.stdin;
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(stream);
    return stream;
  };

  beforeEach(() => {
    ws.byKey.edit = vi.fn(async () => undefined);
  });

  it("sets the card's content from a file", async () => {
    const file = join(dir, 'content.adoc');
    writeFileSync(file, 'new content');

    expect(await cli(`edit a ${file}`)).toBe(0);
    expect(ws.byKey.edit).toHaveBeenCalledExactlyOnceWith('a', 'new content');
    expect({ stdout, stderr }).toEqual({ stdout: 'Done\n', stderr: '' });
  });

  it("sets the card's content from stdin when no file is named", async () => {
    stdin(['piped ', 'content']);

    expect(await cli('edit a')).toBe(0);
    expect(ws.byKey.edit).toHaveBeenCalledExactlyOnceWith('a', 'piped content');
    expect(stdout).toBe('Done\n');
  });

  it('refuses a file it cannot read', async () => {
    const file = join(dir, 'nope.adoc');

    expect(await cli(`edit a ${file}`)).toBe(1);
    expect(stderr).toBe(`Content file not found: ${file}\n`);
    expect(ws.byKey.edit).not.toHaveBeenCalled();
  });

  it("reads stdin when the file is '-'", async () => {
    stdin(['piped content']);

    expect(await cli('edit a -')).toBe(0);
    expect(ws.byKey.edit).toHaveBeenCalledExactlyOnceWith('a', 'piped content');
  });

  it('refuses empty stdin', async () => {
    stdin([]);

    expect(await cli('edit a')).toBe(1);
    expect(stderr).toBe('No content on stdin: the card was not changed\n');
    expect(ws.byKey.edit).not.toHaveBeenCalled();
  });

  it('refuses to read stdin from a terminal', async () => {
    stdin(['typed']).isTTY = true;

    expect(await cli('edit a')).toBe(1);
    expect(stderr).toBe(
      'No content: name a file, or pipe the content to stdin\n',
    );
    expect(ws.byKey.edit).not.toHaveBeenCalled();
  });

  it('sets empty content from an empty file', async () => {
    const file = join(dir, 'empty.adoc');
    writeFileSync(file, '');

    expect(await cli(`edit a ${file}`)).toBe(0);
    expect(ws.byKey.edit).toHaveBeenCalledExactlyOnceWith('a', '');
  });

  it('reports a read failure other than a missing file as it is', async () => {
    expect(await cli(`edit a ${dir}`)).toBe(1);
    expect(stderr).toMatch(/^EISDIR/);
    expect(ws.byKey.edit).not.toHaveBeenCalled();
  });

  it('fails with the error of edit for an unknown card', async () => {
    const file = join(dir, 'content.adoc');
    writeFileSync(file, 'new content');
    const error = new CardNotFoundError('a');
    ws.byKey.edit = vi.fn(async () => {
      throw error;
    });

    expect(await cli(`edit a ${file}`)).toBe(1);
    expect({ stdout, stderr }).toEqual({
      stdout: '',
      stderr: `${error.message}\n`,
    });
  });
});
