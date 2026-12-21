// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SCHEMA_VERSION } from '@cyberismo/migrations';

import { projectInfoAt } from '../../../src/api/directory/project-info.js';
import { buildProject } from '../../helpers/project-builder.js';

it("gives the prefix, name, schema version and modules of a project's configuration", async () => {
  const project = await buildProject({
    prefix: 'info',
    name: 'Info',
    modules: [{ prefix: 'base' }],
  });
  try {
    // Without what opening the project needs.
    rmSync(join(project.path, 'cardRoot'), { recursive: true, force: true });
    expect(projectInfoAt(project.path)).toEqual({
      prefix: 'info',
      name: 'Info',
      schemaVersion: SCHEMA_VERSION,
      modules: [{ name: 'base', location: 'file:../base', version: undefined }],
    });
  } finally {
    await project.cleanup();
  }
});

it('throws for a folder without a configuration', () => {
  expect(() => projectInfoAt('/nonexistent-project')).toThrow();
});
