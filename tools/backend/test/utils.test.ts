// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { changeSetOptionsFromEnv, listen } from '../src/utils.js';

describe('listen', () => {
  const holder = createServer();

  afterEach(() => {
    holder.close();
  });

  it('skips a port held on the host the server binds', async () => {
    holder.listen(0, '127.0.0.1');
    await once(holder, 'listening');
    const held = (holder.address() as AddressInfo).port;

    const { server, port } = await listen(
      () => new Response(),
      held,
      '127.0.0.1',
      held + 10,
    );
    server.close();

    expect(port).not.toBe(held);
  });
});

describe('changeSetOptionsFromEnv', () => {
  it('leaves every option to its default when nothing is set', () => {
    expect(changeSetOptionsFromEnv({})).toEqual({});
    expect(
      changeSetOptionsFromEnv({
        CYBERISMO_CHANGESETS_DIR: '',
        CYBERISMO_CHANGESETS_MAX_OPEN: ' ',
        CYBERISMO_CHANGESETS_AUTOPUSH: '',
      }),
    ).toEqual({});
  });

  it('reads the folder, the limit and autopush', () => {
    expect(
      changeSetOptionsFromEnv({
        CYBERISMO_CHANGESETS_DIR: '/var/lib/cyberismo/changesets',
        CYBERISMO_CHANGESETS_MAX_OPEN: '5',
        CYBERISMO_CHANGESETS_AUTOPUSH: 'true',
      }),
    ).toEqual({
      dir: '/var/lib/cyberismo/changesets',
      maxOpen: 5,
      autopush: true,
    });
    expect(
      changeSetOptionsFromEnv({ CYBERISMO_CHANGESETS_AUTOPUSH: 'false' }),
    ).toEqual({ autopush: false });
  });

  it('takes a relative folder from the working folder', () => {
    expect(
      changeSetOptionsFromEnv({ CYBERISMO_CHANGESETS_DIR: 'state' }).dir,
    ).toBe(resolve('state'));
  });

  it.each(['0', '-1', '2.5', 'three', '1e3', '99999999999999999999'])(
    'refuses %s as the limit, naming the variable',
    (value) => {
      expect(() =>
        changeSetOptionsFromEnv({ CYBERISMO_CHANGESETS_MAX_OPEN: value }),
      ).toThrow(
        `CYBERISMO_CHANGESETS_MAX_OPEN must be a positive integer, not '${value}'`,
      );
    },
  );

  it.each(['yes', '1', 'TRUE'])('refuses %s as autopush', (value) => {
    expect(() =>
      changeSetOptionsFromEnv({ CYBERISMO_CHANGESETS_AUTOPUSH: value }),
    ).toThrow(
      `CYBERISMO_CHANGESETS_AUTOPUSH must be 'true' or 'false', not '${value}'`,
    );
  });
});
