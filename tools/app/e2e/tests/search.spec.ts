// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Page } from '@playwright/test';
import type { SearchRequest } from '@cyberismo/model';
import { test, expect } from '../fixtures.js';
import t from '../../src/locales/en/translation.json' with { type: 'json' };

const hit = (i: number) => ({
  project: 'bat',
  key: `bat_hit${i}`,
  title: `Hit ${i}`,
  titleHighlights: [],
  cardType: 'test/cardTypes/page',
  cardTypeLabel: 'Page',
  workflowState: 'Draft',
  stateCategory: 'initial',
  matched: ['title'],
});

/** Answers searches from `total` made-up hits, and records the requests. */
async function fakeSearch(page: Page, total: number) {
  const requests: SearchRequest[] = [];
  await page.route('**/api/search', async (route) => {
    const request = route.request().postDataJSON() as SearchRequest;
    requests.push(request);
    const offset = request.offset ?? 0;
    const limit = request.limit ?? 20;
    const hits = Array.from(
      { length: Math.max(0, Math.min(limit, total - offset)) },
      (_, i) => hit(offset + i),
    );
    await route.fulfill({
      json: { hits, total, stale: false },
    });
  });
  return requests;
}

test.describe('Search', () => {
  test.beforeAll(async ({ resetProject }) => {
    await resetProject();
  });

  test('Ctrl+K, type and Enter opens the card', async ({ page }) => {
    await page.goto('/projects/bat/cards');
    // The card list forwards to the first card; a route change closes search.
    await expect(
      page.getByRole('heading', { level: 1, name: 'Untitled page content' }),
    ).toBeVisible();
    await page.keyboard.press('ControlOrMeta+k');
    const box = page.getByRole('dialog').getByLabel(t.searchCards);
    await expect(box).toBeFocused();
    await box.fill('untitled pag');
    await expect(
      page.getByRole('option', { name: /Untitled page content/ }),
    ).toBeVisible();
    await box.press('Enter');
    await expect(page).toHaveURL(/\/projects\/bat\/cards\/bat_\w+$/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('Show more loads the next page', async ({ page }) => {
    const requests = await fakeSearch(page, 120);
    await page.goto('/projects/bat/search?q=hit');
    await expect(
      page.getByText(t.search.cardCount_other.replace('{{count}}', '120')),
    ).toBeVisible();
    await expect(page.locator('[data-row]')).toHaveCount(50);
    await page.getByRole('button', { name: t.search.showMore }).click();
    await expect(page.locator('[data-row]')).toHaveCount(100);
    await expect(page).toHaveURL(/[?&]n=100/);
    expect(requests.map((r) => [r.offset, r.limit])).toEqual([
      [0, 50],
      [50, 50],
    ]);
    await page.getByRole('button', { name: t.search.showMore }).click();
    await expect(page.locator('[data-row]')).toHaveCount(120);
    await expect(
      page.getByRole('button', { name: t.search.showMore }),
    ).toHaveCount(0);
  });

  test('a filter change pushes the URL, and Back undoes it', async ({
    page,
  }) => {
    const requests = await fakeSearch(page, 3);
    await page.goto('/projects/bat/search?q=hit');
    await expect(page.locator('[data-row]')).toHaveCount(3);
    await page
      .getByRole('button', { name: t.search.cardType, exact: true })
      .click();
    await page.getByLabel('test/cardTypes/page', { exact: true }).click();
    await expect(page).toHaveURL(/[?&]type=/);
    await expect.poll(() => requests.at(-1)?.filters?.[0]?.on).toBe('cardType');
    await page.goBack();
    await expect(page).not.toHaveURL(/[?&]type=/);
    await expect(
      page.getByRole('button', { name: t.search.cardType, exact: true }),
    ).toBeVisible();
  });

  test.describe('on a phone', () => {
    test.use({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    test.skip(
      ({ browserName }) => browserName === 'firefox',
      'Firefox has no mobile emulation',
    );

    test('a filter opens as a sheet, and Done closes it', async ({ page }) => {
      await fakeSearch(page, 3);
      await page.goto('/projects/bat/search?q=hit');
      await expect(page.locator('[data-row]')).toHaveCount(3);
      const chip = page.getByRole('button', {
        name: t.search.cardType,
        exact: true,
      });
      await chip.tap();
      const sheet = page.getByRole('dialog', { name: t.search.cardType });
      await expect(sheet).toHaveAttribute('aria-modal', 'true');
      // The page behind the sheet is hidden from the accessibility tree.
      await expect(
        page.locator('button[aria-haspopup="dialog"][aria-expanded="true"]'),
      ).toHaveCount(1);
      await sheet.getByLabel('test/cardTypes/page', { exact: true }).tap();
      await expect(page).toHaveURL(/[?&]type=/);
      await page
        .getByRole('dialog')
        .getByRole('button', { name: t.search.done })
        .tap();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: /^Card type: / }),
      ).toHaveAttribute('aria-expanded', 'false');
    });
  });
});
