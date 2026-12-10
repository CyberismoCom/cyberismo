// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import { concurrencyLimit } from '../../src/middleware/concurrency.js';

// A route whose requests end only when the test lets them.
function gatedApp(limit: number) {
  const started: string[] = [];
  const gates = new Map<string, () => void>();
  const app = new Hono();
  app.use(concurrencyLimit(limit));
  app.get('/:id', async (c) => {
    const id = c.req.param('id');
    started.push(id);
    await new Promise<void>((resolve) => gates.set(id, resolve));
    if (id === 'fail') throw new Error('failed');
    return c.text(id);
  });
  return { app, started, open: (id: string) => gates.get(id)!() };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('concurrencyLimit', () => {
  it('runs at most the limit at once, and the others in order', async () => {
    const { app, started, open } = gatedApp(2);
    const responses = ['a', 'b', 'c', 'd'].map((id) => app.request(`/${id}`));
    await settle();
    expect(started).toEqual(['a', 'b']);
    open('b');
    await settle();
    expect(started).toEqual(['a', 'b', 'c']);
    open('a');
    await settle();
    expect(started).toEqual(['a', 'b', 'c', 'd']);
    open('c');
    open('d');
    const texts = await Promise.all(
      responses.map(async (r) => (await r).text()),
    );
    expect(texts).toEqual(['a', 'b', 'c', 'd']);
  });

  it('frees the place of a request that fails', async () => {
    const { app, started, open } = gatedApp(1);
    const failed = app.request('/fail');
    const next = app.request('/next');
    await settle();
    expect(started).toEqual(['fail']);
    open('fail');
    expect((await failed).status).toBe(500);
    await settle();
    expect(started).toEqual(['fail', 'next']);
    open('next');
    expect(await (await next).text()).toBe('next');
  });
});
