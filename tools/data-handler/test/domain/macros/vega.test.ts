// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { logToStream } from '@cyberismo/node-common/log';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { View } from 'vega';

import { evaluateMacros } from '../../../src/domain/macros/registry.js';
import type { Checkout } from '../../../src/state/checkout/checkout.js';

// Vega and vega-lite macros use nothing of the project.
const checkout = {} as Checkout;

const MARKER = `secret-${Math.random().toString(36).slice(2)}`;

let dir: string;
let dataFile: string;
let server: Server;
let serverUrl: string;
const requests: string[] = [];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cyberismo-vega-'));
  dataFile = join(dir, 'data.csv');
  await writeFile(dataFile, `label\n${MARKER}\n`);

  server = createServer((req, res) => {
    requests.push(req.url ?? '');
    res.setHeader('Content-Type', 'text/csv');
    res.end(`label\n${MARKER}\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // The first render loads vega and the SVG sanitizer, which takes seconds.
  await renderStatic('vega', { marks: [] });
}, 60_000);

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

async function renderStatic(macro: 'vega' | 'vegaLite', spec: object) {
  return evaluateMacros(
    `{{#${macro}}}"spec": ${JSON.stringify(spec)}{{/${macro}}}`,
    { mode: 'static', checkout, cardKey: 'test_1', context: 'localApp' },
  );
}

// The static output embeds the SVG as base64; decode it to search it.
function decoded(result: string) {
  return result.replace(
    /data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/g,
    (_, base64: string) => Buffer.from(base64, 'base64').toString('utf-8'),
  );
}

function vegaTextSpec(data: object) {
  return {
    width: 100,
    height: 100,
    data: [{ name: 'table', format: { type: 'csv' }, ...data }],
    marks: [
      {
        type: 'text',
        from: { data: 'table' },
        encode: { enter: { text: { field: 'label' } } },
      },
    ],
  };
}

function vegaLiteTextSpec(data: object) {
  return {
    data: { format: { type: 'csv' }, ...data },
    mark: 'text',
    encoding: { text: { field: 'label' } },
  };
}

function expectRefused(result: string) {
  expect(decoded(result)).not.toContain(MARKER);
  expect(result).toContain('Macro Error');
  expect(result).toContain('Not loaded');
  expect(result).not.toContain('image::');
}

describe('vega macros rendered on the server', () => {
  it('render a vega chart with inline values', async () => {
    const result = await renderStatic(
      'vega',
      vegaTextSpec({ values: [{ label: 'inline-label' }], format: {} }),
    );
    expect(result).toContain('image::data:image/svg+xml;base64,');
    expect(result).not.toContain('Macro Error');
    expect(decoded(result)).toContain('inline-label');
  });

  it.each([
    {
      macro: 'vega' as const,
      spec: {
        scales: [{ name: 'x', type: 'log', domain: [0, 10], range: [0, 1] }],
      },
      warning: 'Log scale domain includes zero',
    },
    {
      macro: 'vegaLite' as const,
      spec: {
        data: { values: [{ a: 1, b: 'x' }] },
        mark: 'bar',
        encoding: {
          x: { field: 'a', type: 'quantitative' },
          shape: { field: 'b', type: 'nominal' },
        },
      },
      warning: 'shape',
    },
  ])('log the warnings of $macro, not print them', async (example) => {
    const lines: string[] = [];
    logToStream({ stream: { write: (line) => lines.push(line) } });
    onTestFinished(() => logToStream({ stream: { write: () => {} } }));
    const consoleWarn = vi.spyOn(console, 'warn');
    onTestFinished(() => consoleWarn.mockRestore());

    await renderStatic(example.macro, example.spec);

    expect(lines.map((line) => JSON.parse(line))).toContainEqual(
      expect.objectContaining({
        level: 40,
        module: 'macro',
        macro: example.macro,
        msg: expect.stringContaining(example.warning),
      }),
    );
    expect(consoleWarn).not.toHaveBeenCalled();
  });

  it('render a vega-lite chart with inline values', async () => {
    const result = await renderStatic(
      'vegaLite',
      vegaLiteTextSpec({ values: [{ label: 'inline-label' }], format: {} }),
    );
    expect(result).toContain('image::data:image/svg+xml;base64,');
    expect(result).not.toContain('Macro Error');
    expect(decoded(result)).toContain('inline-label');
  });

  for (const [name, url] of [
    ['a file path', () => dataFile],
    ['a file URL', () => pathToFileURL(dataFile).href],
  ] as const) {
    it(`do not read vega data from ${name}`, async () => {
      expectRefused(await renderStatic('vega', vegaTextSpec({ url: url() })));
    });

    it(`do not read vega-lite data from ${name}`, async () => {
      expectRefused(
        await renderStatic('vegaLite', vegaLiteTextSpec({ url: url() })),
      );
    });
  }

  it('do not request vega or vega-lite data over HTTP', async () => {
    requests.length = 0;
    expectRefused(
      await renderStatic(
        'vega',
        vegaTextSpec({ url: `${serverUrl}/vega.csv` }),
      ),
    );
    expectRefused(
      await renderStatic(
        'vegaLite',
        vegaLiteTextSpec({ url: `${serverUrl}/vegalite.csv` }),
      ),
    );
    expect(requests).toEqual([]);
  });

  // Vega in Node fetches images only with node-canvas installed, so the
  // test checks that the URL is refused and kept out of the SVG.
  it('do not load or embed image URLs', async () => {
    const imageUrl = `${serverUrl}/image.png`;
    const result = await renderStatic('vega', {
      width: 100,
      height: 100,
      marks: [
        {
          type: 'image',
          encode: {
            enter: {
              url: { value: imageUrl },
              width: { value: 10 },
              height: { value: 10 },
            },
          },
        },
      ],
    });
    expect(result).toContain('Macro Error');
    expect(result).toContain('Not loaded');
    expect(decoded(result)).not.toContain(`href="${imageUrl}"`);
  });

  it('render a chart with links, leaving the links out', async () => {
    // An http link, since the SVG sanitizer would remove a file link anyway.
    const link = `${serverUrl}/link`;
    const result = await renderStatic('vega', {
      width: 100,
      height: 100,
      marks: [
        {
          type: 'rect',
          encode: {
            enter: {
              href: { value: link },
              width: { value: 10 },
              height: { value: 10 },
            },
          },
        },
      ],
    });
    expect(result).toContain('image::data:image/svg+xml;base64,');
    expect(result).not.toContain('Macro Error');
    expect(decoded(result)).not.toContain(link);
  });
  it('stop the view after rendering, also when a load was refused', async () => {
    const finalize = vi.spyOn(View.prototype, 'finalize');
    try {
      const timer = {
        name: 'n',
        value: 0,
        on: [{ events: 'timer{10}', update: 'n + 1' }],
      };
      await renderStatic('vega', { signals: [timer], marks: [] });
      expectRefused(
        await renderStatic('vega', {
          ...vegaTextSpec({ url: dataFile }),
          signals: [timer],
        }),
      );
      expect(finalize).toHaveBeenCalledTimes(2);
    } finally {
      finalize.mockRestore();
    }
  });
  describe('expressions', () => {
    // Unique names, to find code generated from this spec.
    const vegaSpec = {
      width: 100,
      height: 100,
      signals: [{ name: 'limitSignalXq', value: 2 }],
      data: [
        {
          name: 'table',
          values: [
            { label: 'kept', amountFieldXq: 3 },
            { label: 'dropped', amountFieldXq: 1 },
          ],
          transform: [
            { type: 'filter', expr: 'datum.amountFieldXq > limitSignalXq' },
            {
              type: 'formula',
              as: 'shown',
              expr: "datum.label + '-' + datum.amountFieldXq * 10",
            },
          ],
        },
      ],
      marks: [
        {
          type: 'text',
          from: { data: 'table' },
          encode: {
            enter: {
              text: { field: 'shown' },
              x: { signal: 'limitSignalXq * 7' },
            },
          },
        },
      ],
    };
    const vegaLiteSpec = {
      data: {
        values: [
          { label: 'kept', amountFieldXq: 3 },
          { label: 'dropped', amountFieldXq: 1 },
        ],
      },
      params: [{ name: 'limitSignalXq', value: 2 }],
      transform: [
        { filter: 'datum.amountFieldXq > limitSignalXq' },
        {
          calculate: "datum.label + '-' + datum.amountFieldXq * 10",
          as: 'shown',
        },
      ],
      mark: 'text',
      encoding: { text: { field: 'shown' } },
    };

    // Vega compiles expressions and field accessors with the Function
    // constructor unless it interprets them. Handlebars compiles its
    // templates with it too; they hold the card content as a string, so
    // they are left out.
    async function renderWatchingFunction(
      macro: 'vega' | 'vegaLite',
      spec: object,
    ) {
      const compiled: string[] = [];
      const original = globalThis.Function;
      const spy = vi.spyOn(globalThis, 'Function').mockImplementation(function (
        ...args: string[]
      ) {
        if (args[0] !== 'container') compiled.push(args.join('\n'));
        return original(...args);
      } as FunctionConstructor);
      try {
        return { result: await renderStatic(macro, spec), compiled };
      } finally {
        spy.mockRestore();
      }
    }

    for (const [macro, spec] of [
      ['vega', vegaSpec],
      ['vegaLite', vegaLiteSpec],
    ] as const) {
      it(`render ${macro} expressions without compiling them`, async () => {
        const { result, compiled } = await renderWatchingFunction(macro, spec);
        expect(result).not.toContain('Macro Error');
        const svg = decoded(result);
        expect(svg).toContain('kept-30');
        expect(svg).not.toContain('dropped');
        expect(
          compiled.filter((code) => /amountFieldXq|limitSignalXq/.test(code)),
        ).toEqual([]);
      });
    }

    it('place marks with signal expressions', async () => {
      const { result } = await renderWatchingFunction('vega', vegaSpec);
      expect(decoded(result)).toContain('translate(14,');
    });
  });
});
