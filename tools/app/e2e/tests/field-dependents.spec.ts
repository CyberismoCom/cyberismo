// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures.js';

test.describe.configure({ mode: 'serial' });

// The e2e project's "inherited" calculation makes a card's a+b its parent's
// integer. The parent's page shows its own integer and, by a field macro with
// cardKey, its child's a+b: a write to the page's card changes another card's
// value on the same page.
test.describe('Field macro of a dependent card', () => {
  let parentPath = '';
  let parentApiPath = '';

  const parentInteger = (page: Page) =>
    page.locator('.doc [data-cy="fieldMacro"]', {
      hasText: 'Integer',
      hasNotText: 'a+b',
    });
  // The value row only: the macro box also shows the child's key, which can
  // contain the expected digit.
  const childSum = (page: Page) =>
    page
      .locator('.doc [data-cy="fieldMacro"]', { hasText: 'Integer a+b' })
      .getByTestId('editableFieldRow');

  test.beforeAll(async ({ resetProject, browser, backend }) => {
    await resetProject();
    const context = await browser.newContext({ baseURL: backend.baseURL });
    try {
      const listed = await context.request.get('/api/workspaces');
      const { prefix } = (
        (await listed.json()) as { projects: { prefix: string }[] }
      ).projects[0];
      const create = async (parent: string) => {
        const created = await context.request.post(
          `/api/workspaces/${prefix}/cards/${parent}`,
          { data: { template: 'test/templates/allDataTypes' } },
        );
        expect(created.ok()).toBeTruthy();
        return ((await created.json()) as { key: string }[])[0].key;
      };
      const parent = await create('root');
      const child = await create(parent);
      parentPath = `/workspaces/${prefix}/cards/${parent}`;
      parentApiPath = `/api/workspaces/${prefix}/cards/${parent}`;
      const patched = await context.request.put(`${parentApiPath}/content`, {
        data: {
          content: [
            '{{#field}}"field": "test/fieldTypes/integer"{{/field}}',
            `{{#field}}"cardKey": "${child}", "field": "test/fieldTypes/aPlusB"{{/field}}`,
          ].join('\n\n'),
        },
      });
      expect(patched.ok()).toBeTruthy();
    } finally {
      await context.close();
    }
  });

  test.beforeEach(async ({ page }) => {
    await page.goto(parentPath);
    await expect(page.getByTestId('metadataView')).toBeVisible();
  });

  test("a save on the page's card updates the other card's value", async ({
    page,
  }) => {
    const integer = parentInteger(page);
    await integer.getByTestId('editableFieldRow').click();
    await integer.getByRole('spinbutton').fill('7');
    await integer.getByTestId('fieldSaveButton').click();

    await expect(childSum(page)).toHaveText(/\D7$/);
  });

  test("another user's write to the page's card updates the other card's value", async ({
    page,
    browser,
    backend,
  }) => {
    const bob = await browser.newContext({ baseURL: backend.baseURL });
    try {
      await bob.addCookies([
        { name: 'mock-user', value: 'bob', url: backend.baseURL },
      ]);
      const patched = await bob.request.patch(`${parentApiPath}/fields`, {
        data: { field: 'test/fieldTypes/integer', value: 9 },
      });
      expect(patched.ok()).toBeTruthy();
    } finally {
      await bob.close();
    }

    await expect(childSum(page)).toHaveText(/\D9$/);
  });
});
