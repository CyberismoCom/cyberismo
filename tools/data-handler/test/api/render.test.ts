// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { CardViewField, RenderOptions } from '@cyberismo/model';
import type * as macros from '../../src/domain/macros/registry.js';
import type { Workspace } from '../../src/api/workspace.js';
import { LogicInternalError } from '../../src/infra/logic/logic-backend.js';
import { CardNotFoundError } from '../../src/shared/exceptions/index.js';
import { copyDir } from '../../src/shared/utils/file-utils.js';
import { mermaidBlocksAsHtml } from '../../src/shared/utils/mermaid-renderer.js';
import { type BuiltProject, buildProject } from '../helpers/project-builder.js';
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

// Rewrites a JSON file of the project with the key set to the value.
function setKey(file: string, key: string, value: string) {
  writeFileSync(
    file,
    JSON.stringify({
      ...JSON.parse(readFileSync(file, 'utf-8')),
      [key]: value,
    }),
  );
}

function setCardType(project: BuiltProject, cardKey: string, name: string) {
  setKey(
    join(project.path, 'cardRoot', cardKey, 'index.json'),
    'cardType',
    name,
  );
}

function setWorkflow(project: BuiltProject, name: string) {
  setKey(
    join(project.path, '.cards', 'local', 'cardTypes', 'page.json'),
    'workflow',
    name,
  );
}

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
    ).toEqual({ content: 'See <<decision_6,Child>>.', warnings: [] });
  });

  it('returns the xrefs it cannot resolve as warnings', async () => {
    expect(
      await ws.render.xrefs('See xref:decision_gone.adoc[Gone].', 'static'),
    ).toEqual({
      content: 'See xref:decision_gone.adoc[Gone].',
      warnings: [expect.objectContaining({ code: 'xref-unresolved' })],
    });
  });
});

describe('cards.view', () => {
  it('gives the card query result with the card and its rendered content', async () => {
    const view = await ws.cards.view('decision_5');

    expect(view).toMatchObject({
      key: 'decision_5',
      title: 'Decision Records',
      workflowState: 'Created',
      parent: 'root',
      children: ['decision_6'],
      attachments: [expect.objectContaining({ fileName: 'games.jpg' })],
    });
    expect(view.rawContent).toContain('{{#createCards}}');
    // The macros are evaluated.
    expect(view.renderedContent).not.toContain('{{#createCards}}');
    // An interactive macro becomes a part reference and a part.
    expect(view.renderedContent).toContain('cyberismo-part::');
    expect(Object.values(view.renderedParts ?? {})).toContainEqual(
      expect.objectContaining({ kind: 'macro', macro: 'createCards' }),
    );
    expect(view).not.toHaveProperty('renderError');
    expect(view).not.toHaveProperty('renderWarnings');
  });

  it('gives the warnings of rendering the content', async () => {
    const project = await buildProject({
      cards: [{ title: 'Linking', content: 'See xref:test_gone.adoc[Gone].' }],
    });
    try {
      const linking = await openTestWorkspace(project.path);

      const view = await linking.cards.view(project.keys[0]);

      expect(view.renderWarnings).toEqual([
        expect.objectContaining({
          code: 'xref-unresolved',
          details: { cardKey: 'test_gone' },
        }),
      ]);
    } finally {
      await project.cleanup();
    }
  });

  it("lists the transitions from the card's state, with their categories", async () => {
    expect((await ws.cards.view('decision_5')).transitions).toEqual([
      { name: 'Approve', toState: 'Approved', toStateCategory: 'closed' },
    ]);
    // 'Reject' and 'Deprecate' are made from any state.
    expect(
      (await ws.cards.view('decision_6')).transitions.map(
        (transition) => transition.name,
      ),
    ).toEqual(['Reject', 'Reopen', 'Deprecate']);
  });

  it('leaves the content out when asked', async () => {
    const view = await ws.cards.view('decision_5', { content: false });

    expect(view).not.toHaveProperty('rawContent');
    expect(view).not.toHaveProperty('renderedContent');
    expect(view.transitions).toHaveLength(1);
  });

  it('refuses a card the project does not hold', async () => {
    await expect(ws.cards.view('decision_999')).rejects.toBeInstanceOf(
      CardNotFoundError,
    );
  });

  it('shows the error of content whose macros fail', async () => {
    failure.error = new Error('boom');
    try {
      expect(await ws.cards.view('decision_5')).toMatchObject({
        renderError: 'boom',
        renderedContent: expect.stringMatching(/^Macro error: boom/),
      });
    } finally {
      failure.error = undefined;
    }
  });

  it.each([
    ['a card type the project lacks', 'cardType', 'test/cardTypes/gone'],
    ['a workflow the project lacks', 'workflow', 'test/workflows/gone'],
    ['an empty card type name', 'cardType', ''],
    ['an empty workflow name', 'workflow', ''],
    ['a malformed card type name', 'cardType', 'a/b'],
    ['a malformed workflow name', 'workflow', 'a/b'],
    ['a card type name of another type', 'cardType', 'test/workflows/page'],
    ['a workflow name of another type', 'workflow', 'test/cardTypes/page'],
  ] as const)(
    'gives no transitions for a card with %s',
    async (_, key, name) => {
      const project = await buildProject({ cards: [{ title: 'Lost' }] });
      try {
        if (key === 'cardType') {
          setCardType(project, project.keys[0], name);
        } else {
          setWorkflow(project, name);
        }
        const lost = await openTestWorkspace(project.path);

        const view = await lost.cards.view(project.keys[0]);

        expect(view.transitions).toEqual([]);
        expect(view.key).toBe(project.keys[0]);
      } finally {
        await project.cleanup();
      }
    },
  );

  it('gives no transitions for a card with no state, as a template card has', async () => {
    const project = await buildProject({
      templates: [{ name: 'tpl', cards: [{ title: 'T', workflowState: '' }] }],
    });
    try {
      const [key] = Object.values(project.templateKeys)[0];
      const templates = await openTestWorkspace(project.path);

      expect((await templates.cards.view(key)).transitions).toEqual([]);
      expect((await templates.cards.views([key]))[key].transitions).toEqual([]);
    } finally {
      await project.cleanup();
    }
  });

  it('gives the other views of a batch when one card has a malformed card type', async () => {
    const project = await buildProject({
      cards: [{ title: 'Lost' }, { title: 'Kept' }],
    });
    try {
      const [lost, kept] = project.keys;
      setCardType(project, lost, 'a/b');
      const batch = await openTestWorkspace(project.path);

      const views = await batch.cards.views([lost, kept]);

      expect(views[lost].transitions).toEqual([]);
      expect(views[kept].transitions).not.toEqual([]);
    } finally {
      await project.cleanup();
    }
  });

  it('fails as internal on an error the query language reports', async () => {
    const project = await buildProject({
      cards: [{ title: 'Ordered' }],
      calculations: { order: 'orderBy("title").' },
    });
    try {
      const ordered = await openTestWorkspace(project.path);

      await expect(ordered.cards.view(project.keys[0])).rejects.toThrow(
        expect.objectContaining({
          name: 'LogicInternalError',
          message: expect.stringContaining('Ordering direction missing'),
        }),
      );
      await expect(
        ordered.cards.views([project.keys[0]]),
      ).rejects.toBeInstanceOf(LogicInternalError);
    } finally {
      await project.cleanup();
    }
  });

  it('flags a transition a policy denies, with the reason', async () => {
    const project = await buildProject({
      cards: [{ title: 'Locked' }],
      calculations: {
        guard:
          'transitionDenied(C, "To Closed", "no closing") :- field(C, "title", "Locked").',
      },
    });
    try {
      const locked = await openTestWorkspace(project.path);
      const { transitions } = await locked.cards.view(project.keys[0]);

      expect(transitions).toContainEqual(
        expect.objectContaining({ name: 'To Closed', denied: 'no closing' }),
      );
      expect(
        transitions.filter((transition) => transition.name !== 'To Closed'),
      ).not.toContainEqual(
        expect.objectContaining({ denied: expect.anything() }),
      );
    } finally {
      await project.cleanup();
    }
  });

  it('gives the views of many cards from one query, leaving unknown keys out', async () => {
    const views = await ws.cards.views(['decision_5', 'decision_6', 'bogus_1']);

    expect(Object.keys(views).sort()).toEqual(['decision_5', 'decision_6']);
    expect(views.decision_5).toMatchObject({
      key: 'decision_5',
      parent: 'root',
      transitions: [{ name: 'Approve' }],
    });
    expect(views.decision_5).not.toHaveProperty('rawContent');
    expect(await ws.cards.views([])).toEqual({});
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

  it('returns a warning for an xref it cannot resolve, and prints nothing', async () => {
    const consoleWarn = vi.spyOn(console, 'warn');
    try {
      const { content, warnings } = await ws.render.card('decision_5', {
        content: 'See xref:decision_404.adoc[Gone].',
      });

      expect(content).toBe('See xref:decision_404.adoc[Gone].');
      expect(warnings).toEqual([
        expect.objectContaining({
          code: 'xref-unresolved',
          details: { cardKey: 'decision_404' },
        }),
      ]);
      expect(consoleWarn).not.toHaveBeenCalled();
    } finally {
      consoleWarn.mockRestore();
    }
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

describe('cards.view fields', () => {
  let project: BuiltProject;
  let fields: CardViewField[];

  beforeAll(async () => {
    project = await buildProject({
      fieldTypes: ['size', 'score', 'bonus', 'note', 'extra'].map((name) => ({
        name,
        dataType: 'integer',
      })),
      cardTypes: [
        {
          name: 'page',
          customFields: [
            { name: 'size' },
            { name: 'score', isCalculated: true },
            { name: 'bonus', isCalculated: true, enableOverride: true },
            { name: 'note' },
            { name: 'extra', isCalculated: true, enableOverride: true },
          ],
        },
      ],
      cards: [{ title: 'Guarded' }],
      calculations: {
        guard: [
          'editingFieldDenied(C, "test/fieldTypes/note", "no notes") :- field(C, "title", "Guarded").',
          'editingFieldDenied(C, "test/fieldTypes/extra", "no extra") :- field(C, "title", "Guarded").',
        ].join('\n'),
      },
    });
    const guarded = await openTestWorkspace(project.path);
    ({ fields } = await guarded.cards.view(project.keys[0]));
  });

  afterAll(async () => {
    await project?.cleanup();
  });

  it.each([
    ['a plain field', 'size', true],
    ['a calculated field', 'score', false],
    ['an overridable calculated field', 'bonus', true],
    ['a field a policy denies', 'note', false],
    ['an overridable calculated field a policy denies', 'extra', false],
  ])('%s: editable %s', (_, name, editable) => {
    expect(
      fields.find((field) => field.key === `test/fieldTypes/${name}`),
    ).toMatchObject({ isEditable: editable });
  });
});
