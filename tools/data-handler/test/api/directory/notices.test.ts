// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { noticesFor } from '../../../src/api/directory/notices.js';
import { PERMIT_READ, type Permits } from '../../../src/api/authorization.js';
import { ActionDeniedError } from '../../../src/shared/exceptions/index.js';

describe('noticesFor', () => {
  const asked: (string | undefined)[] = [];
  const provider = async (project?: string) => {
    asked.push(project);
    return [
      { text: 'Maintenance tonight', from: 'Host' },
      ...(project === 'a'
        ? [{ text: 'A is frozen', project: 'a', from: 'Administrator' }]
        : []),
    ];
  };

  it("gives the whole instance's notices, asking the provider for them", async () => {
    asked.length = 0;
    await expect(noticesFor(provider, PERMIT_READ)).resolves.toEqual([
      { text: 'Maintenance tonight', from: 'Host' },
    ]);
    expect(asked).toEqual([undefined]);
  });

  it("gives with a project the instance's notices and that project's", async () => {
    asked.length = 0;
    await expect(noticesFor(provider, PERMIT_READ, 'a')).resolves.toEqual([
      { text: 'Maintenance tonight', from: 'Host' },
      { text: 'A is frozen', project: 'a', from: 'Administrator' },
    ]);
    expect(asked).toEqual(['a']);
  });

  it('refuses who may not read, for the instance as for a project, asking nothing', async () => {
    asked.length = 0;
    const nothing: Permits = () => false;
    await expect(noticesFor(provider, nothing)).rejects.toThrow(
      ActionDeniedError,
    );
    await expect(noticesFor(provider, nothing, 'a')).rejects.toThrow(
      ActionDeniedError,
    );
    expect(asked).toEqual([]);
  });

  it("gives no other project's notices, even when the provider does", async () => {
    const given = await noticesFor(
      async () => [{ text: 'all' }, { text: 'of b', project: 'b' }],
      PERMIT_READ,
      'a',
    );
    expect(given.map((notice) => notice.text)).toEqual(['all']);
  });
});
