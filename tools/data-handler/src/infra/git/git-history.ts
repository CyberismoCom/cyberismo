// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { spawn } from 'node:child_process';
import { BOT_IDENTITY, createGit, gitTimeout } from './git-config.js';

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
  /** Project content files the commit changed, relative to the project. */
  files: string[];
}

/** A file in a commit's tree. */
export interface TreeEntry {
  /** Path relative to the project folder. */
  path: string;
  /** Object id of the file's content. */
  oid: string;
}

// Project folders that hold content. Everything else is outside a project's
// history as far as the app is concerned.
const CONTENT_PATHS = ['cardRoot', '.cards'];

/**
 * Read-only queries of a project's git history: commits, the files they hold
 * and how they differ. Paths in and out are relative to the project folder,
 * which may be a subfolder of its repository, or of a worktree of it.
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
    return (await this.git.revparse(['--verify', `${ref}^{commit}`])).trim();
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
      ancestor,
      '--not',
      descendant,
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
    const base = (await this.git.raw(['merge-base', a, b])).trim();
    return base === '' ? undefined : base;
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
   * @returns the content, or null if the file does not exist at that commit.
   *   Throws if the commit does not exist.
   */
  async readFileBytes(ref: string, path: string): Promise<Buffer | null> {
    try {
      // './' resolves the path against the project folder, not the repo root.
      // 'git show' gives a blob as it is stored, without conversions.
      return await this.git.showBuffer([`${ref}:./${path}`]);
    } catch {
      // A missing commit is the caller's mistake, not a missing file
      await this.resolveRef(ref);
      return null;
    }
  }

  /**
   * Contents of many project files at commits, read by one git process.
   * @param files Commit and project-relative path of each file to read.
   * @returns each file's content in the same order; null for a file that
   *   does not exist at that commit, or a commit that does not exist.
   */
  async readFiles(
    files: { ref: string; path: string }[],
  ): Promise<(string | null)[]> {
    if (files.length === 0) {
      return [];
    }
    // 'cat-file --batch' takes paths from the repository root
    const prefix = await this.pathInRepo();
    const specs = files.map(
      ({ ref, path }) => `${ref}:${prefix ? `${prefix}/` : ''}${path}\n`,
    );
    const output = await this.batch(['cat-file', '--batch'], specs.join(''));
    // Each answer is '<oid> <type> <size>\n<content>\n' or '<spec> missing\n'
    const contents: (string | null)[] = [];
    let offset = 0;
    for (let i = 0; i < files.length; i++) {
      const lineEnd = output.indexOf(0x0a, offset);
      const header = output.toString('utf-8', offset, lineEnd);
      offset = lineEnd + 1;
      if (header.endsWith(' missing') || header.endsWith(' ambiguous')) {
        contents.push(null);
        continue;
      }
      const size = Number(header.split(' ')[2]);
      contents.push(output.toString('utf-8', offset, offset + size));
      offset += size + 1;
    }
    return contents;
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
    const output = await this.git.raw([
      'log',
      `--format=%x1e%H%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%(trailers:only,unfold)%x1f`,
      '--name-only',
      '--relative',
      to,
      '--not',
      from,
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
        for (const line of (trailerBlock ?? '').split('\n')) {
          const separator = line.indexOf(': ');
          if (separator > 0) {
            trailers[line.slice(0, separator)] = line.slice(separator + 2);
          }
        }
        const files = (fileBlock ?? '')
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line !== '');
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
      ref,
      '--',
      ...paths,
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
   * Path of the project folder inside its repository: '' when the project is
   * the repository root. A worktree holds the project at the same path.
   */
  private async pathInRepo(): Promise<string> {
    const prefix = (await this.git.revparse(['--show-prefix'])).trim();
    return prefix.replace(/\/$/, '');
  }

  // Runs a git command that reads its input from stdin, which simple-git
  // cannot give, and returns its output as bytes.
  private batch(args: string[], input: string): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const child = spawn('git', ['-c', 'core.longpaths=true', ...args], {
        cwd: this.projectPath,
        timeout: gitTimeout(),
      });
      const chunks: Buffer[] = [];
      const errors: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
      // Git may exit before it has read all input; its exit code says why
      child.stdin.on('error', () => undefined);
      child.on('error', reject);
      child.on('close', (code, signal) =>
        code === 0
          ? resolve(Buffer.concat(chunks))
          : reject(
              new Error(
                `git ${args.join(' ')} failed (${signal ?? code}): ${Buffer.concat(errors).toString('utf-8').trim()}`,
              ),
            ),
      );
      child.stdin.end(input);
    });
  }
}
