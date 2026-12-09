// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures.js';
import t from '../../src/locales/en/translation.json' with { type: 'json' };

// The mock roster: Carol reads, Bob edits; without a user the app is an admin.
type User = 'carol' | 'bob' | 'admin';

// As scripts/setup-e2e.js creates it.
const PROJECT_NAME = 'Basic Acceptance Test';

test.describe.configure({ mode: 'serial' });

/**
 * Opens the project's first card as `user`, once the project list, which
 * says what the user may do, has loaded.
 * @returns The project's prefix.
 */
async function openProject(page: Page, baseURL: string, user: User) {
  if (user !== 'admin') {
    await page
      .context()
      .addCookies([{ name: 'mock-user', value: user, url: baseURL }]);
  }
  await page.goto('/');
  await expect(page).toHaveURL(/\/workspaces\/[^/]+\/cards\//);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  // The project switcher names the project, rather than its prefix, from
  // the list.
  await expect(
    page.getByRole('button', { name: PROJECT_NAME, exact: true }),
  ).toBeVisible();
  return page.url().split('/workspaces/')[1].split('/')[0];
}

// Moves within the app, so the project list it has loaded stays.
async function navigate(page: Page, path: string) {
  await page.evaluate((to) => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
  await expect(page).toHaveURL(new RegExp(`${path}$`));
}

// The keys file is written by the global setup.
function templateCard(prefix: string) {
  const { localTemplateCardKey } = JSON.parse(
    readFileSync(
      join(import.meta.dirname, '..', 'assets', 'e2e-keys.json'),
      'utf8',
    ),
  ) as { localTemplateCardKey: string };
  return `/workspaces/${prefix}/configuration/${prefix}/cards/${localTemplateCardKey}`;
}

test.beforeAll(async ({ resetProject }) => {
  await resetProject();
});

test('a reader is offered no writes', async ({ page, baseURL }) => {
  await openProject(page, baseURL, 'carol');

  await expect(page.getByTestId('createNewButton')).toHaveCount(0);
  await expect(page.getByTestId('editBodyButton')).toHaveCount(0);
  await expect(page.getByTestId('contextMenuButton')).toHaveCount(0);
});

test('an editor edits cards but not the configuration', async ({
  page,
  baseURL,
}) => {
  const prefix = await openProject(page, baseURL, 'bob');

  await expect(page.getByTestId('createNewButton')).toBeVisible();
  await expect(page.getByTestId('editBodyButton')).toBeVisible();
  await page.getByTestId('contextMenuButton').click();
  await expect(page.getByTestId('deleteCardButton')).toBeVisible();
  await page.keyboard.press('Escape');

  await navigate(page, `/workspaces/${prefix}/configuration/skills`);
  // Only the skills overview has it, so the checks below are made there.
  await expect(
    page.getByRole('heading', { level: 1, name: t.resources.skills }),
  ).toBeVisible();
  await expect(page.getByTestId('createNewButton')).toHaveCount(0);
  await expect(
    page.getByRole('button', {
      name: t.overview.createNew.replace(
        '{{resourceType}}',
        t.newResourceModal.skills.name,
      ),
    }),
  ).toHaveCount(0);

  // A template card is part of the configuration.
  await navigate(page, templateCard(prefix));
  // Only the template card editor has it, so the checks below are not made
  // on the page being left.
  await expect(page.getByTestId('previewTab')).toBeVisible();
  await expect(page.getByTestId('metadataView')).toBeVisible();
  await expect(page.getByTestId('contentSaveButton')).toHaveCount(0);
  await expect(page.getByTestId('fieldSaveButton')).toHaveCount(0);
  await expect(page.getByTestId('cardSidebar')).toHaveCount(0);
  await expect(page.getByTestId('contextMenuButton')).toHaveCount(0);
});

test('an admin edits a template card', async ({ page, baseURL }) => {
  const prefix = await openProject(page, baseURL, 'admin');

  await navigate(page, templateCard(prefix));
  await expect(page.getByTestId('contentSaveButton')).toBeVisible();
  await expect(page.getByTestId('cardSidebar')).toBeVisible();
  await page.getByTestId('contextMenuButton').click();
  await expect(page.getByTestId('deleteCardButton')).toBeVisible();
  await expect(
    page.getByRole('menuitem', { name: t.addAttachment }),
  ).toBeVisible();
});
