// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { type Page, expect } from '@playwright/test';
import t from '../src/locales/en/translation.json' with { type: 'json' };

/** Click the "Edit body" button. */
export async function editPage(page: Page) {
  await page.getByTestId('editBodyButton').click();
  // The editor and its toolbar load on demand.
  await page.locator('.cm-content').first().waitFor();
}

/** Create a card from the "Page" template via the toolbar dialog. */
export async function createPage(page: Page) {
  await page.getByTestId('createNewButton').click();
  await page
    .locator('.templateCard')
    .getByText('Page', { exact: true })
    .click();
  await page.getByTestId('confirmCreateButton').click();
  await expect(
    page
      .getByRole('presentation')
      .filter({ hasText: t.createCardModal.success }),
  ).toBeVisible();
  await page.getByTestId('notificationClose').first().click();
  await expect(
    page.getByRole('heading', { level: 1, name: /^Untitled page$/ }),
  ).toBeVisible();
}

/**
 * Wait for a save toast, dismiss it, and confirm the inline editor unmounted.
 * Mirrors the Cypress `verifyContentSaved` helper.
 */
export async function dismissSaveToast(page: Page) {
  await expect(page.locator('.cm-editor')).toHaveCount(0);
  const toast = page
    .getByRole('presentation')
    .filter({ hasText: t.saveCard.success });
  await expect(toast).toBeVisible();
  await toast.getByTestId('notificationClose').click();
  await expect(toast).toHaveCount(0);
}

/**
 * Type into CodeMirror. Replaces the Cypress `{rightArrow}` / `{moveToEnd}`
 * DSL with explicit keyboard.press calls.
 *
 * @param page Playwright page
 * @param sequence Array of either strings (typed verbatim) or { press: KeyName }.
 */
export async function typeIntoCodeMirror(
  page: Page,
  sequence: Array<string | { press: string }>,
) {
  await page.locator('.cm-content').click();
  for (const step of sequence) {
    if (typeof step === 'string') {
      await page.keyboard.type(step);
    } else {
      await page.keyboard.press(step.press);
    }
  }
}

/** Keys of the cards {@link createExportCards} adds. */
export type ExportCards = {
  rootCardKey: string;
  exportStartKey: string;
  hiddenNoteKey: string;
  outsideCardKey: string;
};

/**
 * Adds these cards under the project's only card through the API. The setup
 * script's calculation hides cards titled 'Hidden note' from the tree view.
 *   Untitled page content
 *     Export start: links to Outside card, in its content and links
 *       Hidden note
 *     Outside card
 */
export async function createExportCards(baseURL: string): Promise<ExportCards> {
  const api = async (path: string, method = 'GET', body?: unknown) => {
    const res = await fetch(`${baseURL}/api/workspaces/bat${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    }
    return res.status === 204 ? null : res.json();
  };
  const create = async (parent: string, title: string, content = '') => {
    const [card] = (await api(`/cards/${parent}`, 'POST', {
      template: 'test/templates/page',
    })) as { key: string }[];
    await api(`/cards/${card.key}/fields`, 'PATCH', {
      field: 'title',
      value: title,
    });
    await api(`/cards/${card.key}/content`, 'PUT', { content });
    return card.key;
  };
  const [{ key: rootCardKey }] = (await api('/tree')) as { key: string }[];
  const outsideCardKey = await create(rootCardKey, 'Outside card');
  const exportStartKey = await create(
    rootCardKey,
    'Export start',
    `See xref:${outsideCardKey}.adoc[the outside card].`,
  );
  const hiddenNoteKey = await create(exportStartKey, 'Hidden note');
  await api(`/cards/${exportStartKey}/links`, 'POST', {
    toCard: outsideCardKey,
    linkType: 'test/linkTypes/test',
  });
  return { rootCardKey, exportStartKey, hiddenNoteKey, outsideCardKey };
}
