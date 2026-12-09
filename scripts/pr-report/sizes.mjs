// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Measures the size of a build, for the pull request comment that
// comment.mjs writes: the frontend the browser loads first and in total, and
// the cyberismo-dev binary. Run after `pnpm build`, in the checkout to
// measure; prints JSON.
//
//   node scripts/pr-report/sizes.mjs <target> [<binary>]
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const [target, binary] = process.argv.slice(2);
if (!target) {
  console.error('usage: sizes.mjs <target> [<binary>]');
  process.exit(1);
}

const dist = resolve('tools/app/dist');

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}

function measure(files) {
  let raw = 0;
  let gzip = 0;
  for (const file of files) {
    const bytes = readFileSync(file);
    raw += bytes.length;
    gzip += gzipSync(bytes, { level: 9 }).length;
  }
  return { raw, gzip };
}

// What index.html loads before anything else: the entry script and its
// stylesheets. Lazy chunks are left out.
const html = readFileSync(join(dist, 'index.html'), 'utf8');
const firstLoad = [
  ...html.matchAll(
    /<(?:script|link)\b[^>]*?\b(?:src|href)="\/([^"]+\.(?:js|css))"/g,
  ),
].map((m) => join(dist, m[1]));
const code = walk(dist).filter((file) => /\.(js|css)$/.test(file));

// Vite's content hash changes on every edit; drop it so a chunk keeps its
// name between builds.
const chunks = Object.fromEntries(
  code
    .map((file) => [
      relative(dist, file).replace(/-[\w-]{8}(?=\.(?:js|css)$)/, ''),
      measure([file]).gzip,
    ])
    .sort(([a], [b]) => (a < b ? -1 : 1)),
);

console.log(
  JSON.stringify(
    {
      target,
      ...(binary ? { binary: statSync(binary).size } : {}),
      frontend: {
        firstLoad: measure(firstLoad),
        total: measure(code),
        chunks,
      },
    },
    null,
    2,
  ),
);
