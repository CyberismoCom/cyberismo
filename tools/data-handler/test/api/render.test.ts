// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { RenderOptions } from '@cyberismo/model';
import type * as macros from '../../src/domain/macros/registry.js';
import type { Workspace } from '../../src/api/workspace.js';
import { CardNotFoundError } from '../../src/shared/exceptions/index.js';
import { copyDir } from '../../src/shared/utils/file-utils.js';
import { mermaidBlocksAsHtml } from '../../src/shared/utils/mermaid-renderer.js';
import { openTestWorkspace } from '../helpers/open-test-workspace.js';
import { getTestBaseDir } from '../helpers/test-utils.js';

// Macro evaluation reports a failing macro inline; a failure that escapes it
// is simulated here.
const failure = vi.hoisted(() => ({ error: undefined as Error | undefined }));
vi.mock('../../src/domain/macros/registry.js', async (importOriginal) => {
  const original = await importOriginal<typeof macros>();
  return {
    ...original,
    evaluateMacros: (...args: Parameters<typeof original.evaluateMacros>) => {
      if (failure.error) throw failure.error;
      return original.evaluateMacros(...args);
    },
  };
});

const baseDir = getTestBaseDir(import.meta.dirname, import.meta.url);
const testDir = join(baseDir, 'tmp-macros-render-tests');

let ws: Workspace;

beforeAll(async () => {
  mkdirSync(testDir, { recursive: true });
  await copyDir('test/test-data/', testDir);
  ws = await openTestWorkspace(join(testDir, 'valid/decision-records'));
});

afterAll(() => {
  rmSync(testDir, { recursive: true, force: true });
});

describe('render', () => {
  const options: RenderOptions = {
    cardKey: 'decision_5',
    context: 'localApp',
    mode: 'static',
  };
  const content = 'Before {{#report}}{}{{/report}} after';

  it('evaluates the macros of the content', async () => {
    expect(
      await ws.render.macros(
        'See {{#xref}}"cardKey": "decision_6"{{/xref}}.',
        options,
      ),
    ).toEqual({ content: 'See <<decision_6>>.', parts: {} });
  });

  it.each([
    { given: 'no fallback', fallback: undefined, after: content },
    { given: 'a fallback', fallback: '', after: '' },
  ])('gives the error text when a macro fails, $given', async (row) => {
    failure.error = new Error('boom');
    try {
      expect(
        await ws.render.macros(content, { ...options, fallback: row.fallback }),
      ).toEqual({
        content: `Macro error: boom\n\n${row.after}`,
        parts: {},
        error: 'boom',
      });
    } finally {
      failure.error = undefined;
    }
  });

  it('rewrites card xrefs for the mode', async () => {
    expect(
      await ws.render.xrefs('See xref:decision_6.adoc[Child].', 'static'),
    ).toBe('See <<decision_6,Child>>.');
  });
});

describe('render.card', () => {
  it('rewrites xrefs to other cards into links of the app', async () => {
    const { content } = await ws.render.card('decision_5', {
      content: 'See xref:decision_6.adoc[the decision].',
    });

    expect(content).toBe(
      'See link:/projects/decision/cards/decision_6[the decision].',
    );
  });

  it('makes mermaid blocks HTML passthrough only when asked', async () => {
    const content = '[mermaid]\n----\ngraph TD; A-->B\n----';

    expect((await ws.render.card('decision_5', { content })).content).toBe(
      content,
    );
    expect(
      (await ws.render.card('decision_5', { content, mermaid: 'html' }))
        .content,
    ).toBe(mermaidBlocksAsHtml(content));
    expect(mermaidBlocksAsHtml(content)).toBe(
      `++++\n<div class="mermaid-block" data-mermaid-code="${Buffer.from('graph TD; A-->B').toString('base64')}"></div>\n++++`,
    );
  });

  it('leaves xrefs in mermaid blocks as written', async () => {
    const mermaid = '[mermaid]\n----\nA["xref:decision_6.adoc[Child]"]\n----';
    const content = `${mermaid}\n\nSee xref:decision_6.adoc[Child].`;

    expect((await ws.render.card('decision_5', { content })).content).toBe(
      `${mermaid}\n\nSee link:/projects/decision/cards/decision_6[Child].`,
    );
  });

  it('refuses a card the project does not hold, also with content', async () => {
    await expect(
      ws.render.card('decision_999', { content: 'x' }),
    ).rejects.toBeInstanceOf(CardNotFoundError);
  });
});
