// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, beforeAll, afterAll, onTestFinished } from 'vitest';
import { logToStream } from '@cyberismo/node-common/log';
import { roleApp } from './helpers/policy.js';
import { MockAuthProvider, MOCK_ROLE_COOKIE } from '../src/auth/mock.js';
import { type QueryResult } from '@cyberismo/model';
import type {
  CardType,
  FieldType,
  LinkType,
  TemplateConfiguration,
  Workflow,
} from '@cyberismo/model';
import { createTempTestData, cleanupTempTestData } from './test-utils.js';
import {
  openTestWorkspace,
  directoryOf,
} from './helpers/open-test-workspace.js';

let app: ReturnType<typeof roleApp>;
let tempTestDataPath: string;

beforeAll(async () => {
  // Fixes weird issue with asciidoctor
  process.argv = [];
  tempTestDataPath = await createTempTestData('decision-records');
  const ws = await openTestWorkspace(tempTestDataPath);
  app = roleApp(new MockAuthProvider(), directoryOf(ws));
});

afterAll(async () => {
  await cleanupTempTestData(tempTestDataPath);
});

type CardApiResponse = QueryResult<'card'>;

type ProjectInfoResponse = {
  name: string;
  prefix: string;
  workflows: Workflow[];
  cardTypes: CardType[];
};

test('/api/projects/:prefix/cards returns a project with a list of cards', async () => {
  const response = await app.request('/api/projects/decision/cards');
  expect(response).not.toBe(null);

  const result = (await response.json()) as ProjectInfoResponse;
  expect(response.status).toBe(200);
  expect(result.name).toBe('decision');
  expect(result.workflows.length).toBeGreaterThan(0);
  expect(result.cardTypes.length).toBeGreaterThan(0);
});

test.each([
  [
    '',
    {
      title: 'Decision Records',
      workflowState: 'Created',
      cardType: 'decision/cardTypes/simplepage',
      cardTypeDisplayName: 'Simple card type',
      labels: ['test', 'test-two'],
      links: [],
      notifications: [],
      fields: [],
      policyChecks: { successes: [], failures: [] },
      deniedOperations: { move: [], delete: [] },
      transitions: expect.any(Array),
      parent: expect.any(String),
      children: expect.any(Array),
    },
    ['rawContent', 'renderedContent', 'adocContent'],
  ],
  [
    '/content',
    { adocContent: expect.stringContaining('= Decision Records'), parts: {} },
    ['rawContent', 'fields'],
  ],
  [
    '/source',
    {
      key: 'decision_5',
      metadata: {
        title: 'Decision Records',
        cardType: 'decision/cardTypes/simplepage',
        workflowState: 'Created',
      },
      content: expect.stringContaining('{{#createCards}}'),
      attachments: [expect.objectContaining({ fileName: 'games.jpg' })],
    },
    ['adocContent', 'fields', 'path'],
  ],
])(
  'GET /api/projects/decision/cards/decision_5%s returns its part of the card',
  async (route, expected, mustNotHave) => {
    const response = await app.request(
      `/api/projects/decision/cards/decision_5${route}`,
    );
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toMatchObject(expected);
    for (const property of mustNotHave) {
      expect(result).not.toHaveProperty(property);
    }
  },
);

test('POST /api/projects/decision/cards/decision_5/parse returns the parts of the posted content', async () => {
  const response = await app.request(
    '/api/projects/decision/cards/decision_5/parse',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content:
          'Title: {{#field}}"field": "title", "display": "inline"{{/field}}',
      }),
    },
  );
  expect(response.status).toBe(200);
  const result = await response.json();
  const id = /^Title: cyberismo-part:([0-9a-f]{64})\[\]$/.exec(
    result.adocContent.trim(),
  )?.[1];
  expect(result.parts).toEqual({
    [id!]: {
      kind: 'macro',
      macro: 'field',
      options: {
        cardKey: 'decision_5',
        field: 'title',
        display: 'inline',
        showLabel: false,
      },
    },
  });
});

test('/api/projects/:prefix/cards/:key/content logs an unresolved xref at debug', async () => {
  const path = await createTempTestData('decision-records');
  try {
    writeFileSync(
      join(path, 'cardRoot', 'decision_5', 'index.adoc'),
      'See xref:decision_gone.adoc[Gone].\n',
    );
    const linking = roleApp(
      new MockAuthProvider(),
      directoryOf(await openTestWorkspace(path)),
    );
    const logs = captureLogs('debug');

    const response = await linking.request(
      '/api/projects/decision/cards/decision_5/content',
    );

    expect(response.status).toBe(200);
    expect(logs()).toContainEqual(
      expect.objectContaining({
        level: 20,
        cardKey: 'decision_5',
        warning: expect.objectContaining({ code: 'xref-unresolved' }),
      }),
    );
  } finally {
    await cleanupTempTestData(path);
  }
});

test('POST /api/projects/decision/cards/decision_5/parse logs an unresolved xref at debug', async () => {
  const logs = captureLogs('debug');

  const response = await app.request(
    '/api/projects/decision/cards/decision_5/parse',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'See xref:decision_gone.adoc[Gone].\n' }),
    },
  );

  expect(response.status).toBe(200);
  expect(logs()).toContainEqual(
    expect.objectContaining({
      level: 20,
      cardKey: 'decision_5',
      warning: expect.objectContaining({ code: 'xref-unresolved' }),
    }),
  );
});

test.each(['', '/content', '/source'])(
  'GET /api/projects/decision/cards/bogus_999%s returns 404',
  async (route) => {
    const response = await app.request(
      `/api/projects/decision/cards/bogus_999${route}`,
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'not-found' });
  },
);

test.each(['/content', '/source'])(
  'GET /api/projects/decision/cards/decision_5%s blocks the Connector role',
  async (route) => {
    const response = await app.request(
      `/api/projects/decision/cards/decision_5${route}`,
      { headers: { cookie: `${MOCK_ROLE_COOKIE}=connector` } },
    );
    expect(response.status).toBe(404);
  },
);

test.each([
  ['two keys', ['decision_5', 'decision_6'], 200, ['decision_5', 'decision_6']],
  ['an unknown key', ['decision_5', 'bogus_999'], 200, ['decision_5']],
  ['only unknown keys', ['bogus_999'], 200, []],
  [
    'an injection-shaped key',
    ['decision_5). result(X) :- projectCard(X', 'decision_5'],
    200,
    ['decision_5'],
  ],
  ['101 keys', Array.from({ length: 101 }, () => 'decision_5'), 400, []],
])(
  'POST /api/projects/decision/cards/batch with %s',
  async (_, keys, status, answered) => {
    const response = await app.request('/api/projects/decision/cards/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys }),
    });
    expect(response.status).toBe(status);
    if (status === 200) {
      const result = (await response.json()) as Record<string, CardApiResponse>;
      expect(Object.keys(result).sort()).toEqual(answered);
      for (const key of answered) {
        expect(result[key].key).toBe(key);
      }
    }
  },
);

test('/api/projects/decision/cards/decision_1/a/the-needle.heic returns an attachment file', async () => {
  const response = await app.request(
    '/api/projects/decision/cards/decision_1/a/the-needle.heic',
  );
  expect(response).not.toBe(null);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('image/heic');
  expect(response.body).not.toBe(null);
});

async function uploadAttachment(fileName: string) {
  const form = new FormData();
  form.append('files', new File(['png'], fileName, { type: 'image/png' }));
  const upload = await app.request(
    '/api/projects/decision/cards/decision_5/attachments',
    { method: 'POST', body: form },
  );
  expect(upload.status).toBe(200);
}

const attachmentUrl = (path: string) =>
  `/api/projects/decision/cards/decision_5/a/${path}`;

test('an attachment whose name is not Latin-1 is served', async () => {
  // macOS names screenshots with a narrow no-break space (U+202F) before AM/PM.
  const fileName = 'Screenshot 2026-12-11 at 10.15.32\u202FAM ä (1).png';
  await uploadAttachment(fileName);

  const response = await app.request(
    attachmentUrl(encodeURIComponent(fileName)),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('image/png');
  expect(response.headers.get('content-disposition')).toBe(
    'attachment; filename="Screenshot 2026-12-11 at 10.15.32_AM _ (1).png"; ' +
      "filename*=UTF-8''Screenshot%202026-12-11%20at%2010.15.32%E2%80%AFAM%20%C3%A4%20%281%29.png",
  );
});

test('an attachment whose name holds % is served', async () => {
  // Decoding a name again would throw on `100% done.png`, and would turn
  // `100%25 done.png` into its neighbour `100% done.png`.
  await uploadAttachment('100% done.png');
  await uploadAttachment('100%25 done.png');

  const lone = await app.request(attachmentUrl('100%25%20done.png'));
  expect(lone.status).toBe(200);
  expect(lone.headers.get('content-disposition')).toContain(
    'filename="100% done.png"',
  );

  const literal = await app.request(attachmentUrl('100%2525%20done.png'));
  expect(literal.status).toBe(200);
  expect(literal.headers.get('content-disposition')).toContain(
    'filename="100%25 done.png"',
  );
});

test('a link the editor encoded twice still finds its attachment', async () => {
  await uploadAttachment('my report.png');

  const response = await app.request(attachmentUrl('my%2520report.png'));
  expect(response.status).toBe(200);
  expect(response.headers.get('content-disposition')).toContain(
    'filename="my report.png"',
  );
});

test('/api/cards/export-pdf returns a PDF buffer', async () => {
  const response = await app.request(
    '/api/projects/decision/cards/export-pdf',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Exported file',
        cardKey: 'decision_5',
        name: 'exported-file',
        exportChildCards: false,
      }),
    },
  );
  const buffer = await response.arrayBuffer();
  const magicBytes = new TextDecoder().decode(buffer.slice(0, 4));

  expect(response).not.toBe(null);
  expect(response.status).toBe(200);
  expect(magicBytes).toBe('%PDF');
}, 30000);

// Runs `run` with a stub asciidoctor-pdf on PATH.
async function withPdfStub<T>(script: string, run: () => Promise<T>) {
  const binDir = mkdtempSync(join(tmpdir(), 'cyberismo-pdf-stub-'));
  const stub = join(binDir, 'asciidoctor-pdf');
  writeFileSync(stub, `#!/bin/sh\n${script}`);
  chmodSync(stub, 0o755);
  const originalPath = process.env.PATH;
  process.env.PATH = `${binDir}:${originalPath}`;
  try {
    return await run();
  } finally {
    process.env.PATH = originalPath;
    rmSync(binDir, { recursive: true, force: true });
  }
}

const exportPdf = () =>
  app.request('/api/projects/decision/cards/export-pdf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Exported file',
      cardKey: 'decision_5',
      name: 'exported-file',
      exportChildCards: false,
    }),
  });

// The stub echoes the AsciiDoc source it is given as the "PDF".
test.runIf(process.platform === 'linux')(
  '/api/cards/export-pdf fills in the document fields the request leaves unset',
  async () => {
    const today = new Date().toISOString().split('T')[0];
    const source = await withPdfStub('cat\n', async () =>
      (await exportPdf()).text(),
    );
    expect(source).toMatch(/^= Exported file\nexported-file\n/);
    expect(source).toContain(':revnumber: 1.0.0\n');
    expect(source).toContain(`:revdate: ${today}\n`);
    expect(source).toContain(':revremark: Initial version\n');
  },
);

// The stub echoes the AsciiDoc source; decision_6 is hidden in a project of its own.
test.skipIf(process.platform === 'win32').each([false, true])(
  '/api/cards/export-pdf with includeHidden %s holds the hidden child as asked',
  async (includeHidden) => {
    const path = await createTempTestData('decision-records');
    try {
      writeFileSync(
        join(path, '.cards', 'local', 'calculations', 'test', 'calculation.lp'),
        'hiddenInTreeView(decision_6).\n',
        { flag: 'a' },
      );
      const ws = await openTestWorkspace(path);
      const hiddenApp = roleApp(new MockAuthProvider(), directoryOf(ws));

      const source = await withPdfStub('cat\n', async () =>
        (
          await hiddenApp.request('/api/projects/decision/cards/export-pdf', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              title: 'Exported file',
              cardKey: 'decision_5',
              name: 'exported-file',
              exportChildCards: true,
              includeHidden,
            }),
          })
        ).text(),
      );

      expect(source.includes('[[decision_6]]')).toBe(includeHidden);
    } finally {
      await cleanupTempTestData(path);
    }
  },
);

// The stub fails with a server path in its output.
test.runIf(process.platform === 'linux')(
  '/api/cards/export-pdf logs failure diagnostics instead of sending them',
  async () => {
    const logs = captureLogs('warn');
    const response = await withPdfStub(
      'cat > /dev/null\necho "asciidoctor: ERROR: /srv/secret/path" >&2\nexit 1\n',
      exportPdf,
    );
    expect(response.status).toBe(500);
    const message = 'Asciidoctor-pdf failed with code 1';
    expect(await response.json()).toEqual({
      error: message,
      code: 'internal',
      message,
    });
    const failures = logs().filter((record) => record.level === 50);
    expect(failures).toEqual([
      expect.objectContaining({
        msg: 'Request failed',
        err: expect.objectContaining({
          message,
          diagnostics: [expect.stringContaining('/srv/secret/path')],
        }),
      }),
    ]);
    // Once, with the error.
    expect(failures[0]).not.toHaveProperty('diagnostics');
  },
);

// Collects what is logged at `level` and above until the test ends.
function captureLogs(level: 'debug' | 'warn') {
  const lines: string[] = [];
  logToStream({ stream: { write: (line) => lines.push(line) }, level });
  onTestFinished(() => logToStream({ stream: { write: () => {} } }));
  return () => lines.map((line) => JSON.parse(line));
}

// The stub reports a warning, which the app has no place to show.
test.runIf(process.platform === 'linux')(
  '/api/cards/export-pdf logs the warnings of the export',
  async () => {
    const logs = captureLogs('warn');

    const response = await withPdfStub(
      'cat > /dev/null\necho "asciidoctor: WARNING: image not found" >&2\n',
      exportPdf,
    );

    expect(response.status).toBe(200);
    expect(logs()).toContainEqual(
      expect.objectContaining({
        level: 40,
        cardKey: 'decision_5',
        msg: 'asciidoctor: WARNING: image not found',
        warning: expect.objectContaining({ code: 'pdf-rendering' }),
      }),
    );
  },
);

test('/api/cards/export-pdf returns a 400 error on a bad request', async () => {
  const response = await app.request(
    '/api/projects/decision/cards/export-pdf',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'test' }),
    },
  );

  expect(response).not.toBe(null);
  expect(response.status).toBe(400);
});

// title, name and version are interpolated into the exported document's AsciiDoc
// header, so a line break in one of them injects header attribute entries.
test('/api/cards/export-pdf returns a 400 error on a multiline title', async () => {
  const response = await app.request(
    '/api/projects/decision/cards/export-pdf',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Exported file\n:front-cover-image: image:/etc/passwd[]',
        cardKey: 'decision_5',
        name: 'exported-file',
        exportChildCards: false,
      }),
    },
  );

  expect(response).not.toBe(null);
  expect(response.status).toBe(400);
});

test('test invalid api path returns not found', async () => {
  const response = await app.request('/api/bogus');
  expect(response).not.toBe(null);
  expect(response.status).toBe(404);
});

test('non-existing attachment file returns an error', async () => {
  const response = await app.request(
    '/api/projects/decision/cards/decision_1/a/bogus.gif',
  );
  expect(response).not.toBe(null);
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({
    code: 'not-found',
    message: "Attachment 'bogus.gif' not found for card decision_1",
  });
});

test.each([
  [
    'reading',
    'GET',
    '/api/projects/decision/cards/decision_1/a/..%2Findex.adoc',
  ],
  [
    'removing',
    'DELETE',
    '/api/projects/decision/cards/decision_1/attachments/..%2Findex.adoc',
  ],
])(
  '%s an attachment named outside the attachment folder is a bad request',
  async (_name, method, path) => {
    const response = await app.request(path, { method });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'validation',
      message: 'Invalid attachment filename: ../index.adoc',
    });
  },
);

test('fieldTypes endpoint returns proper data', async () => {
  const response = await app.request('/api/projects/decision/fieldTypes');
  expect(response).not.toBe(null);

  const result = (await response.json()) as FieldType[];
  expect(response.status).toBe(200);
  expect(result.length).toBe(9);
  expect(result[0].name).toBe('decision/fieldTypes/admins');
  expect(result[0].displayName).toBe('Administrators');
  expect(result[0].description).toBe('List of admin persons');
  expect(result[0].dataType).toBe('list');
});

test('linkTypes endpoint returns proper data', async () => {
  const response = await app.request('/api/projects/decision/linkTypes');
  expect(response).not.toBe(null);

  const result = (await response.json()) as LinkType[];
  expect(response.status).toBe(200);
  expect(result.length).toBe(2);
  expect(result[1].name).toBe('decision/linkTypes/testTypes');
  expect(result[1].sourceCardTypes[0]).toBe('decision/cardTypes/decision');
  expect(result[1].destinationCardTypes[0]).toBe(
    'decision/cardTypes/simplepage',
  );
});

test('templates endpoint returns proper data', async () => {
  const response = await app.request('/api/projects/decision/templates');
  expect(response).not.toBe(null);

  const result = (await response.json()) as TemplateConfiguration[];
  expect(response.status).toBe(200);
  expect(result.length).toBe(3);
  expect(result[0].name).toBe('decision/templates/decision');
  expect(result[0].description).toBe('description');
  expect(result[0].displayName).toBe('Decision');
  expect(result[0].category).toBe('category');
});

test('tree endpoint returns proper data', async () => {
  const response = await app.request('/api/projects/decision/tree');
  expect(response).not.toBe(null);

  const result = (await response.json()) as QueryResult<'tree'>[];
  expect(response.status).toBe(200);
  expect(result[0].key).toBe('decision_5');
  expect(result[0].title).toBe('Decision Records');
  expect(result[0].rank).toBe('0|a');
  expect(result[0].children?.at(0)?.key).toBe('decision_6');
  expect(result[0].children?.at(0)?.title).toBe(
    'Document Decisions with Decision Records',
  );
  expect(result[0].children?.at(0)?.rank).toBe('0|a');
});

test('labels endpoint returns the list of labels', async () => {
  const response = await app.request('/api/projects/decision/labels');
  expect(response).not.toBe(null);

  const result = (await response.json()) as string[];
  expect(response.status).toBe(200);
  expect(Array.isArray(result)).toBe(true);
  expect(result).toContain('test');
});

test('connectors endpoint returns connectors data', async () => {
  const response = await app.request('/api/projects/decision/connectors');
  const result = (await response.json()) as {
    name: string;
    displayName: string;
    items: { key: string; title: string }[];
  }[];
  expect(response.status).toBe(200);
  expect(Array.isArray(result)).toBe(true);
  expect(result).toHaveLength(0);
});

test('POST /api/projects/:prefix/cards/:key/links creates a link successfully', async () => {
  const response = await app.request(
    '/api/projects/decision/cards/decision_5/links',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toCard: 'decision_6',
        linkType: 'decision/linkTypes/test',
        direction: 'outbound',
      }),
    },
  );
  const result = (await response.json()) as { message: string };
  expect(response.status).toBe(200);
  expect(result.message).toBe('Link created successfully');
});

test('POST /api/projects/:prefix/cards/:key/links creates an inbound link successfully', async () => {
  // direction='inbound' means decision_6 links TO decision_5 (key is the destination)
  const response = await app.request(
    '/api/projects/decision/cards/decision_5/links',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toCard: 'decision_6',
        linkType: 'decision/linkTypes/test',
        direction: 'inbound',
      }),
    },
  );
  const result = (await response.json()) as { message: string };
  expect(response.status).toBe(200);
  expect(result.message).toBe('Link created successfully');
});

test('DELETE /api/projects/:prefix/cards/:key/links removes an inbound link successfully', async () => {
  await app.request('/api/projects/decision/cards/decision_5/links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      toCard: 'decision_6',
      linkType: 'decision/linkTypes/test',
      direction: 'inbound',
    }),
  });

  const response = await app.request(
    '/api/projects/decision/cards/decision_5/links',
    {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toCard: 'decision_6',
        linkType: 'decision/linkTypes/test',
        direction: 'inbound',
      }),
    },
  );
  const result = (await response.json()) as { message: string };
  expect(response.status).toBe(200);
  expect(result.message).toBe('Link removed successfully');
});

test('DELETE /api/projects/:prefix/cards/:key/links removes a link successfully', async () => {
  const response = await app.request(
    '/api/projects/decision/cards/decision_5/links',
    {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toCard: 'decision_6',
        linkType: 'decision/linkTypes/test',
        direction: 'outbound',
      }),
    },
  );
  const result = (await response.json()) as { message: string };
  expect(response.status).toBe(200);
  expect(result.message).toBe('Link removed successfully');
});

test('POST /api/projects/:prefix/cards/:key/links creates external link successfully', async () => {
  const response = await app.request(
    '/api/projects/decision/cards/decision_5/links',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toCard: 'jira:TEST-123',
        linkType: 'decision/linkTypes/test',
        direction: 'outbound',
      }),
    },
  );
  const result = (await response.json()) as { message: string };
  expect(response.status).toBe(200);
  expect(result.message).toBe('Link created successfully');
});

test('DELETE /api/projects/:prefix/cards/:key/links removes external link successfully', async () => {
  const response = await app.request(
    '/api/projects/decision/cards/decision_5/links',
    {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toCard: 'jira:TEST-123',
        linkType: 'decision/linkTypes/test',
        direction: 'outbound',
      }),
    },
  );
  const result = (await response.json()) as { message: string };
  expect(response.status).toBe(200);
  expect(result.message).toBe('Link removed successfully');
});

test('PUT /api/projects/:prefix/cards/:key/links returns 400 when required fields are missing', async () => {
  const response = await app.request(
    '/api/projects/decision/cards/decision_5/links',
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toCard: 'decision_6',
        linkType: 'decision/linkTypes/test',
        // missing direction, previousToCard, previousLinkType, previousDirection
      }),
    },
  );
  expect(response.status).toBe(400);
});

test('POST /api/projects/:prefix/cards/:key returns 404 for an unknown template', async () => {
  const response = await app.request('/api/projects/decision/cards/root', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ template: 'decision/templates/nope' }),
  });
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ code: 'not-found' });
});
