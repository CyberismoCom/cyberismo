---
name: release
description: Open the release PR for the Cyberismo CLI packages - pick the version bump, check whether a schema version bump is needed, write the CHANGELOG.md section from the PRs merged since the previous release, bump the package versions and open the PR. Use when cutting a release of @cyberismo/cli.
argument-hint: '[major | minor | patch]'
disable-model-invocation: true
---

# Open the release PR

Merging the PR releases: `publish.yml` sees the new version in
`tools/cli/package.json`, tags `cyberismo-<version>`, publishes to npm and
Docker Hub, and makes the GitHub Release from the top `CHANGELOG.md` section.
This skill ends at an open PR; it never merges, tags or publishes.

Run with no stops for approval. Stop before opening the PR only on a hard
failure listed below, and say what to do about it.

## GitHub access

Everything except the four operations below is plain git, so a skipped or
failed GitHub call never changes the changelog. Use the GitHub MCP server's
tools when the session has them; otherwise use `gh`. Take owner and repo
from `git remote get-url origin`. If neither works, stop and say so.

| Operation                | GitHub MCP                                                          | `gh`                                                                                                 |
| ------------------------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| CI runs on `main`        | `list_workflow_runs` (workflow `build-and-test.yml`, branch `main`) | `gh run list --branch main --workflow build-and-test.yml --limit 1 --json conclusion,status,headSha` |
| Open PRs and their files | `list_pull_requests` (state open), then `pull_request_read` (files) | `gh pr list --state open --json number,title,headRefName,files`                                      |
| A PR's description       | `pull_request_read` (get)                                           | `gh pr view <n> --json body`                                                                         |
| Open the release PR      | `create_pull_request`                                               | `gh pr create`                                                                                       |

## 1. Preflight

- `git fetch origin --tags --force`.
- Previous release: `PREV=$(git describe --tags --match 'cyberismo-*' --abbrev=0 origin/main)`.
- CI on `main`: the latest `build-and-test.yml` run on `main`. Stop if it
  failed. If it is still running or is for an older commit than
  `origin/main`, say so in the PR body and go on.

## 2. Gather the PRs

Every merge on `main` is a squash commit titled `<PR title> (#NNN)`, so git
holds the list:

```bash
git log --first-parent --format='%h%x09%an%x09%s' "$PREV"..origin/main
```

A commit with no `(#NNN)` is a stop: say which commit. The author tells
Dependabot PRs apart. When a title doesn't make the user-facing change clear,
read the commit message (`git log -1 --format=%B <sha>`) and the files it
touches (`git show --stat <sha>`); fetch the PR description only if that is
still not enough.

## 3. Schema check

Start the `schema-reviewer` agent with the range `$PREV..origin/main` while
you draft the changelog. Act on its verdict:

- **not needed**: go on.
- **already done** (a migration in the range): go on. The changelog needs a
  Breaking entry for the schema version and a `cyberismo migrate` sentence in
  the Highlights. Report any gap the agent found in the PR body.
- **needed**: look for an open PR whose files add
  `tools/migrations/src/<n>/`.
  - Found: stack the release on it. `git fetch origin <its branch>`, run the
    agent again on `$PREV..origin/<its branch>` to confirm it covers the
    reasons, base the release branch on its branch, include it in the
    changelog, target its branch with the release PR, and write in the PR
    body that it merges first and that the release branch must then be
    rebased onto `main`.
  - Not found: stop. Report the agent's reasons and what the migration must
    do. The migration is its own PR (see
    `tools/migrations/HOWTO_CREATE_MIGRATIONS.md`).
- **unsure**: go on, and put the agent's question at the top of the PR body.

## 4. Pick the version

The version is for all published packages; they move together.

- **minor**: any breaking change or schema version bump, or any new feature.
  Breaking changes do not make a major release while on 1.x.
- **patch**: only fixes, dependency updates and internal changes.
- **major**: only when the user passes `major`.

If the user passed a bump, use it, but say in the PR body when it is lower
than these rules give (for example `patch` with a breaking change).

## 5. Write the changelog section

Buckets, in this order; leave out empty ones:

- **Highlights**: two or three sentences a user reads on the release page.
  Lead with the most visible change. Name a schema version bump and
  `cyberismo migrate`, and what the migration changes in files.
- **Breaking changes**: what users must change, each with how. Users meet
  Cyberismo through the app, the CLI, MCP, content files (macros, templates,
  logic programs, `cardsConfig.json`) and the schema version; a change there
  that needs them to act is breaking.
- **Features**: new user-visible capabilities.
- **Fixes**: bugs a user would notice.
- **Dependencies**: Dependabot PRs (author `dependabot` or title starting
  `Bump `). More than five: one line, `- N dependency updates (#a, #b, ...)`.
- **Internal**: refactors, tests, CI, build, docs, agent tooling, and the
  backend's REST API: only the app calls it, so its routes, status codes and
  response shapes are never breaking. Group related PRs on one line, and
  keep API changes to a few words.

Rules:

- One line per entry, in user language, with `(#NNN)`; related PRs may share
  a line. No commit hashes.
- Drop `INTDEV-NNN` prefixes, and never name or link internal Cyberismo
  material (see AGENTS.md).
- A PR touching only tests, `.github/`, `.claude/` or refactors is Internal.
- Every PR in the git list lands in exactly one bucket.

Shape, prepended under `# Changelog` with today's date:

```markdown
## [X.Y.Z] — YYYY-MM-DD

### Highlights

...

### Breaking changes

- ... (#NNN)
```

Never write a `<!-- REVIEW: -->` marker; `publish.yml` refuses to release
while one is in the file. Match the tone of the previous sections in
`CHANGELOG.md`.

## 6. Open the PR

Work in a worktree so local changes in the main checkout can't leak in:

```bash
git worktree add -b release/X.Y.Z .claude/worktrees/release-X.Y.Z origin/main   # or origin/<migration branch>
cd .claude/worktrees/release-X.Y.Z
pnpm bump-version <major|minor|patch>
```

Check that `tools/cli/package.json` now holds X.Y.Z, write the section into
`CHANGELOG.md`, and format it (CI runs `prettier --check`). Install first
without scripts: otherwise `pnpm exec` installs with them and tries to build
node-clingo, whose submodules the worktree lacks.

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm exec prettier --write CHANGELOG.md
```

Then:

```bash
git add CHANGELOG.md '**/package.json'
git commit -m "Release vX.Y.Z"
git push -u origin release/X.Y.Z
```

Open the PR from `release/X.Y.Z` with the title `Release vX.Y.Z` and the
body below, against `main`, or against the migration branch when stacked.

Only `package.json` files and `CHANGELOG.md` may change; check `git status`
before committing.

PR body:

```markdown
Release X.Y.Z: version bump and the CHANGELOG.md section.

## Checks

- Version: <bump> — <why, from step 4>
- Schema: <verdict and reasons, or migration #N to merge first>
- PRs: <N> merged since cyberismo-<prev>, all in the changelog
- CI on main: <green at <sha> | running | for an older commit>
- <anything you were unsure how to classify>

## After release

- <only when the schema version changed:> Raise `CLI_VERSION` in
  `.github/workflows/docs.yml` to X.Y.Z once it is on npm, so the docs site
  can open module releases at the new schema version.
- <only when tools/node-clingo changed since its latest `node-clingo-*` tag:>
  node-clingo changes are not released by this PR; they ship with
  `release-node-clingo.yml`.
```

Finish by removing the worktree (`git worktree remove --force .claude/worktrees/release-X.Y.Z`;
`--force` because of the untracked `node_modules`)
and giving the user the PR link and the Checks list.
