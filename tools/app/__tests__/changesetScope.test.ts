// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it } from 'vitest';
import {
  cardKeyOfPage,
  pageOfPath,
  pathInScope,
  scopeBasePath,
  scopedPath,
  scopeFromPath,
} from '@/lib/changesetScope';
import {
  changeSetApiPaths,
  changeSetOfKey,
  isChangeSetListKey,
  isChangeSetSummaryKey,
  projectApiPaths,
} from '@/lib/swr';

describe('scopeFromPath', () => {
  it('reads the project of a project URL', () => {
    expect(scopeFromPath('/projects/dec/cards/dec_1')).toEqual({
      projectPrefix: 'dec',
    });
  });

  it('reads the changeset of a changeset URL', () => {
    expect(scopeFromPath('/projects/dec/changesets/ab12cd34/cards')).toEqual({
      projectPrefix: 'dec',
      changeSetId: 'ab12cd34',
    });
  });

  it('is undefined outside every project', () => {
    expect(scopeFromPath('/cards/dec_1')).toBeUndefined();
  });
});

describe('pathInScope', () => {
  it('keeps the page when the scope changes', () => {
    expect(
      pathInScope('/projects/dec/cards/dec_1', {
        projectPrefix: 'dec',
        changeSetId: 'ab12cd34',
      }),
    ).toBe('/projects/dec/changesets/ab12cd34/cards/dec_1');
    expect(
      pathInScope('/projects/dec/changesets/ab12cd34/configuration/general', {
        projectPrefix: 'dec',
      }),
    ).toBe('/projects/dec/configuration/general');
  });

  it('takes a page that only a changeset has to the cards of the project', () => {
    expect(
      pathInScope('/projects/dec/changesets/ab12cd34/review', {
        projectPrefix: 'dec',
      }),
    ).toBe('/projects/dec/cards');
  });

  it('goes to the cards from the root of a scope', () => {
    expect(pageOfPath('/projects/dec')).toBe('/cards');
    expect(pageOfPath('/projects/dec/changesets/ab12cd34/')).toBe('/cards');
  });
});

describe('cardKeyOfPage', () => {
  it('finds the card of a card page only', () => {
    expect(cardKeyOfPage('/cards/dec_1')).toBe('dec_1');
    expect(cardKeyOfPage('/cards')).toBeUndefined();
    expect(cardKeyOfPage('/configuration/general')).toBeUndefined();
  });
});

describe('scopeBasePath', () => {
  it('encodes the parts of the path', () => {
    expect(scopeBasePath({ projectPrefix: 'a b', changeSetId: 'x/y' })).toBe(
      '/projects/a%20b/changesets/x%2Fy',
    );
  });
});

describe('API paths in a changeset', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('reads and writes through the changeset mount when the URL is in one', () => {
    window.history.replaceState(
      null,
      '',
      '/projects/dec/changesets/ab12cd34/cards/dec_1',
    );
    expect(projectApiPaths().card('dec_1')).toBe(
      '/api/projects/dec/changesets/ab12cd34/cards/dec_1',
    );
    expect(projectApiPaths('dec').tree()).toBe(
      '/api/projects/dec/changesets/ab12cd34/tree',
    );
  });

  it('keeps the project when asked for it, or for another project', () => {
    window.history.replaceState(null, '', '/projects/dec/changesets/ab12cd34');
    expect(projectApiPaths('dec', null).tree()).toBe('/api/projects/dec/tree');
    expect(projectApiPaths('other').tree()).toBe('/api/projects/other/tree');
  });

  it('reads another changeset when asked for it', () => {
    window.history.replaceState(null, '', '/projects/dec/cards');
    expect(projectApiPaths('dec', 'zz99zz99').events()).toBe(
      '/api/projects/dec/changesets/zz99zz99/events',
    );
  });

  it('manages changesets at the project, also from inside one', () => {
    window.history.replaceState(null, '', '/projects/dec/changesets/ab12cd34');
    const paths = changeSetApiPaths();
    expect(paths.list()).toBe('/api/projects/dec/changesets');
    expect(paths.list(true)).toBe(
      '/api/projects/dec/changesets?includeClosed=true',
    );
    expect(paths.active()).toBe('/api/projects/dec/changesets/active');
    expect(paths.changes('ab12cd34')).toBe(
      '/api/projects/dec/changesets/ab12cd34/changes',
    );
    expect(paths.change('ab12cd34', 'dec_1')).toBe(
      '/api/projects/dec/changesets/ab12cd34/changes/dec_1',
    );
    expect(paths.reviewed('ab12cd34', 'dec_1')).toBe(
      '/api/projects/dec/changesets/ab12cd34/changes/dec_1/reviewed',
    );
    expect(paths.cancelUpdate('ab12cd34')).toBe(
      '/api/projects/dec/changesets/ab12cd34/update/cancel',
    );
    expect(paths.mergeCheck('ab12cd34')).toBe(
      '/api/projects/dec/changesets/ab12cd34/merge-check',
    );
  });

  it('tells the keys of a changeset itself from the routes served in it', () => {
    const one = '/api/projects/dec/changesets/ab12cd34';
    expect(isChangeSetSummaryKey(one, 'dec', 'ab12cd34')).toBe(true);
    expect(isChangeSetSummaryKey(`${one}/changes`, 'dec', 'ab12cd34')).toBe(
      true,
    );
    expect(
      isChangeSetSummaryKey(`${one}/changes/dec_1`, 'dec', 'ab12cd34'),
    ).toBe(true);
    expect(isChangeSetSummaryKey(`${one}/merge-check`, 'dec', 'ab12cd34')).toBe(
      true,
    );
    expect(isChangeSetSummaryKey(`${one}/cards/dec_1`, 'dec', 'ab12cd34')).toBe(
      false,
    );
    expect(isChangeSetSummaryKey(`${one}/tree`, 'dec', 'ab12cd34')).toBe(false);
    expect(isChangeSetListKey('/api/projects/dec/changesets', 'dec')).toBe(
      true,
    );
    expect(
      isChangeSetListKey(
        '/api/projects/dec/changesets?includeClosed=true',
        'dec',
      ),
    ).toBe(true);
    expect(isChangeSetListKey(one, 'dec')).toBe(false);
  });
});

describe('scopedPath', () => {
  const base = '/projects/dec/changesets/ab12cd34';

  it('puts a page of the app under its scope', () => {
    expect(scopedPath(base, '/cards/dec_1')).toBe(`${base}/cards/dec_1`);
    expect(scopedPath(base, '/configuration?modules=x')).toBe(
      `${base}/configuration?modules=x`,
    );
  });

  it('leaves other paths, and every path outside a scope, as they are', () => {
    expect(scopedPath(base, '/projects/dec/cards/dec_1')).toBe(
      '/projects/dec/cards/dec_1',
    );
    expect(scopedPath(base, '/api/projects/dec/tree')).toBe(
      '/api/projects/dec/tree',
    );
    expect(scopedPath(base, 'cards/dec_1')).toBe('cards/dec_1');
    expect(scopedPath('', '/cards/dec_1')).toBe('/cards/dec_1');
  });
});

describe('changeSetOfKey', () => {
  it('reads the changeset of a key and the rest after its id', () => {
    expect(
      changeSetOfKey('/api/projects/dec/changesets/ab12cd34/merge-check'),
    ).toEqual({ projectPrefix: 'dec', id: 'ab12cd34', rest: 'merge-check' });
    expect(changeSetOfKey('/api/projects/dec/changesets/ab12cd34')).toEqual({
      projectPrefix: 'dec',
      id: 'ab12cd34',
      rest: '',
    });
  });

  it('is undefined for the list, the active one and other keys', () => {
    expect(changeSetOfKey('/api/projects/dec/changesets')).toBeUndefined();
    expect(
      changeSetOfKey('/api/projects/dec/changesets?includeClosed=true'),
    ).toBeUndefined();
    expect(
      changeSetOfKey('/api/projects/dec/changesets/active'),
    ).toBeUndefined();
    expect(changeSetOfKey('/api/projects/dec/cards/dec_1')).toBeUndefined();
    expect(changeSetOfKey(['/api/projects/dec/changesets/x'])).toBeUndefined();
  });
});
