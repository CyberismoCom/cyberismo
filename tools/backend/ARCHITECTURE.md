# backend architecture

The Hono HTTP adapter over `@cyberismo/data-handler`. The backend
authenticates and transports: it maps HTTP requests to `Workspace` calls and
results to JSON, and owns auth, the SSE event stream and static-site export.
It holds no project rules; the data-handler owns them.

## Structure

| Folder        | What it is                                                                                                                                   |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `routes/<x>/` | One route module per URL area: `index.ts` Hono router whose handlers call the Workspace, `schema.ts` zod contract, optional `mapping.ts`.    |
| `middleware/` | Authentication, project/workspace attach with the user's permits (`commandManager.ts`), tree, validation.                                    |
| `auth/`       | Providers behind the `AuthProvider` interface (`mock.ts`), and the authorization `AccessPolicy` (`policy.ts`).                               |
| `common/`     | Shared request schemas and HTTP error mapping.                                                                                               |
| root files    | `app.ts` wires routers; `main.ts`/`index.ts` start and export; `export.ts` static site and its card list and caches; `types.ts`; `utils.ts`. |

## Dependencies

- May use `@cyberismo/data-handler` (package root only), `@cyberismo/model`, `@cyberismo/node-common` (`/log`), and `@cyberismo/mcp` (hosted in `routes/mcp/`). Never `@cyberismo/cli`.
- `@cyberismo/app` is a build-time input only: `build` copies `../app/dist` to `dist/public`, served by `app.ts`. `CYBERISMO_PUBLIC_DIR` overrides that directory; it is internal, set only by the `cyberismo-dev` binary (`tools/cli-bin`).
- Inside: `routes/` -> `middleware/`, `common/`, `types.ts`; `auth/` and `common/` import no route module; `app.ts` imports routers via `index.ts`.
- Enforced: `package.json` workspace dependencies (pnpm resolves only declared packages) and data-handler's `exports`. Inside rules are checked in review, not linted.

## Key concepts and invariants

- Backend for the app: a route returns what a screen reads, already combined. A handler parses its input, calls the Workspace and shapes the result. It may combine several data-handler results (pick fields, rename, nest, default empty values) but decides nothing. A fact about the project comes from the data-handler even when only one screen uses it, and a fact that takes several reads to decide is one data-handler read.
- `mapping.ts` holds a route module's response shaping, kept out of the router: data-handler results combined into the JSON the app reads or the static site publishes. No rules; it does not import `hono`.
- No `service.ts` layer: a call that only forwards to the Workspace belongs in the handler.
- No route checks a role: data-handler checks what every operation needs (see Authorization). An identifier from a request is resolved against the project before use.
- Errors map to status codes in one place (`common/errors.ts`); client-facing errors stay generic.
- Adapter tests check mapping (status, shape, permits) and do not re-test Workspace behaviour.

## Logging

Entry points own logging; nothing else in the backend sets it up or prints
(`no-console` in eslint, `main.ts` exempt).

- `createServer` and `previewSite` never configure logging, and print
  nothing: they log where they listen (`info`, `Listening`, with `host` and
  `port`) and return the port, which the caller tells the user. `cyberismo app`
  sets up `logToSystemFolder` and prints the URL; a program that embeds the
  backend calls `logToStream` (or `logToSystemFolder`) before `createServer`.
- `main.ts`, the standalone server, calls `logToStream` at `LOG_LEVEL`
  (`info` when unset) and stops on an unknown level. Serving, its stdout
  carries only JSON log lines; skipped folders (`warn`) and projects that
  failed to load (`error`, one each) are records there, not printed, so a
  host that collects both streams gets each once. Its messages for people
  (the URL, startup failures) go to stderr. Exporting, it logs to stderr
  next to its messages (skipped folders, project errors, export warnings),
  which stay plain text.
- `middleware/request-id.ts`, the first middleware, gives each request a
  new ID, `XXXX-XXXX` in Crockford's base32 (`requestIdOf` of
  `@cyberismo/model`), answers it in `X-Request-Id`, and runs the rest of
  the request in `withLogContext({ requestId })`, so every record of the
  request carries it, MCP tool calls' included. An incoming `X-Request-Id`
  is never reused: it is logged as `ingressId`.
- `app.ts` logs each 5xx once at `error`: the error under `err`, with
  method, path and status, and an `AsciidoctorPdfError`'s diagnostics, which
  are never sent. A 4xx is answered, not logged.
- `attachProjectDirectory` opens the project and runs the rest of the
  request in `withLogContext({ project: prefix })`, so what opening it and
  a project's routes log carries `project`. It also puts the prefix on the
  Hono context, so a 5xx, logged outside, carries `project` too. Creating a
  project runs in the context of the new prefix. data-handler sets no
  project of its own for what a request runs.

## Authorization

The backend authenticates; data-handler authorizes (its `ARCHITECTURE.md`,
Authorization).

- `createAuthMiddleware` answers 401 without a user, and puts the user on
  the context as authenticated. With `OIDC_ISSUER` set, the server
  publishes the OAuth metadata MCP clients sign in by (RFC 9728), and a 401
  on `/mcp` points to it. That is for a host whose auth provider checks the
  issuer's tokens: the mock checks none.
- `auth/policy.ts` is the host's `AccessPolicy`: the `Permits` a user has in a
  project (`project(user, prefix)`) and outside any one project
  (`directory(user)`). `attachProjectDirectory` opens the user's workspace
  with `policy.project(...)`; the projects router hands
  `policy.directory(...)` to `create` and `clone`. On the two routes that
  create and change calculations (`auth/connector.ts`), a policy's
  `connectorRoutes(...)`, when it has one, answers for a connector
  (`kind: 'connector'`) in place of `project`; anyone else has `project`
  there too.
- The server has no rules or roles of its own: `createApp` and
  `createServer` require the host's policy (`allowAll` lets everyone do
  anything). Roles, read-only and who is exempt are the host's to decide,
  from inside the permits so that a changed answer applies at once; a
  host's auth provider may add fields of its own to the user for its policy
  to read. `UserInfo` says only who the user is, and `kind: 'connector'`
  for a service account, whose changes are recorded as a connector's.
  The mock users have roles of their own (`MockRole`), and `mockRolePolicy`
  (`auth/mock.ts`) gives each the actions of `MOCK_ROLE_GRANTS`, and a
  connector `configuration.write` on its routes; the development server and
  `cyberismo app` use it so that the app can be tried as each role.
  `AUTH_MODE=idp` is refused: signed-in users need a host's auth provider
  and policy.
- A route that writes a card by its key picks the facade of the card's
  container with `ws.cardsOf` (for a link, the card it is stored on), which
  needs `project.read`: `ws.cards` for a project card, needing
  `cards.write`, and `ws.templateCards` for a template card, needing
  `configuration.write`.
- A route that reads an upload into memory (card attachments) `demand`s
  the action of the operation it will call (`requirementOf` the facade's
  `addAttachments`) before reading the body, so a refusal does not hold
  the upload first; data-handler still checks it.
- A refusal is data-handler's `ActionDeniedError`, which
  `common/errors.ts` answers as 403 with code `permission-denied` and the
  action in `details`.
- The few endpoints that run no data-handler operation decide for
  themselves: `/api/config`, the OAuth metadata and the frontend are
  public; `/api/auth/*`, `/api/public-key` and the test reset (test builds
  only) need only a user; the projects list lists only the projects the
  policy lets the user read; the event stream and presence `demand`
  `project.read` of the user's permits in the project (the context's
  `permits`), and show a card's identities and presence to those who may
  change it: `cards.write` on a project card, `configuration.write` on a
  template card. A card the project does not hold now (removed, or the
  cards reloading) keeps the kind the stream last saw it have, and needs
  both actions if it never saw one. An open stream keeps those permits and asks them again at each message, so a
  policy taking writes away takes identities, presence and editing away at once, and losing `project.read` ends the stream; `/mcp` takes a user whose `policy.directory(...)` covers
  `cards.write`, offers every tool and every project the user may read,
  and data-handler refuses each call
  the user may not make in the project (see `@cyberismo/mcp`).
- The projects list tells the app what the user may do: each project
  carries the `actions` of `PROJECT_ACTIONS` that `policy.project(...)`
  allows, and the list the `actions` of `DIRECTORY_ACTIONS` that
  `policy.directory(...)` allows (`projects.create` only in multi-project
  mode). `multiProject` says whether the server is in that mode, to every
  user. The app shows only what these allow; they decide nothing, since
  data-handler checks every request. A project the policy lets the user
  change but not read is not listed, so the app offers nothing there,
  although the API takes those writes. The event stream keeps them
  current: `ready` carries the user's actions in the project, and when the
  heartbeat finds they changed it ends the stream with `rotating`, so the
  client reconnects with the new actions and current presence.
- The static export publishes what readers see. It builds the site with a
  policy that lets every project only be read and allows nothing outside
  them, so its project list says so. Routes that prepare a change to the
  configuration or reach the network (hubs, importable modules, module
  versions and update plans) are left out of it with `disableSSG()`.

## Testing

- Domain rules are tested in data-handler, not here. A route test checks
  only what the route owns: it calls the right Workspace operation with the
  parsed arguments and answers with its result in the right shape, and a
  body that breaks the contract gets 400 from zod.
- Data-handler errors map to status codes in `test/errors.test.ts`, once,
  not per route.
- What each operation needs is tested in data-handler. A route tests
  authorization only where it decides for itself (see Authorization).

## Known debt

- Cross-area and upward imports exist between route modules (no ticket yet). `routes/cards/` imports static-site helpers from `export.ts`, and `export.ts` builds the app from `app.ts`, so the two import each other.
- Some handlers still carry small rules that belong in data-handler:
  - the default display name of a new calculation (`routes/calculations/`);
  - the template-name check and the "no cards created" errors of the card create routes (`routes/templates/`, `routes/cards/`);
  - `'root'` meaning no parent (`routes/cards/`);
  - the link's ends from its direction via `linkEnds` in the link routes (`routes/cards/`);
  - the card-state lookup for the workflow graph (`routes/resources/`);
  - the tree's context and hidden-card choice for the app versus the static site (`routes/tree/`);
  - filling the hub cache before listing hubs or importable modules, and fetching the hubs after adding one (`routes/project/`).
- `mapping.ts` still decides what the data-handler should give: the static site's card data, i.e. the existence check before the card query and leaving hidden fields off (`getCardData`, `routes/cards/`); a module's card-key prefix with its fallback to the installed name (`toModuleInfo`, `routes/project/`); whether a hub module is imported (`getHubs`, `routes/project/`), which `modules.importable` already knows.
- Overlapping project reads: `GET /cards` returns the project's name, prefix, workflows and card types, and `GET /project` the settings view. They should become one project read from the data-handler; `getProject` and `getProjectInfo` open consistency windows only because of this.
- Fat routers (`routes/cards/index.ts`, `routes/resources/`) and rules leaking in via `Validate`.
