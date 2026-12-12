// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simpleGit } from 'simple-git';
import { GitSourceLayer } from '../../../src/infra/modules/source-git.js';
import { FileSourceLayer } from '../../../src/infra/modules/source-file.js';

/** Create a simpleGit instance with a test identity so tests work without global git config. */
function testGit(dir: string) {
  return simpleGit(dir, {
    config: ['user.name=Test', 'user.email=test@test.com'],
  });
}

async function layoutModule(
  root: string,
  cfg: object,
  seals: Array<[string, string]>,
) {
  const local = join(root, '.cards', 'local');
  await mkdir(join(local, 'migrations'), { recursive: true });
  await writeFile(join(local, 'cardsConfig.json'), JSON.stringify(cfg));
  for (const [f, t] of seals)
    await writeFile(
      join(local, 'migrations', `migrationLog_${f}_${t}.jsonl`),
      '',
    );
}

describe('SourceLayer.readMetadata', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'meta-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('git: returns config + seals from a tag without a full checkout', async () => {
    const repo = join(dir, 'repo');
    await layoutModule(
      repo,
      {
        cardKeyPrefix: 'aaa',
        name: 'aaa',
        version: '1.0.0',
        modules: [{ name: 'bbb', location: 'x/bbb', version: '^1.0.0' }],
      },
      [['0.9.0', '1.0.0']],
    );
    const git = testGit(repo);
    await git.init().add('.').commit('init');
    await git.addTag('v1.0.0');

    const layer = new GitSourceLayer();
    const out = await layer.readMetadata(
      { location: repo },
      '1.0.0' as never,
      repo,
    );
    expect(out.config.modules?.[0].name).toBe('bbb');
    expect(out.seals.map((s) => s.fileName)).toContain(
      'migrationLog_0.9.0_1.0.0.jsonl',
    );
    await layer.dispose();
  });

  it('git: a missing tag is an invalid request, not a clone failure', async () => {
    const repo = join(dir, 'repo-notag');
    await layoutModule(repo, { cardKeyPrefix: 'aaa', modules: [] }, []);
    const git = testGit(repo);
    await git.init().add('.').commit('init');

    const layer = new GitSourceLayer();
    await expect(
      layer.readMetadata({ location: repo }, '9.9.9' as never, repo),
    ).rejects.toThrow('Cannot read the module configuration');
    await expect(
      layer.readMetadata(
        { location: join(dir, 'nowhere') },
        '1.0.0' as never,
        join(dir, 'nowhere'),
      ),
    ).rejects.not.toThrow('Cannot read the module configuration');
    await layer.dispose();
  });

  it('file: reads config + seals from the source dir', async () => {
    const src = join(dir, 'src');
    await layoutModule(
      src,
      { cardKeyPrefix: 'aaa', name: 'aaa', modules: [] },
      [['1.0.0', '1.1.0']],
    );
    const out = await new FileSourceLayer().readMetadata({
      location: `file:${src}`,
    });
    expect(out.seals).toHaveLength(1);
  });

  it('git: null version reads config + seals from HEAD', async () => {
    const repo = join(dir, 'repo-null');
    await layoutModule(
      repo,
      { cardKeyPrefix: 'zzz', name: 'zzz', modules: [] },
      [['1.0.0', '2.0.0']],
    );
    const git = testGit(repo);
    await git.init().add('.').commit('init');

    const layer = new GitSourceLayer();
    const out = await layer.readMetadata({ location: repo }, null, repo);
    expect(out.config.cardKeyPrefix).toBe('zzz');
    expect(out.seals.map((s) => s.fileName)).toContain(
      'migrationLog_1.0.0_2.0.0.jsonl',
    );
    await layer.dispose();
  });

  it('file: null version reads config + seals from the source dir', async () => {
    const src = join(dir, 'src-null');
    await layoutModule(
      src,
      { cardKeyPrefix: 'bbb', name: 'bbb', modules: [] },
      [['2.0.0', '2.1.0']],
    );
    const out = await new FileSourceLayer().readMetadata({
      location: `file:${src}`,
    });
    expect(out.config.cardKeyPrefix).toBe('bbb');
    expect(out.seals).toHaveLength(1);
  });
});
