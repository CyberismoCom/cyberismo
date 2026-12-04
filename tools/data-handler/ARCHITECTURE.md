# data-handler architecture

`src/` has five folders. Imports point down; `eslint.config.js` enforces it.

| Folder    | What it is                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `api/`    | The consumer surface: `directory/` (open, create, clone), the `Workspace` handle, and one API class per area (`ws.cards`, ...).      |
| `domain/` | Operations and rules, as plain functions and resource classes, one folder per concept. Each folder's `index.ts` is its door.         |
| `state/`  | The checkout core: `Checkout`, card tree, resource cache, calculation engine. I/O and in-memory state together.                      |
| `infra/`  | Plumbing that knows nothing of a project's state: git, locks and the change feed, replay log, clingo parsing, module sources, paths. |
| `shared/` | Utilities, types, exceptions and interfaces with no layer of their own.                                                              |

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
`PERMIT_READ`.

The actions (`Action` in `@cyberismo/model`) are coarse:

| Action                | What it covers                                                                                                                                                                                                                                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project.read`        | Reading the project: cards, resources, queries, reports, graphs, logic programs (any program), render, export, settings, installed modules.                                                                                                                                 |
| `cards.write`         | Changing project cards: create from a template, edit, transition, move and rank, links (and the lookup of link candidates), labels, attachments, remove, CSV import, running an action (its effects and the hooks they set off change project cards only).                  |
| `configuration.write` | Changing the project's definition: resources, template cards (any write to one, see below), modules, hubs, settings and prefix, versions, clean; and the lookups made to prepare that (hubs, importable modules, versions offered, update plans, skill previews, dry runs). |
| `projects.create`     | Creating or cloning a project; checked by the directory, not a handle.                                                                                                                                                                                                      |

- `@requires(action, resolve?)` on an API method or getter declares what
  it needs and refuses a call the permits do not allow with
  `ActionDeniedError` (code `permission-denied`), before the lock. The
  refusal is thrown at the call, by async operations too; an awaiting
  caller sees it as it would a rejection.
- `resolve` gives what one call needs from the call's arguments. Resource
  writes use it to name the resource type, so a policy can scope
  `configuration.write` by type.
- Every call is checked, also one an operation makes through another
  facade (`resources.create` applies its change through `changes.apply`),
  so an operation needs what the operations it calls need.
- A handle keeps its permits to itself. A host that reads the project
  outside any operation (an event stream) checks with its own policy's
  permits, `demand(permits, request)`.
- Action names are dotted, and a grant of one covers those under it
  (`actionCovers`): finer actions such as `cards.write.transition` can be
  added later without changing what a grant of `cards.write` allows.
- A template's cards define every card created from it, so every write to
  a template card (content, fields including the card type, labels, links
  stored on it, attachments, rank, move, remove, creating cards under it,
  adding cards to a template) needs `configuration.write` on `templates`,
  not `cards.write`. Only the cards a call writes count, not those it
  refers to: a link is stored on its source card (on the card end when
  the other end is an external item), and a move or rank stays in the
  card's own container. `Cards` resolves the request before the lock from
  the card keys it is given, where a key no tree holds needs only
  `cards.write` (a card that does not exist is the domain's to refuse,
  with `CardNotFoundError`). Inside the write lock, where the cards cannot
  change, it checks again and refuses a template card the permits may not
  write. `rebalanceAll`, which rewrites template ranks too, always needs
  `configuration.write` on templates. Creating project cards from a
  template stays `cards.write`.
- The directory's own operations, and the functions hosts call without a
  directory, check with `demand`: `list` gives only the projects the
  caller's per-project permits let it read; `open` needs some permit on the
  project (reading it, writing cards, or changing configuration of any
  type, as a connector does without reading), and refuses a project the
  caller may do nothing in with the `ProjectNotFoundError` an unknown prefix
  gets, so it learns nothing of such projects; `openAsSystem` (read-only) and `replace` need
  no action; `create`, `clone` and `createProject` need `projects.create`;
  `rename` and `renameProject` need `configuration.write` on the project,
  `renameProject` from the permits of the handle it is given.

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
