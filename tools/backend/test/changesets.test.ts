// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFile } from 'node:child_process';
import { cp, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  ChangeSetBusyError,
  ChangeSets,
  localFolder,
  SYSTEM_ACTOR,
  type ProjectDirectory,
} from '@cyberismo/data-handler';
import type {
  CardDiff,
  ChangeList,
  ChangeSetInfo,
  RevertPlan,
  UpdateResult,
} from '@cyberismo/model';
import { createApp } from '../src/app.js';
import { MockAuthProvider } from '../src/auth/mock.js';
import { writableProjects } from '../src/overlay.js';
import { cleanupTempTestData, createTempTestData } from './test-utils.js';

const git = (cwd: string, ...args: string[]) =>
  promisify(execFile)('git', args, { cwd }).then(({ stdout }) => stdout);

const base = '/api/projects/decision';
const removals: string[] = [];

// A new empty folder, without symbolic links in its path.
async function tempDir(name: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), name)));
  removals.push(dir);
  return dir;
}

// A copy of the project 'decision' in a git repository of its own, with
// its files committed.
async function gitProject(): Promise<string> {
  const project = await realpath(await createTempTestData('decision-records'));
  removals.push(join(project, '..'));
  await git(project, 'init', '--quiet', '--initial-branch=main');
  await git(project, 'add', '-A');
  await git(
    project,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--quiet',
    '-m',
    'Project',
  );
  return project;
}

// The project at `path`, served with changesets whose worktrees go to a
// folder of their own.
async function serve(path: string) {
  const { directory } = await localFolder(path, {
    changeSets: { dir: await tempDir('cyberismo-changesets-') },
  });
  const app = createApp(new MockAuthProvider({ roster: true }), directory);
  return { directory, app };
}

type App = ReturnType<typeof createApp>;

// A request to `app` as one of the mock roster's users: alice the
// administrator, bob the editor or carol the reader.
function requester(app: App) {
  return (
    path: string,
    {
      method = 'GET',
      body,
      user = 'bob',
    }: {
      method?: string;
      body?: unknown;
      user?: string;
    } = {},
  ) =>
    app.request(`${base}${path}`, {
      method,
      headers: {
        cookie: `mock-user=${user}`,
        ...(body !== undefined &&
          !(body instanceof FormData) && {
            'content-type': 'application/json',
          }),
      },
      ...(body !== undefined && {
        body: body instanceof FormData ? body : JSON.stringify(body),
      }),
    });
}

// Starts a changeset as bob and gives its id.
async function start(request: ReturnType<typeof requester>, title = 'Work') {
  const response = await request('/changesets', {
    method: 'POST',
    body: { title },
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as ChangeSetInfo).id;
}

// Writes `content` to a card of the changeset `id`, or of the project.
async function edit(
  request: ReturnType<typeof requester>,
  cardKey: string,
  content: string,
  id?: string,
) {
  const response = await request(
    `${id ? `/changesets/${id}` : ''}/cards/${cardKey}`,
    { method: 'PATCH', body: { content } },
  );
  expect(response.status).toBe(200);
}

// The stored content of a card in the changeset `id`, or in the project.
async function contentOf(
  request: ReturnType<typeof requester>,
  cardKey: string,
  id?: string,
): Promise<string> {
  const response = await request(
    `${id ? `/changesets/${id}` : ''}/cards/${cardKey}/source`,
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { content: string }).content;
}

const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];

// Connects to an event stream as `user`, once it is ready.
async function connect(app: App, path: string, user = 'alice') {
  const response = await app.request(`${base}${path}/events`, {
    headers: { cookie: `mock-user=${user}` },
  });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  readers.push(reader);
  const stream = { reader, text: '' };
  await nextEvent(stream, 'ready');
  return stream;
}

type Stream = Awaited<ReturnType<typeof connect>>;

// The data of the next event `name` on the stream; earlier events are
// skipped. Rejects if the stream ends first.
async function nextEvent(
  stream: { reader: ReadableStreamDefaultReader<Uint8Array>; text: string },
  name: string,
  timeoutMs = 5000,
): Promise<Record<string, unknown>> {
  let timer!: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Missing ${name}`)), timeoutMs);
  });
  const decoder = new TextDecoder();
  try {
    return await Promise.race([
      timeout,
      (async () => {
        for (;;) {
          const blocks = stream.text.split('\n\n');
          stream.text = blocks.pop()!;
          for (const [index, block] of blocks.entries()) {
            if (!block.includes(`event: ${name}\n`)) continue;
            stream.text = [...blocks.slice(index + 1), stream.text].join(
              '\n\n',
            );
            const data = block
              .split('\n')
              .find((line) => line.startsWith('data: '))!;
            return JSON.parse(data.slice(6));
          }
          const { value, done } = await stream.reader.read();
          if (done) throw new Error('Stream closed');
          stream.text += decoder.decode(value, { stream: true });
        }
      })(),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Whether the stream ends, skipping what is left on it.
async function ends(stream: Stream): Promise<boolean> {
  for (;;) {
    const { done } = await stream.reader.read();
    if (done) return true;
  }
}

afterEach(async () => {
  await Promise.all(readers.splice(0).map((reader) => reader.cancel()));
  vi.restoreAllMocks();
});

afterAll(async () => {
  for (const path of removals.splice(0)) {
    await rm(path, { recursive: true, force: true, maxRetries: 5 });
  }
});

describe('changeset routes', () => {
  let directory: ProjectDirectory;
  let app: App;
  let request: ReturnType<typeof requester>;

  beforeAll(async () => {
    ({ directory, app } = await serve(await gitProject()));
    request = requester(app);
  }, 60_000);

  afterAll(async () => {
    await directory.dispose?.();
  });

  it('starts, lists and gets a changeset, and keeps the one each user works in', async () => {
    const started = await request('/changesets', {
      method: 'POST',
      body: { title: 'Work', activate: true },
    });
    expect(started.status).toBe(201);
    const info = (await started.json()) as ChangeSetInfo;
    expect(info).toMatchObject({
      title: 'Work',
      status: 'active',
      active: true,
      owner: { id: 'mock-user-bob' },
    });
    expect(info.id).toMatch(/^[a-z0-9]{8}$/);

    const list = await request('/changesets', { user: 'carol' });
    expect(list.status).toBe(200);
    expect(
      ((await list.json()) as ChangeSetInfo[]).map(({ id }) => id),
    ).toContain(info.id);
    expect(
      await (await request(`/changesets/${info.id}`, { user: 'carol' })).json(),
    ).toMatchObject({ id: info.id, title: 'Work', active: false });

    const activeOf = async (user: string) =>
      (
        (await (await request('/changesets/active', { user })).json()) as {
          changeSet: ChangeSetInfo | null;
        }
      ).changeSet?.id ?? null;
    expect(await activeOf('bob')).toBe(info.id);
    expect(await activeOf('alice')).toBeNull();

    const activated = await request('/changesets/active', {
      method: 'PUT',
      body: { id: info.id },
      user: 'alice',
    });
    expect(activated.status).toBe(204);
    expect(await activeOf('alice')).toBe(info.id);
    const deactivated = await request('/changesets/active', {
      method: 'DELETE',
      user: 'alice',
    });
    expect(deactivated.status).toBe(204);
    expect(await activeOf('alice')).toBeNull();
  }, 30_000);

  it('refuses what the role does not allow, and input it cannot use', async () => {
    const id = await start(request);
    const statusOf = async (
      path: string,
      init: Parameters<typeof request>[1] = {},
    ) => (await request(path, init)).status;

    expect(
      await statusOf('/changesets', {
        method: 'POST',
        body: { title: 'Mine' },
        user: 'carol',
      }),
    ).toBe(403);
    expect(
      await statusOf(`/changesets/${id}/merge`, {
        method: 'POST',
        user: 'carol',
      }),
    ).toBe(403);
    expect(
      await statusOf('/changesets', { method: 'POST', body: { title: ' ' } }),
    ).toBe(400);
    expect(await statusOf('/changesets?includeClosed=maybe')).toBe(400);
    expect(
      await statusOf(`/changesets/${id}/update`, {
        method: 'POST',
        body: { decisions: { 'changed-in-project:x': 'maybe' } },
      }),
    ).toBe(400);
    expect(
      await statusOf(`/changesets/${id}/changes/decision_5/reviewed`, {
        method: 'PUT',
        body: { reviewed: true },
      }),
    ).toBe(400);
    expect(
      await statusOf(`/changesets/${id}/changes/decision_5/attachments/abc`),
    ).toBe(400);

    const missing = await request('/changesets/zzzzzzzz');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: 'not-found' });
    expect(await statusOf('/changesets/zzzzzzzz/cards/decision_5')).toBe(404);
    expect(await statusOf('/changesets/main/cards/decision_5')).toBe(404);
    expect(await statusOf('/changesets/active/cards/decision_5')).toBe(404);
  }, 30_000);

  it('serves the routes of the project inside a changeset', async () => {
    const id = await start(request);
    await edit(request, 'decision_5', 'In the changeset', id);

    expect(await contentOf(request, 'decision_5', id)).toBe('In the changeset');
    expect(await contentOf(request, 'decision_5')).not.toBe('In the changeset');
    // Writes the project's configuration refuses inside a changeset
    const hub = await request(`/changesets/${id}/project/hubs`, {
      method: 'POST',
      body: { location: 'https://example.com/hub' },
      user: 'alice',
    });
    expect(hub.status).toBe(409);
    expect(await hub.json()).toMatchObject({ code: 'changeset-blocked' });
  }, 30_000);

  it('renders an image from an attachment that only the changeset has', async () => {
    const id = await start(request);
    const form = new FormData();
    form.append(
      'files',
      new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
      'only-here.png',
    );
    const attached = await request(
      `/changesets/${id}/cards/decision_5/attachments`,
      { method: 'POST', body: form },
    );
    expect(attached.status).toBe(200);
    await edit(
      request,
      'decision_5',
      '{{#image}}"fileName": "only-here.png"{{/image}}',
      id,
    );

    const rendered = (await (
      await request(`/changesets/${id}/cards/decision_5/content`)
    ).json()) as { adocContent: string };
    const url = `${base}/changesets/${id}/cards/decision_5/a/only-here.png`;
    expect(rendered.adocContent).toContain(`image::${url}[]`);
    const image = await app.request(url, {
      headers: { cookie: 'mock-user=carol' },
    });
    expect(image.status).toBe(200);
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(
      new Uint8Array([137, 80, 78, 71]),
    );
    expect(
      (await request('/cards/decision_5/a/only-here.png', { user: 'carol' }))
        .status,
    ).toBe(404);
  }, 30_000);

  it('shows what a changeset changes, card by card, and marks and reverts a card', async () => {
    const id = await start(request);
    const form = new FormData();
    form.append(
      'files',
      new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
      'added.png',
    );
    await request(`/changesets/${id}/cards/decision_5/attachments`, {
      method: 'POST',
      body: form,
    });
    await edit(request, 'decision_5', 'Reviewed content', id);

    const list = (await (
      await request(`/changesets/${id}/changes`, { user: 'carol' })
    ).json()) as ChangeList;
    const change = list.cards.find(({ key }) => key === 'decision_5')!;
    expect(change).toMatchObject({ kind: 'modified', review: 'not-reviewed' });

    const diff = (await (
      await request(`/changesets/${id}/changes/decision_5`, { user: 'carol' })
    ).json()) as CardDiff;
    expect(diff.after?.content).toBe('Reviewed content');
    const added = diff.attachments.find(({ name }) => name === 'added.png')!;
    const blob = await request(
      `/changesets/${id}/changes/decision_5/attachments/${added.after}`,
      { user: 'carol' },
    );
    expect(blob.status).toBe(200);
    expect(blob.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    const other = await request(
      `/changesets/${id}/changes/decision_5/attachments/${'0'.repeat(40)}`,
    );
    expect(other.status).toBe(404);
    expect((await request(`/changesets/${id}/changes/decision_6`)).status).toBe(
      404,
    );

    const mark = (body: unknown) =>
      request(`/changesets/${id}/changes/decision_5/reviewed`, {
        method: 'PUT',
        body,
      });
    const stale = await mark({ reviewed: true, fingerprint: 'not-seen' });
    expect(stale.status).toBe(409);
    expect(
      (await mark({ reviewed: true, fingerprint: change.fingerprint })).status,
    ).toBe(204);
    const marked = (await (
      await request(`/changesets/${id}/changes`)
    ).json()) as ChangeList;
    expect(marked.cards.find(({ key }) => key === 'decision_5')?.review).toBe(
      'reviewed',
    );
    expect((await mark({ reviewed: false })).status).toBe(204);

    const plan = (await (
      await request(`/changesets/${id}/changes/decision_5/revert-plan`, {
        user: 'carol',
      })
    ).json()) as RevertPlan;
    expect(plan.drop.length).toBeGreaterThan(0);
    const revert = (planId: string) =>
      request(`/changesets/${id}/changes/decision_5/revert`, {
        method: 'POST',
        body: { planId },
      });
    expect((await revert('stale')).status).toBe(409);
    const reverted = await revert(plan.planId);
    expect(reverted.status).toBe(200);
    expect(((await reverted.json()) as UpdateResult).status).toBe('updated');
    const after = (await (
      await request(`/changesets/${id}/changes`)
    ).json()) as ChangeList;
    expect(after.cards.map(({ key }) => key)).not.toContain('decision_5');
  }, 60_000);

  it('updates a changeset, stops on a conflict, and merges once up to date', async () => {
    const id = await start(request);
    await edit(request, 'decision_6', 'The changeset says', id);
    await edit(request, 'decision_6', 'The project says');

    const behind = await request(`/changesets/${id}/merge`, { method: 'POST' });
    expect(behind.status).toBe(409);
    expect(await behind.json()).toMatchObject({ code: 'changeset-behind' });

    const update = (decisions?: Record<string, string>) =>
      request(`/changesets/${id}/update`, {
        method: 'POST',
        body: decisions ? { decisions } : {},
      });
    const stopped = await update();
    expect(stopped.status).toBe(200);
    const result = (await stopped.json()) as UpdateResult;
    expect(result.status).toBe('stopped');
    const questions = result.status === 'stopped' ? result.questions : [];
    expect(questions.length).toBeGreaterThan(0);
    expect(
      (await request(`/changesets/${id}/update/cancel`, { method: 'POST' }))
        .status,
    ).toBe(204);

    const updated = await update(
      Object.fromEntries(questions.map(({ id }) => [id, 'skip'])),
    );
    expect(((await updated.json()) as UpdateResult).status).toBe('updated');

    const merged = await request(`/changesets/${id}/merge`, {
      method: 'POST',
    });
    expect(merged.status).toBe(200);
    expect(await merged.json()).toMatchObject({ commit: expect.any(String) });
    expect(await (await request(`/changesets/${id}`)).json()).toMatchObject({
      status: 'merged',
    });
    const closed = await request(`/changesets/${id}/cards/decision_6`);
    expect(closed.status).toBe(410);
    expect(await closed.json()).toMatchObject({ code: 'changeset-closed' });
    expect(
      (await request(`/changesets/${id}/merge`, { method: 'POST' })).status,
    ).toBe(410);
  }, 60_000);

  it('refuses an update over edits made by hand until they are dropped', async () => {
    const id = await start(request);
    // Something for the update to bring in
    await edit(request, 'decision_6', 'In the project');
    const ws = await directory.open('decision', SYSTEM_ACTOR, undefined, {
      target: id,
    });
    await writeFile(
      join(ws.path, 'cardRoot', 'decision_5', 'index.adoc'),
      'Edited by hand',
    );

    const refused = await request(`/changesets/${id}/update`, {
      method: 'POST',
      body: {},
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: 'changeset-unrecorded',
    });
    expect(
      (await request(`/changesets/${id}/drop-unrecorded`, { method: 'POST' }))
        .status,
    ).toBe(204);
    const update = await request(`/changesets/${id}/update`, {
      method: 'POST',
      body: {},
    });
    expect(update.status).toBe(200);

    expect(
      (await request(`/changesets/${id}`, { method: 'DELETE' })).status,
    ).toBe(204);
    expect(await (await request(`/changesets/${id}`)).json()).toMatchObject({
      status: 'discarded',
    });
    expect(
      (await request(`/changesets/${id}`, { method: 'DELETE' })).status,
    ).toBe(410);
  }, 60_000);

  it('answers busy with when to try again', async () => {
    const id = await start(request);
    vi.spyOn(ChangeSets.prototype, 'update').mockRejectedValueOnce(
      new ChangeSetBusyError(id, 'merge'),
    );
    const busy = await request(`/changesets/${id}/update`, {
      method: 'POST',
      body: {},
    });
    expect(busy.status).toBe(409);
    expect(busy.headers.get('retry-after')).toBe('2');
    expect(await busy.json()).toMatchObject({ code: 'changeset-busy' });
  }, 30_000);

  it('opens a changeset through the wrapper that hides read-only projects', async () => {
    const id = await start(request);
    const wrapped = writableProjects(directory);
    const ws = await wrapped.open('decision', SYSTEM_ACTOR, undefined, {
      target: id,
    });
    const main = await wrapped.open('decision', SYSTEM_ACTOR);
    expect(ws.path).not.toBe(main.path);
    const changeSets = await wrapped.changeSets!('decision', SYSTEM_ACTOR);
    expect((await changeSets!.get(id)).id).toBe(id);
  }, 30_000);
});

describe('changeset events', () => {
  let directory: ProjectDirectory;
  let app: App;
  let request: ReturnType<typeof requester>;

  beforeAll(async () => {
    ({ directory, app } = await serve(await gitProject()));
    request = requester(app);
  }, 60_000);

  afterAll(async () => {
    await directory.dispose?.();
  });

  it("tells the project's stream and the changeset's of its lifecycle, and the changeset's of its cards", async () => {
    const project = await connect(app, '');
    const reader = await connect(app, '', 'carol');
    const id = await start(request);
    expect(await nextEvent(project, 'changeset.updated')).toMatchObject({
      id,
      action: 'started',
      userId: 'mock-user-bob',
      userName: 'Bob',
    });
    const told = await nextEvent(reader, 'changeset.updated');
    expect(told).toMatchObject({ id, action: 'started' });
    expect(told).not.toHaveProperty('userId');

    const inChangeSet = await connect(app, `/changesets/${id}`);
    await edit(request, 'decision_5', 'In the changeset', id);
    expect(await nextEvent(inChangeSet, 'card.updated')).toEqual({
      cardKey: 'decision_5',
      userId: 'mock-user-bob',
      userName: 'Bob',
    });
    await edit(request, 'decision_6', 'In the project');
    // The project's stream hears only the project's card
    expect(await nextEvent(project, 'card.updated')).toMatchObject({
      cardKey: 'decision_6',
    });

    const { fingerprint } = (
      (await (await request(`/changesets/${id}/changes`)).json()) as ChangeList
    ).cards.find(({ key }) => key === 'decision_5')!;
    await request(`/changesets/${id}/changes/decision_5/reviewed`, {
      method: 'PUT',
      body: { reviewed: true, fingerprint },
    });
    for (const stream of [project, inChangeSet]) {
      expect(await nextEvent(stream, 'changeset.updated')).toMatchObject({
        id,
        action: 'reviewed',
      });
    }

    await request(`/changesets/${id}`, { method: 'DELETE' });
    expect(await nextEvent(inChangeSet, 'changeset.updated')).toMatchObject({
      id,
      action: 'closed',
    });
    expect(await ends(inChangeSet)).toBe(true);
    const actions: unknown[] = [];
    for (;;) {
      const event = await nextEvent(project, 'changeset.updated');
      actions.push(event.action);
      if (event.action === 'discarded') break;
    }
    expect(actions).toEqual(['closed', 'discarded']);
  }, 60_000);

  it('tells how far an update is', async () => {
    const id = await start(request);
    await edit(request, 'decision_5', 'Changed in the changeset', id);
    await edit(request, 'decision_6', 'Changed in the project');
    const project = await connect(app, '');

    await request(`/changesets/${id}/update`, { method: 'POST', body: {} });

    const updating = await nextEvent(project, 'changeset.updated');
    expect(updating).toMatchObject({
      id,
      action: 'updating',
      progress: { steps: expect.any(Number) },
    });
    let event = updating;
    while (event.action === 'updating') {
      event = await nextEvent(project, 'changeset.updated');
    }
    expect(event).toMatchObject({ id, action: 'updated' });
  }, 60_000);
});

describe('changesets of a project without git', () => {
  it('are refused as unavailable', async () => {
    const path = await createTempTestData('decision-records');
    try {
      const { directory, app } = await serve(path);
      const response = await requester(app)('/changesets');
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'conflict' });
      await directory.dispose?.();
    } finally {
      await cleanupTempTestData(path);
    }
  }, 30_000);
});

describe('the test reset', () => {
  it('closes the changesets of the projects it reopens', async () => {
    const project = await gitProject();
    const golden = `${project}.golden`;
    removals.push(golden);
    await cp(project, golden, { recursive: true });
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('npm_config_project_path', project);
    vi.stubEnv('CYBERISMO_GOLDEN_PATH', golden);
    try {
      const { directory, app } = await serve(project);
      const request = requester(app);
      const id = await start(request);
      const inChangeSet = await connect(app, `/changesets/${id}`);

      const reset = await app.request('/api/test/reset', { method: 'POST' });

      expect(reset.status).toBe(204);
      expect(await nextEvent(inChangeSet, 'changeset.updated')).toMatchObject({
        id,
        action: 'closed',
      });
      expect(await ends(inChangeSet)).toBe(true);
      expect(await (await request('/changesets')).json()).toEqual([]);
      await directory.dispose?.();
    } finally {
      vi.unstubAllEnvs();
    }
  }, 60_000);
});
