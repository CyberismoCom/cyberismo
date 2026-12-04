// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import { Cards } from '../../../src/api/cards.js';
import { Changes } from '../../../src/api/changes.js';
import { RECORDED } from '../../../src/api/changesets/recorded.js';
import { Clean } from '../../../src/api/clean.js';
import { PrefixRename } from '../../../src/api/directory/rename-project.js';
import { Export } from '../../../src/api/export.js';
import { Modules } from '../../../src/api/modules.js';
import { Queries } from '../../../src/api/queries.js';
import { Render } from '../../../src/api/render.js';
import { Resources } from '../../../src/api/resources.js';
import { Hubs, Settings } from '../../../src/api/settings.js';
import { Versions } from '../../../src/api/versions.js';
import { BLOCKED } from '../../../src/infra/changesets/blocked.js';
import { WRITE } from '../../../src/infra/tx/rw-lock.js';
import { methodTags } from '../../../src/shared/utils/method-tags.js';
import { Fetch } from '../../../src/state/checkout/hub-store.js';

// Every class whose methods write to a checkout, or might come to.
const CLASSES: Record<string, { prototype: object }> = {
  Cards,
  Changes,
  Resources,
  Settings,
  Hubs,
  Clean,
  Versions,
  Modules,
  PrefixRename,
  Fetch,
  Queries,
  Export,
  Render,
};

// Writes that are neither recorded nor refused themselves, with the method
// that records or refuses them instead.
const PASS_THROUGH: Record<string, { by: string; tag: symbol }> = {
  // Its change is recorded once, as the changes.apply it makes.
  'Resources.remove': { by: 'Changes.apply', tag: RECORDED },
  'Versions.tag': { by: 'Versions.publish', tag: BLOCKED },
  'Versions.bumpVersion': { by: 'Versions.bump', tag: BLOCKED },
  'Modules.applyInstall': { by: 'Modules.install', tag: BLOCKED },
  'Modules.applyUpdate': { by: 'Modules.update', tag: BLOCKED },
  'Modules.removeDeclared': { by: 'Modules.remove', tag: BLOCKED },
};

// What a changeset refuses.
const REFUSED = [
  'Modules.install',
  'Modules.update',
  'Modules.remove',
  'Modules.fetchHubs',
  'Hubs.add',
  'Hubs.remove',
  'Settings.setGitRemoteUrl',
  'Versions.bump',
  'Versions.publish',
  'PrefixRename.rename',
  'Fetch.pruneUnconfiguredHubs',
];

// The tags of every method of the classes, by `Class.method`.
function methods(): Map<string, ReadonlySet<symbol>> {
  const found = new Map<string, ReadonlySet<symbol>>();
  for (const [className, { prototype }] of Object.entries(CLASSES)) {
    for (const name of Object.getOwnPropertyNames(prototype)) {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
      if (name === 'constructor' || typeof descriptor?.value !== 'function') {
        continue;
      }
      found.set(`${className}.${name}`, methodTags(descriptor.value));
    }
  }
  return found;
}

describe('changeset inventory of write methods', () => {
  const all = methods();
  const tagged = (tag: symbol) =>
    [...all].filter(([, tags]) => tags.has(tag)).map(([name]) => name);

  it('records or refuses every write, or names who does', () => {
    const unclassified = tagged(WRITE).filter((name) => {
      const tags = all.get(name)!;
      return !tags.has(RECORDED) && !tags.has(BLOCKED) && !PASS_THROUGH[name];
    });
    expect(unclassified).toEqual([]);
  });

  it.each(Object.entries(PASS_THROUGH))(
    'leaves %s to the method that records or refuses it',
    (name, { by, tag }) => {
      expect(all.get(name)?.has(WRITE), name).toBe(true);
      expect(all.get(by)?.has(tag), by).toBe(true);
    },
  );

  it('refuses exactly the operations that cannot run in a changeset', () => {
    expect(tagged(BLOCKED).toSorted()).toEqual(REFUSED.toSorted());
  });

  it('records only writes', () => {
    const recorded = tagged(RECORDED);
    expect(recorded.length).toBeGreaterThan(0);
    for (const name of recorded) {
      expect(all.get(name)!.has(WRITE), name).toBe(true);
    }
  });

  it('finds no writes in the read-only classes', () => {
    const writes = tagged(WRITE).filter((name) =>
      /^(Queries|Export|Render)\./.test(name),
    );
    expect(writes).toEqual([]);
  });
});
