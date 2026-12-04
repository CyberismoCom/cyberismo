// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CardAttachment } from '@cyberismo/model';

import { treeOrder } from '../../../src/domain/actions/order.js';
import { compareAttachments } from '../../../src/shared/utils/card-utils.js';
import { compareText } from '../../../src/shared/utils/common-utils.js';
import { compare, sortItems } from '../../../src/shared/utils/lexorank.js';
import type { CardTree } from '../../../src/state/cards/card-tree.js';
import type { Checkout } from '../../../src/state/checkout/checkout.js';

const run = promisify(execFile);
const packageDir = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const moduleUrl = (path: string) =>
  pathToFileURL(join(packageDir, 'src', path)).href;

// The loader that runs the TypeScript sources in a child process, if this
// package can resolve it; tsx is a dependency of the workspace root.
const tsxLoader = (() => {
  try {
    const require = createRequire(join(packageDir, 'package.json'));
    return pathToFileURL(require.resolve('tsx')).href;
  } catch {
    return undefined;
  }
})();

// Pairs that a Danish or a Czech collation orders the other way round from
// their code units: 'aa' is 'å' after 'z' in Danish, 'ch' is a letter after
// 'h' in Czech.
const PAIRS: [string, string][] = [
  ['0|aa', '0|z'],
  ['ch', 'h'],
];

const attachment = (card: string, fileName: string) =>
  ({ card, fileName }) as CardAttachment;

// A tree with one card under the root.
const treeWith = (name: string, key: string) =>
  ({
    name,
    childrenOf: (parent: string) => (parent === 'root' ? [key] : []),
    siblingsOf: () => [key],
  }) as unknown as CardTree & { name: string };

describe('locale-free order', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Makes every localeCompare in this process collate as in `locale`.
  function collateAs(locale: string) {
    const collator = new Intl.Collator(locale);
    vi.spyOn(String.prototype, 'localeCompare').mockImplementation(function (
      this: string,
      that: string,
    ) {
      return collator.compare(this, that);
    });
  }

  it.each(['da', 'cs'])(
    'orders ranks, attachments and templates by code units under %s',
    (locale) => {
      collateAs(locale);
      expect(PAIRS.some(([a, b]) => a.localeCompare(b) > 0)).toBe(true);
      for (const [a, b] of PAIRS) {
        expect(compareText(a, b)).toBe(-1);
        expect(compare(a, b)).toBe(-1);
        expect(compare(b, a)).toBe(1);
        expect(
          compareAttachments(attachment('p_1', a), attachment('p_1', b)),
        ).toBe(-1);
      }

      const items = [
        { key: 'p_2', rank: '0|z' },
        { key: 'p_1', rank: '0|aa' },
      ];
      expect(sortItems(items, (item) => item.rank).map((i) => i.key)).toEqual([
        'p_1',
        'p_2',
      ]);

      const checkout = {
        cardTree: treeWith('', 'p_0'),
        templateTrees: () => [
          treeWith('p/templates/h', 'p_h'),
          treeWith('p/templates/z', 'p_z'),
          treeWith('p/templates/ch', 'p_ch'),
          treeWith('p/templates/aa', 'p_aa'),
        ],
      } as unknown as Checkout;
      expect([...treeOrder(checkout).keys()]).toEqual([
        'p_0',
        'p_aa',
        'p_ch',
        'p_h',
        'p_z',
      ]);
    },
  );

  // The spy above stands in for the process locale; this runs the code in a
  // process whose locale comes from its environment, as on a server.
  it.for([
    ['da_DK.UTF-8', 'da'],
    ['cs_CZ.UTF-8', 'cs'],
  ])(
    'orders by code units in a process with LANG and LC_ALL %s',
    { timeout: 30_000 },
    async ([lang, language], { skip }) => {
      if (tsxLoader === undefined) skip();
      const script = `
        const { compare } = await import(${JSON.stringify(moduleUrl('shared/utils/lexorank.ts'))});
        const { compareAttachments } = await import(${JSON.stringify(moduleUrl('shared/utils/card-utils.ts'))});
        const pairs = ${JSON.stringify(PAIRS)};
        console.log(JSON.stringify({
          locale: new Intl.Collator().resolvedOptions().locale,
          native: pairs.map(([a, b]) => Math.sign(a.localeCompare(b))),
          compare: pairs.map(([a, b]) => compare(a, b)),
          attachments: pairs.map(([a, b]) =>
            compareAttachments({ card: 'p_1', fileName: a }, { card: 'p_1', fileName: b })),
        }));`;
      const { stdout } = await run(
        process.execPath,
        ['--import', tsxLoader!, '--input-type=module', '-e', script],
        {
          cwd: packageDir,
          env: { ...process.env, LANG: lang, LC_ALL: lang },
        },
      );
      const result = JSON.parse(stdout);
      // Windows takes the locale from the system, not the environment.
      if (!result.locale.startsWith(language)) skip();
      expect(result.native).toContain(1);
      expect(result.compare).toEqual([-1, -1]);
      expect(result.attachments).toEqual([-1, -1]);
    },
  );
});
