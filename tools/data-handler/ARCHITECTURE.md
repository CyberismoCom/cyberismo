# data-handler architecture

`src/` has five folders. Imports point down; `eslint.config.js` enforces it.

| Folder    | What it is                                                                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `api/`    | The consumer surface: `directory/` (open, create, clone), the `Workspace` handle, and one API class per area (`ws.cards`, ...).                              |
| `domain/` | Operations and rules, as plain functions and resource classes, one folder per concept. Each folder's `index.ts` is its door.                                 |
| `state/`  | The checkout core: `Checkout`, card tree, resource cache, calculation engine. I/O and in-memory state together.                                              |
| `infra/`  | Plumbing that knows nothing of a project's state: git, locks and the change feed, replay log, clingo parsing, module sources, paths, AsciiDoc to plain text. |
| `shared/` | Utilities, types, exceptions and interfaces with no layer of their own.                                                                                      |

An API class binds an actor, checks the actor may take the operation's
action, takes the lock and commit frame, copies what it returns, and calls
domain operations on the checkout.

## Dependency rules

| From \ may import | api/          | domain/                 | state/     | infra/     | shared/ |
| ----------------- | ------------- | ----------------------- | ---------- | ---------- | ------- |
| `api/`            | yes           | only via `<x>/index.ts` | yes        | yes        | yes     |
| `domain/`         | Validate only | yes                     | yes        | yes        | yes     |
| `state/`          | no            | allowlisted             | yes        | yes        | yes     |
| `infra/`          | no            | no                      | no         | yes        | yes     |
| `shared/`         | no            | no                      | types only | types only | yes     |

No relative `import()` in `src/`: it hides a cycle from these rules.

Inside `domain/`, `cards`, `actions` and `hooks` are layers. `cards` has
the plain card writes and knows nothing of the other two; `actions` has the
effects and their executor, and takes what applied effects set off as a
parameter; `hooks` derives a write's hook effects and applies them on the
executor, importing `actions` through its door. The API class composes a
write and its hooks: `ws.cards.transition`, `create`, `importCsv` and
`runAction` each call the write, then `runHooks`, with one set of run hook
transitions per call.

## Where new code goes

- A new operation or rule on a concept: `domain/<concept>/`, as a function
  over the checkout. Expose it to consumers through the API class in `api/`
  and the concept's `index.ts` door.
- A new method on `ws.<area>`: the API class in `api/<area>.ts`; keep it
  thin (action, actor, lock, copy) and put the logic in `domain/`. Every
  public method and getter declares its action with `@requires`;
  `test/api/authorization.test.ts` fails on one that does not.
- A write to cards goes on the facade of their container, in `api/cards/`:
  `ws.cards` for project cards, `ws.templateCards` for template cards. It takes its lock
  with that facade's `writes`, not `write`; the coverage test fails on a
  bare `@write` on either card facade.
- Something that reads or writes the checkout's files or caches: `state/`.
- Something that works without a project (git, locks, parsers, paths):
  `infra/`.
- A helper several layers need and that touches no project: `shared/`.
- Tests mirror the source path under `test/`.

## Authorization

data-handler decides what every operation needs; the host decides who may
have it. A host authenticates the caller and opens the workspace with the
caller's `Permits` (`directory.open`, `openProjectAt`, `Workspace.over`
all require them): a function from an `ActionRequest` to yes or no, built
from the host's policy. The CLI passes `PERMIT_ALL`; `openAsSystem` gives
`PERMIT_READ`. Only `true` allows: a `Permits` that answers anything else,
a Promise included, refuses. `allows` checks one action outside an
operation, and `allowedActions` gives which of a list of actions the
permits allow, for a host that tells its client what the user may do.

Permits gate the operations a caller may start, not everything those
operations cause or reveal. The project is closely connected, and the
checks do not follow an operation into the domain:

- An operation's effects follow the domain's rules. Renaming or removing
  a resource rewrites or removes what refers to it, in cards and in other
  resources; removing a template card removes the links to it. Running an
  action may set off hooks that any calculation defines.
- Writing without reading gates what a caller may change; it does not keep
  the project from it. What a write returns (the cards created) and its
  errors (whether a card exists, whether a key is a template card's) tell
  the caller about the project. The two operations that take a logic
  program with the call and return what it gives (`cards.runAction`,
  `resources.skillPreview`) need `project.read` too, but a caller that may
  change calculations writes programs the project runs: hooks on the cards
  it creates, and deny rules whose messages come back in refusals. A host
  that must keep data from a caller must not let it write either.
- Operations that take a location reach whatever the server can:
  installing a module from a path or a `file:` URL copies that project's
  configuration and template cards, `clone` takes any URL or local path,
  and `publish` pushes to any remote, as does the origin a settings change
  points to. A host that serves callers it does not trust with the
  server's files and network must restrict those locations.
- Holding a lock needs no action: `atomic` and `consistent` check each call
  made in them, not the lock they take for it.
- Host functions that work on a path, not a handle, check nothing:
  `migrateProject`, and `Validate.validateWorkspace` (which reads through
  the handle's checkout). Only the CLI calls them.

The actions (`Action` in `@cyberismo/model`) are coarse:

| Action                | What it covers                                                                                                                                                                                                                                                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project.read`        | Reading the project: cards, resources, queries, reports, graphs, logic programs (any program, link candidates too), render, export, settings, installed modules.                                                                                                                                         |
| `cards.write`         | Changing project cards (`ws.cards`): create from a template, edit, transition, move and rank, links, labels, attachments, remove, CSV import, running an action (also needs `project.read`; its effects and the hooks they set off change project cards only).                                           |
| `configuration.write` | Changing the project's definition: resources, template cards (`ws.templateCards`, see below), modules, hubs, settings and prefix, versions, clean; and the lookups made to prepare that (hubs, importable modules, versions offered, update plans, skill previews (also need `project.read`), dry runs). |
| `projects.create`     | Creating or cloning a project; checked by the directory, not a handle.                                                                                                                                                                                                                                   |

- `@requires(action)` on an API method or getter declares the one action
  it needs, whatever its arguments, and refuses a call the permits do not
  allow with `ActionDeniedError` (code `permission-denied`), before the
  lock. The refusal is thrown at the call, by async operations too; an
  awaiting caller sees it as it would a rejection.
- Every facade call is checked, also one an operation makes through
  another facade (`resources.create` applies its change through
  `changes.apply`), so an operation needs what the facade operations it
  calls need. Domain code an operation runs is not checked.
- A handle keeps its permits to itself. A host that reads the project
  outside any operation (an event stream) checks with its own policy's
  permits, `demand(permits, request)`.
- Action names are dotted, and a grant of one covers those under it
  (`actionCovers`): finer actions such as `cards.write.transition` can be
  added later without changing what a grant of `cards.write` allows.
- A template's cards define every card created from it, so every write to
  a template card (content, fields including the card type, labels, links
  stored on it, attachments, rank, move, remove, adding cards to a
  template) needs `configuration.write`, not `cards.write`. Cards are
  written through the facade of their container, and each write's action
  is static: `ws.cards` writes project cards with `cards.write`,
  `ws.templateCards` template cards with `configuration.write`. Inside the
  write lock, where the cards cannot change, a facade's `writes` refuses
  with `CardNotFoundError` a card that is not in its container: the card
  written, the parent created or added under, or the card a link is stored
  on (its source; the card end when the other end is an external item).
  This is the domain refusing, not authorization. A move or rank stays in
  the card's own container, so only the moved card is checked. Creating
  project cards from a template stays `cards.write`; a template card is
  not a parent for them. `rebalanceAll` exists on each facade for its own
  cards. Links do not cross between the project and a template (the
  domain refuses one with `ContainerMismatchError`); one made before that
  is removed through the facade of the card it is stored on, whichever end
  a host shows it on.
- Hosts that write a card by its key alone pick the facade with
  `ws.cardsOf(key)` (`project.read`, under a read lock; for a link, the
  card it is stored on): `templateCards` for a template card, `cards`
  otherwise, so a card no tree holds gets not-found from `cards` (a caller
  without `cards.write` is refused that first). Such a host write needs
  `project.read` as well as the write's own action. `cardsOf` only picks
  a facade; it is no authorization decision. The facade checks its own
  action, and a wrong pick, or a card that moves between the lookup and
  the write, fails as `CardNotFoundError` inside the lock.
- `ws.cards` reads every card, and writes only project cards: its reads
  (details, list, attachments, labels, `has`, `containerOf`) need
  `project.read` and take any card key, so hosts do not pick a facade to
  read; `has` and `containerOf` take no lock. The templates' card
  trees are read with `ws.templateCards.trees()`.
- The directory's own operations, and the functions hosts call on a
  handle without a directory, check with `demand`: `list` gives only the projects the
  caller's per-project permits let it read; `open` needs some permit on the
  project (reading it, writing cards, or changing configuration), and refuses a project the
  caller may do nothing in with the `ProjectNotFoundError` an unknown prefix
  gets, so `open` tells it nothing of such projects (`create` and
  `rename` still refuse a prefix in use, whoever holds it); `openAsSystem` (read-only) and `replace` need
  no action; `create`, `clone` and `createProject` need `projects.create`;
  `rename` and `renameProject` need `configuration.write` on the project,
  `renameProject` from the permits of the handle it is given.

## Notices

A host may give notices to show users as banners: for the whole instance,
or for one project's readers (`Notice` in `@cyberismo/model`, each with an
optional `from` label). They come from the host's `NoticeProvider`
(`api/directory/notices.ts`); data-handler keeps none of its own.

- `noticesFor` gives the notices of one scope: the whole instance's, or
  those and one project's. It `demand`s `project.read`, the right to read
  anything: of the caller's permits outside any one project for the
  instance's notices, and in the project for a project's. The provider is
  asked for the same scope, and a notice of another project it gives is
  dropped.

## Logic backend

The project's logic programs live in a `LogicBackend` (`infra/logic/`),
one per opened checkout. The `logic` open option makes it; clingo is the
default, and its native binding loads on first use. The checkout closes
it when it is disposed, once the running reads and writes have ended;
from then on the checkout refuses every read and write.

- Only the calculation engine calls it. A write's program changes and
  the queries inside the write go through one transaction; every write
  ends by replacing all programs and committing them.
- `check` covers one program at a time (calculation edits, validation,
  the skip of invalid calculations). Problems of the project as a whole
  are the commit's to refuse; the write then fails like any failed write.
- An abort or a refused commit leaves the committed programs as they
  were. A failed write that changed files rebuilds them from the files:
  the rollback with autocommit, the reload without it.
- Logic failures are `LogicError`s, one subclass and error code per
  reason: `LogicInvalidError` (`logic-invalid`), `LogicNonTotalError`
  (`logic-non-total`), `LogicUnavailableError` (`logic-unavailable`) and
  `LogicInternalError` (`logic-internal`); a query without a total answer
  fails as non-total. A failure of a query the request supplied stays
  what it is, with its diagnostics, unless the stored programs fail
  without the query. A project or built-in query that is invalid fails as
  internal, as does a supplied one the stored programs fail; an internal
  failure keeps its diagnostics out of its details. Nothing else imports
  `@cyberismo/node-clingo`. The contract every backend must pass is the
  suite in `test/logic-contract/contract.ts`, which runs on clingo in
  data-handler's tests; another backend's tests import it by path.

## Cache database

`infra/cache-db.ts` opens the cache database of a project directory: one
SQLite file per directory and version, in WAL mode, through `node:sqlite`
(Node 22.16 or later, and Bun) and drizzle's sqlite-proxy driver. It holds
only data rebuilt from the card files; deleting it is safe.

- The database itself (the drizzle tables, the hand-written FTS5 table,
  `INDEX_VERSION`, the generated `TABLES_SQL`/`SCHEMA_SQL`, the rows a
  card becomes and every query) is in `@cyberismo/model/search/sqlite-*`,
  so the static site can run the same SQL in the browser. data-handler
  holds only the Node side: opening the file, the driver
  (`infra/cache-db/node-driver.ts`), the version hash, and the search
  backend that runs model's SQL on the connection. After changing the
  tables, run `pnpm --filter @cyberismo/model db:generate`.
- The file is `cache-<version>-<directory>.sqlite` in the user's cache
  folder, or in `CYBERISMO_CACHE_DIR`. The version is a hash of
  `SCHEMA_SQL` and `INDEX_VERSION`, so builds with different tables, or
  that make other index rows of a card, never share a file; the
  directory part is a hash of the directory root's real path. Nothing is
  migrated: a new version starts empty. Only that exact file name is ever
  opened, and never through a symbolic link. Bump `INDEX_VERSION` on any
  change to what a card writes; a test holds a fixed card to it.
- A new file gets the tables once, under the write lock, with
  `user_version` 1; an existing one is only read at open, and any other
  `user_version` makes the file unusable.
- Only `infra/cache-db.ts` loads `node:sqlite`, and it drops the
  experimental warning Node 22 prints.
- When the folder or the file cannot be opened, or the file is damaged
  or not ours, the same tables open in memory, with one log line, and
  the file is left alone.
- Open it once per project directory and pass the handle on; work runs
  one transaction at a time on it (`read`, `write`), and nothing else may
  use the connection inside one.
- Two Cyberismo processes on one project directory at once are not
  supported yet; an application-level lock comes later.
- The folder it creates is owner-only (0700), and the file is 0600. A
  folder not owned by the user, or that others may write to, is refused
  (not on Windows), since SQLite makes the -wal and -shm files there.
- Lists go in as one JSON parameter (`json_each`). Only statements whose
  text is fixed are kept prepared; a search's text varies with its
  filters, so it runs with `read(work, { cacheStatements: false })`.
- Search (`infra/search/`) implements the `SearchBackend` port from
  `@cyberismo/model`. Search input is validated and made canonical in
  front of the port (model's `searchRequestSchema`, which also bounds the
  text, words, filters and values of one search); backends trust it.
  Rows are keyed by (prefix, key): prefixes are unique in a directory.
  The contract every search backend must pass is the suite in
  `test/search-contract/contract.ts`.
- The stored renders (`infra/render/render-store.ts`) are the `renders`
  table, behind their own port, `RenderStore`, one per project; rows are
  keyed by (prefix, key) too. A host may inject its own
  (`DirectoryOptions.renders`). They are not kept under the project's
  `.cards`, which autocommit stages.

## Search

`directory.search` (`api/directory/card-search.ts`) searches the cards of
every project the caller may read (`project.read`, as `list`); a project
it may not read is left out silently. One `SearchBackend` serves the
whole directory: the host's (`DirectoryOptions.search`), or the SQLite
backend on the directory's cache database, opened on first use and
released by `directory.close()` (a later search opens it again). When
the backend opens, and when a project leaves, the rows of projects the
directory no longer holds are dropped (`reconcile`).

- Requests pass model's `searchRequestSchema` or `searchFiltersSchema`
  first; a request that does not is a `DHValidationError`. A failing
  backend call is a `SearchUnavailableError` (503); other errors stay
  what they are.
- A search first brings the projects it covers up to their cards
  (`domain/search/catch-up.ts`), and waits for it: each opened checkout
  once, comparing the hashes of the documents
  (`domain/search/documents.ts`) with the backend's. Only project cards
  are indexed; template and module cards never are.
- A long-running host calls `search.catchUpInBackground()` once (the
  backend server does at start; the CLI and MCP do not): every project
  starts catching up, and from then on a search does not wait for a
  project's catch-up but answers from what is indexed so far, with
  `stale: true`.
- From then on the checkout's writes are indexed
  (`domain/search/indexer.ts`), one queue per checkout. The indexer
  subscribes to the change feed, and a write resolves once the promises
  its listeners return have settled.
  - A write that changes only cards waits until they are upserted (or
    removed, when the project no longer holds them), once the project
    has caught up; before that, it does not wait, and its cards are
    indexed after the catch-up.
  - Any other change (a resource, a module, the settings, a reload, a
    rename) starts a catch-up of the whole project in the background;
    the write does not wait, and searches wait or say `stale` until it
    has ended well. A rename removes only the rows this checkout wrote
    under the old prefix.
  - Callers share one pending catch-up per project. It reads the cards a
    few at a time, each step under its own read lock, and yields to the
    event loop between steps.
  - A failed index never fails the write: the cards keep their previous
    rows and are indexed again with the project's next write, or by the
    next catch-up.
  - Edits made outside data-handler raise no event and reach the index at
    the next start (or reopen). Neither do the cards that link to a card
    whose title changes: an xref without a label is indexed as its
    target's title as it was.
- A document holds the fields the card type shows, each normalised with
  the write path's `coerce`; a calculated field holds its override, else
  its calculated value from the stored render. Content is the card's
  AsciiDoc as plain text (`asciidocToText`), its macros not run. The text
  the macros put on the page (`rendered`), the calculated values and the
  calculated links come from the card's stored render, also when it is
  stale; a card without one has none.
- Background rendering (`domain/search/background.ts`) runs only in a
  host that called `catchUpInBackground()`; the CLI and MCP never render,
  and search there uses the renders the server stored. Any change to a
  project makes every render and calculated value of it stale (a report
  or a calculation may read any card), and so does each midnight, local
  and UTC. A pass starts once the project has gone a second without
  changes, and searches say `stale` while one is pending or running.
  - It starts with one card query for every card's calculated values and
    links, and a hash of the files under `.cards` and `cardRoot`; then it
    goes one card at a time, the cards just written first, then by key.
  - Only cards with macros are rendered (mode `text`, under the read
    lock, so a save waits for at most one card's render), and only when
    their stored render was made from other files, by another
    `RENDERER_VERSION` or before a midnight; after a restart with the
    same files nothing is rendered. The text is cut at 100 kB, at the end
    of a word, with a log line.
  - Before each card it waits while a user's render has macro tasks
    running (`userRendersDone` in `domain/macros/task-queue.ts`), and it
    yields to the event loop.
  - A result is stored and indexed on the project's queue, and dropped
    if its card was written since it began or is gone. A change during a
    pass ends it after the card at hand; the next pass starts over.
  - A logic engine that cannot answer ends the pass and keeps the stored
    renders; another failing render keeps that card's previous one.
- The backend returns ordered ids and a total. What a hit shows
  (`matched`, the title's highlights, the snippet) is worked out from the
  card as the project holds it now, by `@cyberismo/model/search/match`; a
  hit whose card is gone is dropped.
- The filter options (`domain/search/filter-options.ts`) come from the
  configuration of the projects in scope, merged by resource name: the
  first project by prefix names each and gives a field its data type and
  enum values. Labels and persons come from the cards.
- The contract is `test/search-contract/contract.ts`: `backendCases` for a
  backend alone, `directoryCases` for CardSearch over one.

## Known debt

- `Modules` (782 lines), `Export` and `Clean` are fat API classes: they
  carry logic that belongs in `domain/`. They moved as they were.
- `state/` mixes I/O and state. `Checkout` owns files, git, lock, change
  feed, card tree, resource cache and calculation engine.
- `state/` -> `domain/` edges (allowlisted in `eslint.config.js`):
  calculation engine -> report runner, checkout -> template resource (type)
  and Validate, project settings -> Validate, resource cache -> resource
  classes. `domain/validation/validate.ts` -> `api/workspace` (type).
  Validate's go with the validation redesign.
- Two file-wide relative `import()` exemptions: `domain/resources/resource-object.ts`
  (lazy Validate import, breaks a cycle) and `api/export.ts` (a redundant lazy
  import of a module also imported statically, left as-is in a moves-only PR).
- Each allowlist entry and exemption carries a reason comment in
  `eslint.config.js`; the tickets are yet to be filed.
- `domain/` -> `domain/` imports are not restricted to doors; only `api/`
  is held to `<x>/index.ts`.
- Tests are not fully mirrored yet: 19 test files plus `test-utils.ts`
  (`command-*`, `resources.test.ts`, `autocommit`, `skill-*`, ...) still sit
  at the `test/` root.
- `shared/` takes `Checkout` as a type in two files:
  `shared/interfaces/macros.ts` and `shared/utils/resource-utils.ts`.

## Direction

- `state/` splits into per-workspace stores (card index, resource index,
  fact cache) that domain code receives, instead of one `Checkout`.
- Resources become data owned by their domain, not classes that import the
  checkout back.
- Writes go through a single plan applier, with operations taking
  `(model, tx, ...)` rather than a checkout.
