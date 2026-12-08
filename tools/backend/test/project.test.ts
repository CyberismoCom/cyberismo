// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, afterEach, describe, expect, test, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { MockAuthProvider, MOCK_ROLE_COOKIE } from '../src/auth/mock.js';
import type { CleanResult } from '@cyberismo/model';
import { cleanupTempTestData, createTempTestData } from './test-utils.js';
import {
  openTestWorkspace,
  directoryOf,
} from './helpers/open-test-workspace.js';

type ProjectResponse = {
  name: string;
  cardKeyPrefix: string;
  description: string;
  category: string;
  modules: {
    name: string;
    cardKeyPrefix: string;
    scope: string;
    readOnly: boolean;
  }[];
};

// A local template card of the fixture that stores null placeholders.
const TEMPLATE_CARD_KEY = 'test_y4i5enly';
const TEMPLATE_CARD_FILE = path.join(
  '.cards',
  'local',
  'templates',
  'allDataTypes',
  'c',
  TEMPLATE_CARD_KEY,
  'index.json',
);

let app: ReturnType<typeof createApp>;
let tempTestDataPath: string;

// Whichever hub the fixture project declares is the one served locally, so
// the mock cannot drift from the fixture. It answers with this repository's
// own hub content - the file the default hub serves once a change is merged -
// so a schema change and the hub data it implies are tested together instead
// of against whatever the published hub still holds.
const FIXTURE_HUB = (
  JSON.parse(
    readFileSync(
      new URL(
        '../../../module-test/.cards/local/cardsConfig.json',
        import.meta.url,
      ),
      'utf-8',
    ),
  ) as { hubs: { location: string }[] }
).hubs[0].location;

const HUB_PAYLOAD = JSON.parse(
  readFileSync(
    new URL('../../assets/src/hub/moduleList.json', import.meta.url),
    'utf-8',
  ),
) as { modules: { name: string }[] };

const HUB_FILE_URL = new URL(
  'moduleList.json',
  FIXTURE_HUB.endsWith('/') ? FIXTURE_HUB : `${FIXTURE_HUB}/`,
).toString();

// The hub the fixture points at is served locally. Reaching for the real one
// makes these tests depend on the network, where they flake once several test
// files fetch it at the same time. Installed before the project is opened,
// because opening it is itself allowed to populate the hub cache.
let hubFetch: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  hubFetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input) === HUB_FILE_URL) {
        return new Response(JSON.stringify(HUB_PAYLOAD), {
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Cannot reach ${String(input)}`);
    }) as ReturnType<typeof vi.spyOn>;
});

afterEach(() => {
  vi.restoreAllMocks();
});

beforeEach(async () => {
  tempTestDataPath = await createTempTestData('module-test');
  const ws = await openTestWorkspace(tempTestDataPath);
  app = createApp(new MockAuthProvider(), directoryOf(ws));
});

afterEach(async () => {
  await cleanupTempTestData(tempTestDataPath);
});

describe('Project endpoints', () => {
  test('GET /api/project returns project info', async () => {
    const response = await app.request('/api/workspaces/test/project');
    expect(response.status).toBe(200);
    const result = (await response.json()) as ProjectResponse;

    expect(result.name).toBeTruthy();
    expect(result.cardKeyPrefix).toBeTruthy();
    expect(Array.isArray(result.modules)).toBe(true);
  });

  test('PATCH /api/project updates the name and answers with no body', async () => {
    const response = await app.request('/api/workspaces/test/project', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Updated Project Name' }),
    });

    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    const project = await app.request('/api/workspaces/test/project');
    expect(((await project.json()) as ProjectResponse).name).toBe(
      'Updated Project Name',
    );
  });

  test.each([{ cardKeyPrefix: 'projtest' }, { unknown: 'x' }])(
    'PATCH /api/project refuses the unknown setting in %j',
    async (body) => {
      const response = await app.request('/api/workspaces/test/project', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
      expect((await app.request('/api/workspaces/test/project')).status).toBe(
        200,
      );
    },
  );

  test('PUT /api/project/prefix renames the prefix and answers with it only', async () => {
    const response = await app.request('/api/workspaces/test/project/prefix', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cardKeyPrefix: 'projtest' }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ cardKeyPrefix: 'projtest' });
  });

  test.each([
    {},
    { cardKeyPrefix: '' },
    { cardKeyPrefix: 'other', name: 'Other' },
  ])('PUT /api/project/prefix refuses the body %j', async (body) => {
    const response = await app.request('/api/workspaces/test/project/prefix', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(400);
  });

  // The data-handler owns the prefix rules; a prefix they refuse is the
  // caller's error.
  test.each(['ab', 'ABC', 'abcdefghijk', 'test'])(
    'PUT /api/project/prefix refuses the prefix %j with 400, renaming nothing',
    async (cardKeyPrefix) => {
      const response = await app.request(
        '/api/workspaces/test/project/prefix',
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ cardKeyPrefix }),
        },
      );

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'validation' });
      const project = await app.request('/api/workspaces/test/project');
      expect(((await project.json()) as ProjectResponse).cardKeyPrefix).toBe(
        'test',
      );
    },
  );

  test('a renamed project is served under its new prefix only', async () => {
    const response = await app.request('/api/workspaces/test/project/prefix', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cardKeyPrefix: 'projtest' }),
    });
    expect(response.status).toBe(200);

    expect((await app.request('/api/workspaces/projtest/project')).status).toBe(
      200,
    );
    const old = await app.request('/api/workspaces/test/project');
    expect(old.status).toBe(404);
    expect(await old.json()).toEqual({
      error: "Workspace 'test' not found",
      code: 'not-found',
      message: "Workspace 'test' not found",
      details: { prefix: 'test' },
    });
  });

  test('PATCH /api/workspaces/:projectPrefix/project updates description and category', async () => {
    const response = await app.request('/api/workspaces/test/project', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        description: 'A project for testing',
        category: 'Testing',
      }),
    });

    expect(response.status).toBe(204);
    const result = (await (
      await app.request('/api/workspaces/test/project')
    ).json()) as ProjectResponse;
    expect(result.description).toBe('A project for testing');
    expect(result.category).toBe('Testing');
  });

  test('PATCH /api/workspaces/:projectPrefix/project clears description and category with empty string', async () => {
    await app.request('/api/workspaces/test/project', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ description: 'set', category: 'set' }),
    });

    const response = await app.request('/api/workspaces/test/project', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ description: '', category: '' }),
    });

    expect(response.status).toBe(204);
    const result = (await (
      await app.request('/api/workspaces/test/project')
    ).json()) as ProjectResponse;
    expect(result.description).toBe('');
    expect(result.category).toBe('');
  });

  test('GET /api/project/modules/importable returns the importable modules', async () => {
    const response = await app.request(
      '/api/workspaces/test/project/modules/importable',
    );
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toHaveLength(HUB_PAYLOAD.modules.length);
  });

  test('POST /api/project/modules returns 400 for missing source', async () => {
    const response = await app.request('/api/workspaces/test/project/modules', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(400);
  });

  test('POST /api/project/modules returns 400 for non-git source', async () => {
    const response = await app.request('/api/workspaces/test/project/modules', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'not-a-git-url' }),
    });
    expect(response.status).toBe(400);
  });

  test('POST /api/project/clean with dryRun reports findings without changing cards', async () => {
    const cardFile = path.join(tempTestDataPath, TEMPLATE_CARD_FILE);
    const before = await readFile(cardFile, 'utf-8');

    const response = await app.request('/api/workspaces/test/project/clean', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dryRun: true }),
    });

    expect(response.status).toBe(200);
    const result = (await response.json()) as CleanResult;
    expect(result.dryRun).toBe(true);
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.findings[0].reason).toBe('null-value');
    expect(result.findings.map((finding) => finding.cardKey)).toContain(
      TEMPLATE_CARD_KEY,
    );
    expect(result.cardCount).toBeGreaterThan(0);
    expect(result.skippedCards).toEqual([]);
    expect(await readFile(cardFile, 'utf-8')).toBe(before);
  });

  test('POST /api/project/clean with dryRun false removes the unused values', async () => {
    const cardFile = path.join(tempTestDataPath, TEMPLATE_CARD_FILE);

    const response = await app.request('/api/workspaces/test/project/clean', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dryRun: false }),
    });

    expect(response.status).toBe(200);
    const result = (await response.json()) as CleanResult;
    expect(result.dryRun).toBe(false);
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.failedCards).toEqual([]);

    const metadata = JSON.parse(await readFile(cardFile, 'utf-8'));
    expect(Object.values(metadata)).not.toContain(null);
  });

  test('POST /api/project/clean returns 400 for a non-boolean dryRun', async () => {
    const response = await app.request('/api/workspaces/test/project/clean', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dryRun: 'yes' }),
    });

    expect(response.status).toBe(400);
  });

  // A request without a body must not fall through to a real clean.
  test('POST /api/project/clean returns 400 without a body', async () => {
    const cardFile = path.join(tempTestDataPath, TEMPLATE_CARD_FILE);
    const before = await readFile(cardFile, 'utf-8');

    const response = await app.request('/api/workspaces/test/project/clean', {
      method: 'POST',
    });

    expect(response.status).toBe(400);
    expect(await readFile(cardFile, 'utf-8')).toBe(before);
  });

  test('POST /api/project/clean blocks Editor role', async () => {
    const response = await app.request('/api/workspaces/test/project/clean', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `${MOCK_ROLE_COOKIE}=editor`,
      },
      body: JSON.stringify({ dryRun: true }),
    });

    expect(response.status).toBe(403);
  });

  test('POST /api/project/clean blocks Reader role', async () => {
    const response = await app.request('/api/workspaces/test/project/clean', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `${MOCK_ROLE_COOKIE}=reader`,
      },
      body: JSON.stringify({ dryRun: true }),
    });

    expect(response.status).toBe(403);
  });
});

describe('Hub endpoints', () => {
  type HubResponse = {
    location: string;
    displayName?: string;
    description?: string;
    modules: {
      name: string;
      displayName?: string;
      location: string;
      imported: boolean;
    }[];
  }[];

  test('GET /api/project/hubs returns configured hubs with modules', async () => {
    const response = await app.request('/api/workspaces/test/project/hubs');
    expect(response.status).toBe(200);
    const result = (await response.json()) as HubResponse;

    expect(result).toHaveLength(1);
    expect(result[0].location).toBe(FIXTURE_HUB);
    expect(result[0].modules).toHaveLength(HUB_PAYLOAD.modules.length);
    expect(result[0].modules.every((mod) => !mod.imported)).toBe(true);
  });

  test('POST and DELETE /api/project/hubs add and remove a hub', async () => {
    const location = 'https://example.com/test-hub';
    // Locations are stored as a directory URL, whichever form they arrive in.
    const stored = `${location}/`;

    const addResponse = await app.request('/api/workspaces/test/project/hubs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ location }),
    });
    expect(addResponse.status).toBe(200);

    const listResponse = await app.request('/api/workspaces/test/project/hubs');
    const hubs = (await listResponse.json()) as HubResponse;
    expect(hubs).toHaveLength(2);
    const addedHub = hubs.find((hub) => hub.location === stored);
    expect(addedHub).toBeDefined();
    // Hub is not reachable, so it has no modules.
    expect(addedHub?.modules).toHaveLength(0);

    const deleteResponse = await app.request(
      `/api/workspaces/test/project/hubs?location=${encodeURIComponent(location)}`,
      { method: 'DELETE' },
    );
    expect(deleteResponse.status).toBe(200);

    const afterDelete = (await (
      await app.request('/api/workspaces/test/project/hubs')
    ).json()) as HubResponse;
    expect(afterDelete).toHaveLength(1);
  });

  test.each([
    ['a non-HTTP scheme', 'ftp://example.com/hub'],
    ['a bare scheme', 'https://'],
    ['a string with no scheme', 'not-a-url'],
  ])('POST /api/project/hubs returns 400 for %s', async (_name, location) => {
    const response = await app.request('/api/workspaces/test/project/hubs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ location }),
    });
    expect(response.status).toBe(400);
  });

  test('POST /api/project/hubs returns 500 for duplicate hub', async () => {
    const response = await app.request('/api/workspaces/test/project/hubs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        location: FIXTURE_HUB,
      }),
    });
    expect(response.status).toBe(500);
  });

  test('DELETE /api/project/hubs returns 400 when location is missing', async () => {
    const response = await app.request('/api/workspaces/test/project/hubs', {
      method: 'DELETE',
    });
    expect(response.status).toBe(400);
  });

  test('GET /api/project/hubs serves cached data without contacting the hub', async () => {
    // First read populates the cache; the ones after it must not go out again.
    await app.request('/api/workspaces/test/project/hubs');
    hubFetch.mockClear();

    const response = await app.request('/api/workspaces/test/project/hubs');
    expect(response.status).toBe(200);
    const result = (await response.json()) as HubResponse;
    expect(result[0].modules).toHaveLength(HUB_PAYLOAD.modules.length);
    expect(hubFetch).not.toHaveBeenCalled();
  });

  test('an unreachable hub is reported but leaves the working ones usable', async () => {
    const broken = 'https://example.com/not-a-hub/';
    const addResponse = await app.request('/api/workspaces/test/project/hubs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ location: broken }),
    });
    expect(addResponse.status).toBe(200);
    const added = (await addResponse.json()) as {
      unreachable: { location: string }[];
    };
    expect(added.unreachable.map((hub) => hub.location)).toEqual([broken]);

    // The working hub still lists its modules...
    const hubs = (await (
      await app.request('/api/workspaces/test/project/hubs')
    ).json()) as HubResponse;
    expect(hubs.find((hub) => hub.location === broken)?.modules).toHaveLength(
      0,
    );
    expect(hubs.find((hub) => hub.location !== broken)?.modules).toHaveLength(
      4,
    );

    // ...and they are still importable, which the broken hub used to prevent.
    const importable = await app.request(
      '/api/workspaces/test/project/modules/importable',
    );
    expect(importable.status).toBe(200);
    expect((await importable.json()) as unknown[]).toHaveLength(
      HUB_PAYLOAD.modules.length,
    );

    const fetchResponse = await app.request(
      '/api/workspaces/test/project/hubs/fetch',
      { method: 'POST' },
    );
    expect(fetchResponse.status).toBe(200);
    const fetched = (await fetchResponse.json()) as {
      unreachable: { location: string }[];
    };
    expect(fetched.unreachable.map((hub) => hub.location)).toEqual([broken]);
  });

  test('POST /api/project/hubs/fetch refetches hub data', async () => {
    const response = await app.request(
      '/api/workspaces/test/project/hubs/fetch',
      { method: 'POST' },
    );
    expect(response.status).toBe(200);
  });
});
