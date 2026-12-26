// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  expect,
  afterAll,
  describe,
  it,
  beforeAll,
  onTestFinished,
} from 'vitest';

import { rmSync } from 'node:fs';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, sep, win32 } from 'node:path';

import { logToStream } from '@cyberismo/node-common/log';

import {
  childPath,
  copyDir,
  deleteDir,
  deleteFile,
  getFilesSync,
  pathExists,
  resolveTilde,
  stripExtension,
} from '../../../src/shared/utils/file-utils.js';
import { canSymlink } from '../../helpers/symlink-repo.js';

describe('file utils', () => {
  const baseDir = import.meta.dirname;
  const testDir = join(baseDir, 'tmp-file-utils-tests');

  beforeAll(async () => {
    await mkdir(testDir, { recursive: true });
    await copyDir('test/test-data/', testDir);
  });

  afterAll(async () => {
    await deleteDir(testDir);
  });
  it('copyDir (success)', async () => {
    const destination = join(testDir, 'this-temp');
    afterAll(() => {
      rmSync(destination, { recursive: true, force: true });
    });
    await mkdir(destination, { recursive: true });
    await copyDir('test/test-data/valid/minimal', destination);
    await expect(access(destination)).resolves.toBeUndefined();
  });
  it('copyDir with hierarchy (success)', async () => {
    const destination = join(testDir, 'some/hierarchy/that/is/rather/deep');
    afterAll(() => {
      rmSync(destination, { recursive: true, force: true });
    });
    await copyDir('test/test-data/valid/minimal/', destination);
    await expect(access(destination)).resolves.toBeUndefined();
  });
  it('copyDir copies nested files and empty folders', async () => {
    const root = await mkdtemp(join(tmpdir(), 'copydir-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const source = join(root, 'source');
    await mkdir(join(source, 'a', 'b'), { recursive: true });
    await mkdir(join(source, 'empty'));
    await writeFile(join(source, 'top.txt'), 'top');
    await writeFile(join(source, 'a', 'b', 'deep.txt'), 'deep');

    await copyDir(source, join(root, 'dest'));

    expect(await readFile(join(root, 'dest', 'top.txt'), 'utf8')).toBe('top');
    expect(
      await readFile(join(root, 'dest', 'a', 'b', 'deep.txt'), 'utf8'),
    ).toBe('deep');
    await expect(access(join(root, 'dest', 'empty'))).resolves.toBeUndefined();
  });
  it.skipIf(!canSymlink)(
    'copyDir rejects a symlink before copying anything',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'copydir-'));
      onTestFinished(() => rmSync(root, { recursive: true, force: true }));
      const source = join(root, 'source');
      await mkdir(join(source, 'nested'), { recursive: true });
      await writeFile(join(source, 'a.txt'), 'a');
      await writeFile(join(root, 'secret.txt'), 'outside');
      await symlink(join(root, 'secret.txt'), join(source, 'nested', 'link'));
      const destination = join(root, 'dest');
      await mkdir(destination);

      await expect(copyDir(source, destination)).rejects.toThrow(
        `Cannot copy '${join(source, 'nested', 'link')}': it is a symbolic link`,
      );
      expect(await readdir(destination)).toEqual([]);
    },
  );
  it('deleteDir (success)', async () => {
    const targetDir = join(testDir, 'this-temp');
    await mkdir(targetDir, { recursive: true });
    await deleteDir(targetDir);
    await expect(access(targetDir)).rejects.toThrow(
      `ENOENT: no such file or directory,`,
    );
  });
  it('deleteFile (success)', async () => {
    const target = 'testfile.txt';

    beforeAll(() => {
      rmSync(target);
    });

    await writeFile(target, 'data');
    const success = await deleteFile(target);
    expect(success).toBe(true);
    await expect(access(target)).rejects.toThrow();
  });
  it('deleteFile - file missing', async () => {
    const target = '';
    const success = await deleteFile(target);
    expect(success).toBe(false);
  });
  it('deleteFile logs why it could not delete', async () => {
    const lines: string[] = [];
    logToStream({ stream: { write: (line) => lines.push(line) } });
    onTestFinished(() => logToStream({ stream: { write: () => {} } }));
    const target = join(testDir, 'no-such-file.txt');

    expect(await deleteFile(target)).toBe(false);

    expect(lines.map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({
        module: 'fileUtils',
        msg: `Cannot delete file '${target}'`,
        err: expect.objectContaining({ code: 'ENOENT' }),
      }),
    ]);
  });
  it('getFilesSync (success)', () => {
    const files = getFilesSync('test/test-data/valid/minimal');
    expect(files.length).toBeGreaterThan(0);
  });
  it('getFilesSync - wrong path', () => {
    const files = getFilesSync('test/test-data/valid/non-existing');
    expect(files.length).toBe(0);
  });
  it('pathExists (success)', () => {
    const path = '/';
    expect(pathExists(path)).toBe(true);
  });
  it('pathExists - not found', () => {
    const path = '/i-do-not-exist';
    const retVal = pathExists(path);
    expect(retVal).toBe(false);
  });
  it('resolveTilde - no tilde in path', () => {
    const path = '/tmp/test';
    const retVal = resolveTilde(path);
    expect(retVal).toBe(path);
  });
  it('resolveTilde - tilde in filename', () => {
    const path = '~tmp/test';
    const retVal = resolveTilde(path);
    expect(retVal).toBe(path);
  });
  it('resolveTilde - tilde in path', () => {
    const path = '~/tmp/test';
    const retVal = resolveTilde(path);
    expect(retVal).not.toBe(path);
  });
  it('resolveTilde - only tilde', () => {
    const path = '~';
    const retVal = resolveTilde(path);
    expect(retVal).not.toBe(path);
  });
  it('stripExtension, - various filenames', () => {
    const filenamesWithExtensions: Map<string, string> = new Map([
      ['myTemplate.json', 'myTemplate'],
      ['myFile.withStrangeExtension', 'myFile'],
      ['myFile.with.multiple.dots', 'myFile.with.multiple'],
      ['myFile.with.trailing.dot.', 'myFile.with.trailing.dot'],
      [`templates${sep}myTemplate.json`, `templates${sep}myTemplate`],
      [
        `~${sep}templates${sep}myTemplate.json`,
        `~${sep}templates${sep}myTemplate`,
      ],
      [
        `.cards${sep}local${sep}templates${sep}myTemplate.json`,
        `.cards${sep}local${sep}templates${sep}myTemplate`,
      ],
      [`.cards${sep}local${sep}.sec.ret`, `.cards${sep}local${sep}.sec`],
    ]);
    const filenamesWithoutExtensions = [
      'myFile',
      `.cards${sep}local${sep}templates${sep}myTemplate`,
      `files${sep}.secretFile`,
      `.cards${sep}local${sep}.secret`,
      `..${sep}test`,
      `test${sep}.${sep}test`,
      '.',
      '..',
      `..${sep}..`,
    ];
    for (const filename of filenamesWithExtensions) {
      expect(stripExtension(filename[0])).toBe(filename[1]);
    }
    for (const filename of filenamesWithoutExtensions) {
      expect(stripExtension(filename)).toBe(filename);
    }
  });

  describe('childPath', () => {
    it('joins a plain folder name onto the parent', () => {
      expect(childPath(testDir, 'abc')).toBe(join(testDir, 'abc'));
    });

    it.each([
      '..',
      '.',
      '',
      '../evil',
      '../../evil',
      'a/../../evil',
      'a/b',
      'abc/',
      `${sep}abs`,
    ])('refuses %j', (name) => {
      expect(() => childPath(testDir, name)).toThrow(
        'is not a valid folder name inside',
      );
    });

    it.each([
      ['/', '', posix],
      ['/', '.', posix],
      ['/', '..', posix],
      ['C:\\', '', win32],
      ['C:\\', '.', win32],
      ['C:\\', '..', win32],
      ['C:\\', '..\\evil', win32],
      ['C:\\', 'a\\b', win32],
    ])('refuses %j + %j at a filesystem root', (parent, name, paths) => {
      expect(() => childPath(parent, name, paths)).toThrow(
        'is not a valid folder name inside',
      );
    });

    it.each([
      ['/', posix, '/abc'],
      ['C:\\', win32, 'C:\\abc'],
    ])('joins a folder name onto the root %j', (parent, paths, expected) => {
      expect(childPath(parent, 'abc', paths)).toBe(expected);
    });
  });
});
