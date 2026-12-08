# backend architecture

The Hono HTTP adapter over `@cyberismo/data-handler`. The backend
authenticates and transports: it maps HTTP requests to `Workspace` calls and
results to JSON, and owns auth, the SSE event stream and static-site export.
It holds no project rules; the data-handler owns them.

## Structure

| Folder        | What it is                                                                                                                                                                                               |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routes/<x>/` | One route module per URL area: `index.ts` Hono router whose handlers call the Workspace, `schema.ts` zod contract, optional `mapping.ts`.                                                                |
| `middleware/` | Authentication, project/workspace attach with the user's permits (`commandManager.ts`), tree, validation.                                                                                                |
| `auth/`       | Providers behind the `AuthProvider` interface (`keycloak.ts`, `mock.ts`), and the authorization `AccessPolicy` (`policy.ts`).                                                                            |
| `common/`     | Shared request schemas and HTTP error mapping.                                                                                                                                                           |
| root files    | `app.ts` wires routers; `main.ts`/`index.ts` start and export; `export.ts` static site and its card list and caches; `instance-settings.ts` the freeze of the instance settings; `types.ts`; `utils.ts`. |

## Dependencies

- May use `@cyberismo/data-handler` (package root only), `@cyberismo/model`, and `@cyberismo/mcp` (hosted in `routes/mcp/`). Never `@cyberismo/cli`.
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

## Authorization

The backend authenticates; data-handler authorizes (its `ARCHITECTURE.md`,
Authorization).

- `createAuthMiddleware` answers 401 without a user, and puts the user on
  the context as authenticated.
- `auth/policy.ts` is the host's `AccessPolicy`: the `Permits` a user has in a
  project (`project(user, prefix)`) and outside any one project
  (`directory(user)`). `attachProjectDirectory` opens the user's workspace
  with `policy.project(...)`; the projects router hands
  `policy.directory(...)` to `create` and `clone`. `createApp` takes the
  policy, `defaultPolicy` unless given.
- `rolePolicy`: a reader may take `project.read`, an editor also
  `cards.write` and `projects.create`, and an admin every action. A
  connector may take `configuration.write`, but `attachProjectDirectory`
  gives it the policy's permits only on the two routes that create and
  change calculations (`auth/connector.ts`), and nothing elsewhere; so a
  freeze stops it as it stops anyone else.
- `withFreeze(policy, freeze)` wraps a policy: a project the freeze makes
  read-only, or every project while the whole instance is, lets anyone
  only read it, and outside any one project allows only reading. Those
  the wrapped policy lets take `settings.write` outside any project keep
  what it gives them: they are how a freeze gets lifted. The freeze is
  asked at each check.
- `defaultPolicy` is `rolePolicy`. A host freezes projects of its own by
  giving `createServer` (or `createApp`) `withFreeze(defaultPolicy, freeze)`,
  or its own policy so wrapped; the server has no other source of freezes
  besides the instance settings.
- Instance settings: a host gives `createApp` (and `createServer`) an
  `InstanceSettingsStore` as `settings`. Then whatever policy is in use is
  wrapped with `withFreeze` by the settings' read-only switches
  (`instance-settings.ts`), which are read from the settings last seen:
  again after each change through `PUT /api/settings`, and on a check once
  they are older than ten seconds, keeping the last seen while the store
  fails. `GET`/`PUT /api/settings` are mounted only with a store; data-handler
  demands `settings.write` for both. The project list reports
  `settings.write` only with a store.
- Notices: `GET /api/notices[?project=]` is mounted when the host gives
  `notices` (a `HostNoticeProvider`), a settings store, or both; any user
  gets the instance's notices, and a project's only if the policy lets them
  read it (data-handler's `noticesFor`). The app reloads them on focus and
  every minute; nothing pushes them.
- `/api/config` says which of these the server offers in `features`
  (`settings`, `notices`; `AppConfig` in `@cyberismo/model`).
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
  `permits`), and show identities and presence to those who may take
  `cards.write` or `configuration.write`, since either changes cards
  (project cards and template cards). An open stream keeps those permits and asks them again at each message, so a
  freeze takes identities, presence and editing away at once, and losing `project.read` ends the stream; `/mcp` takes a user whose `policy.directory(...)` covers
  `cards.write` (editors and admins by `defaultPolicy`, only admins while
  the instance is frozen) and offers every tool, and data-handler refuses
  each call the user may not make in the project, so a frozen project is
  read but not changed there (see `@cyberismo/mcp`).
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
