// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  BOT_IDENTITY,
  CONTENT_PATHS,
  createGit,
  gitTimeout,
  gitWithInput,
  pathInRepo,
  toGitPath,
} from './git-config.js';

/** A file that differs between two commits, relative to the project. */
export interface ChangedFile {
  /** A: added, M: modified, D: deleted, R: renamed (with 'from'), T: type. */
  status: 'A' | 'M' | 'D' | 'R' | 'T';
  path: string;
  from?: string;
  /** For a rename: how alike the two files are, 100 meaning identical. */
  similarity?: number;
}

/** A commit, with the trailers that record who made it. */
export interface CommitInfo {
  hash: string;
  author: { name: string; email: string };
  /** Author date, in strict ISO 8601. */
  date: string;
  subject: string;
  /** Trailers by key; when a key repeats, the last value. */
  trailers: Record<string, string>;
  /**
   * Project content files the commit changed, relative to the project. A
   * moved file is listed at both its old and its new path.
   */
  files: string[];
}

/** Lines that differ between two texts: where, and how many, on each side. */
export interface DiffHunk {
  from: { start: number; count: number };
  to: { start: number; count: number };
}

/** A file in a commit's tree. */
export interface TreeEntry {
  /** Path relative to the project folder. */
  path: string;
  /** Object id of the file's content. */
  oid: string;
}

// A full object id: SHA-1 or SHA-256.
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Whether `value` is a full object id: SHA-1 or SHA-256, in lower case. */
export function isObjectId(value: string): boolean {
  return OBJECT_ID.test(value);
}

// A 'cat-file --batch' name of a project file at a commit. The batch takes
// paths from the repository root: 'prefix' is the project's folder in it.
function specOf(prefix: string, ref: string, path: string): string {
  if (/[\n\r]/.test(ref + path)) {
    // The batch reads one name per line
    throw new Error('A ref or path must not contain a line break');
  }
  return `${ref}:${prefix ? `${prefix}/` : ''}${toGitPath(path)}`;
}

/**
 * Read-only queries of a project's git history: commits, the files they hold
 * and how they differ. Paths in and out are relative to the project folder,
 * which may be a subfolder of its repository, or of a worktree of it. Paths
 * given may use the platform's separator; paths returned use '/'.
 */
export class GitHistory {
  private git: ReturnType<typeof createGit>;

  constructor(private readonly projectPath: string) {
    this.git = createGit({
      baseDir: projectPath,
      timeout: gitTimeout(),
      config: BOT_IDENTITY,
    });
  }

  /** The commit HEAD points at. */
  async headCommit(): Promise<string> {
    return this.resolveRef('HEAD');
  }

  /**
   * The commit a ref (branch, tag, 'HEAD', full ref or commit) points at.
   * Throws if the ref does not exist.
   */
  async resolveRef(ref: string): Promise<string> {
    return (
      await this.git.revparse([
        '--verify',
        '--end-of-options',
        `${ref}^{commit}`,
      ])
    ).trim();
  }

  /**
   * The first parent and the author date of a commit.
   * @param commit Commit to read.
   * @returns parent: undefined for a root commit; date: the author date, in
   *   strict ISO 8601. Throws if there is no such commit.
   */
  async parentAndDate(
    commit: string,
  ): Promise<{ parent?: string; date: string }> {
    const output = await this.git.raw([
      'log',
      '-1',
      '--format=%P%x1f%aI',
      '--no-show-signature',
      '--end-of-options',
      commit,
      '--',
    ]);
    const [parents, date] = output.trim().split('\x1f');
    const [parent] = parents.split(' ').filter((sha) => sha !== '');
    return { parent, date };
  }

  /**
   * Whether a commit is in the history of another, so that a branch at the
   * first can be fast-forwarded to the second.
   * @param ancestor Commit that may be in the history.
   * @param descendant Commit whose history is searched.
   * @returns true also when the two are the same commit.
   */
  async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    // Not 'merge-base --is-ancestor': its answer is the exit code alone, and
    // simple-git does not report an exit code that comes without a message.
    const count = await this.git.raw([
      'rev-list',
      '--count',
      '--end-of-options',
      ancestor,
      `^${descendant}`,
      '--',
    ]);
    return Number(count.trim()) === 0;
  }

  /**
   * Best common ancestor of two commits.
   * @returns the commit, or undefined when the two have no history in common.
   */
  async mergeBase(a: string, b: string): Promise<string | undefined> {
    // Exits without a message when there is no common ancestor
    const base = (
      await this.git.raw(['merge-base', '--end-of-options', a, b])
    ).trim();
    return base === '' ? undefined : base;
  }

  /**
   * Every commit reachable from one commit but not from another, oldest
   * first; with `paths`, only those that change a file they match.
   * @param from Commit whose history is left out.
   * @param to Commit whose history is listed.
   * @param paths Git pathspecs; none for every commit.
   * @returns full SHAs; empty when `to` is in the history of `from`.
   */
  async commits(
    from: string,
    to: string,
    paths: string[] = [],
  ): Promise<string[]> {
    const output = await this.git.raw([
      'rev-list',
      '--reverse',
      '--topo-order',
      '--end-of-options',
      to,
      `^${from}`,
      '--',
      ...paths,
    ]);
    return output.split('\n').filter((line) => line !== '');
  }

  /**
   * The commits reachable from one commit but not from another that change
   * a file outside the project folder, oldest first. None does when the
   * project is the repository root.
   * @param from Commit whose history is left out.
   * @param to Commit whose history is searched.
   * @returns full SHAs.
   */
  async commitsOutsideProject(from: string, to: string): Promise<string[]> {
    // The whole repository, but for the project folder
    return this.commits(from, to, [':/', ':(exclude).']);
  }

  /**
   * Project content files that differ between two commits, with renames
   * detected.
   */
  async changedFiles(from: string, to: string): Promise<ChangedFile[]> {
    const output = await this.git.raw([
      'diff',
      '--name-status',
      '-M',
      '-z',
      '--relative',
      '--end-of-options',
      from,
      to,
      '--',
      ...CONTENT_PATHS,
    ]);
    const fields = output.split('\0').filter((field) => field !== '');
    const files: ChangedFile[] = [];
    for (let i = 0; i < fields.length;) {
      // A rename's status carries a similarity score, e.g. 'R087'
      const code = fields[i++];
      const status = code.charAt(0) as ChangedFile['status'];
      if (status === 'R') {
        const from = fields[i++];
        const similarity = Number(code.slice(1));
        files.push({ status, from, path: fields[i++], similarity });
      } else {
        files.push({ status, path: fields[i++] });
      }
    }
    return files;
  }

  /**
   * Content of a project file at a commit, as text.
   * @param ref Commit to read from.
   * @param path Path relative to the project folder.
   * @returns the content, or null if the file does not exist at that commit.
   *   Throws if the commit does not exist.
   */
  async showFile(ref: string, path: string): Promise<string | null> {
    const bytes = await this.readFileBytes(ref, path);
    return bytes === null ? null : bytes.toString('utf-8');
  }

  /**
   * Content of a project file at a commit, as bytes: for attachments.
   * @param ref Commit to read from.
   * @param path Path relative to the project folder.
   * @returns the content as stored, without conversions; null if no file
   *   exists at that path at that commit, such as for a folder. Throws if the
   *   commit does not exist.
   */
  async readFileBytes(ref: string, path: string): Promise<Buffer | null> {
    const prefix = await pathInRepo(this.git);
    const [bytes] = await this.readBlobs([specOf(prefix, ref, path)]);
    if (bytes === null) {
      // A missing commit is the caller's mistake, not a missing file
      await this.resolveRef(ref);
    }
    return bytes;
  }

  /**
   * Contents of many project files at commits, read by one git process.
   * @param files Commit and project-relative path of each file to read.
   * @returns each file's content in the same order; null for a file that
   *   does not exist at that commit, a path that is not a file, or a commit
   *   that does not exist.
   */
  async readFiles(
    files: { ref: string; path: string }[],
  ): Promise<(string | null)[]> {
    if (files.length === 0) {
      return [];
    }
    const prefix = await pathInRepo(this.git);
    const specs = files.map(({ ref, path }) => specOf(prefix, ref, path));
    return (await this.readBlobs(specs)).map((bytes) =>
      bytes === null ? null : bytes.toString('utf-8'),
    );
  }

  /**
   * Bytes of a blob, by its object id: for attachment content kept outside
   * any commit, or listed by listTree().
   * @param oid Full object id of the blob.
   * @returns the content as stored. Throws if there is no blob with that id.
   */
  async readBlob(oid: string): Promise<Buffer> {
    if (!isObjectId(oid)) {
      throw new Error(`Not an object id: '${oid}'`);
    }
    const [bytes] = await this.readBlobs([oid]);
    if (bytes === null) {
      throw new Error(`No blob '${oid}' in the repository`);
    }
    return bytes;
  }

  /**
   * Commits that touch project content, reachable from one commit but not
   * from another, newest first.
   * @param from Commit whose history is left out.
   * @param to Commit whose history is listed.
   */
  async log(from: string, to: string): Promise<CommitInfo[]> {
    const fieldSep = '\x1f';
    const recordSep = '\x1e';
    const trailerSep = '\x1d';
    const keySep = '\x1c';
    const output = await this.git.raw([
      'log',
      // Git separates the trailers itself, so a trailer written 'Key:value'
      // is read like 'Key: value'
      `--format=%x1e%H%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%(trailers:only,unfold,separator=%x1d,key_value_separator=%x1c)%x1f`,
      // Names as they are, not quoted as core.quotePath says
      '-z',
      '--name-only',
      // Both paths of a move, whatever diff.renames says
      '--no-renames',
      // Signature checks, if log.showSignature is set, would go in the output
      '--no-show-signature',
      '--relative',
      '--end-of-options',
      to,
      `^${from}`,
      '--',
      ...CONTENT_PATHS,
    ]);
    return output
      .split(recordSep)
      .filter((record) => record.trim() !== '')
      .map((record) => {
        const [hash, name, email, date, subject, trailerBlock, fileBlock] =
          record.split(fieldSep);
        const trailers: Record<string, string> = {};
        for (const trailer of (trailerBlock ?? '').split(trailerSep)) {
          const separator = trailer.indexOf(keySep);
          if (separator > 0) {
            trailers[trailer.slice(0, separator)] = trailer.slice(
              separator + 1,
            );
          }
        }
        // The names follow the header after a NUL and a line break, each
        // name ending in a NUL
        const files = (fileBlock ?? '')
          .replace(/^[\0\n]+/, '')
          .split('\0')
          .filter((file) => file !== '');
        return {
          hash,
          author: { name, email },
          date,
          subject,
          trailers,
          files,
        };
      });
  }

  /**
   * Files under project paths in a commit, with their object ids.
   * @param ref Commit to list.
   * @param paths Project-relative folders or files to list.
   */
  async listTree(ref: string, paths: string[]): Promise<TreeEntry[]> {
    const output = await this.git.raw([
      'ls-tree',
      '-r',
      '-z',
      '--end-of-options',
      ref,
      '--',
      ...paths.map((path) => toGitPath(path)),
    ]);
    return output
      .split('\0')
      .filter((entry) => entry !== '')
      .map((entry) => {
        // '<mode> <type> <oid>\t<path>'
        const tab = entry.indexOf('\t');
        return {
          path: entry.slice(tab + 1),
          oid: entry.slice(0, tab).split(' ')[2],
        };
      });
  }

  /**
   * Where two blobs differ, line by line, without context lines.
   * @param from Object id of the blob before.
   * @param to Object id of the blob after.
   * @returns each changed range: the first line, from 1, and the number of
   *   lines, on each side. A range of no lines starts after its line.
   */
  async diffHunks(from: string, to: string): Promise<DiffHunk[]> {
    if (!isObjectId(from) || !isObjectId(to)) {
      throw new Error(`Not object ids: '${from}', '${to}'`);
    }
    if (from === to) {
      return [];
    }
    const output = await this.git.raw([
      'diff',
      '--no-ext-diff',
      '--no-color',
      '--no-textconv',
      '-U0',
      '--end-of-options',
      from,
      to,
    ]);
    const hunks: DiffHunk[] = [];
    for (const line of output.split('\n')) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (match) {
        hunks.push({
          from: { start: Number(match[1]), count: Number(match[2] ?? 1) },
          to: { start: Number(match[3]), count: Number(match[4] ?? 1) },
        });
      }
    }
    return hunks;
  }

  // Reads blobs by name with one git process: null for a name that does not
  // resolve, or resolves to something other than a blob, such as a folder.
  private async readBlobs(specs: string[]): Promise<(Buffer | null)[]> {
    const output = await gitWithInput(
      this.projectPath,
      ['cat-file', '--batch'],
      specs.map((spec) => `${spec}\n`).join(''),
    );
    // Each answer is '<oid> <type> <size>\n<content>\n' or '<spec> missing\n'
    const contents: (Buffer | null)[] = [];
    let offset = 0;
    for (let i = 0; i < specs.length; i++) {
      const lineEnd = output.indexOf(0x0a, offset);
      const header = output.toString('utf-8', offset, lineEnd);
      offset = lineEnd + 1;
      if (header.endsWith(' missing') || header.endsWith(' ambiguous')) {
        contents.push(null);
        continue;
      }
      const [, type, size] = header.split(' ');
      const end = offset + Number(size);
      contents.push(type === 'blob' ? output.subarray(offset, end) : null);
      offset = end + 1;
    }
    return contents;
  }
}
