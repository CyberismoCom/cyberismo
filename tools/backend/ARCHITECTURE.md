# backend architecture

The Hono HTTP adapter over `@cyberismo/data-handler`. The backend
authenticates and transports: it maps HTTP requests to `Workspace` calls and
results to JSON, and owns auth, the SSE event stream and static-site export.
It holds no project rules; the data-handler owns them.

## Structure

| Folder        | What it is                                                                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routes/<x>/` | One route module per URL area: `index.ts` Hono router whose handlers call the Workspace, `schema.ts` zod contract, optional `mapping.ts`.                  |
| `middleware/` | Auth and roles, project/workspace attach (`commandManager.ts`), tree, validation.                                                                          |
| `auth/`       | Providers behind the `AuthProvider` interface (`keycloak.ts`, `mock.ts`).                                                                                  |
| `common/`     | Shared request schemas and HTTP error mapping.                                                                                                             |
| root files    | `app.ts` wires routers; `main.ts`/`index.ts` start and export; `export.ts` static site and its card list and caches; `overlay.ts`; `types.ts`; `utils.ts`. |

## Dependencies

- May use `@cyberismo/data-handler` (package root only), `@cyberismo/model`, and `@cyberismo/mcp` (hosted in `routes/mcp/`). Never `@cyberismo/cli`.
- `@cyberismo/app` is a build-time input only: `build` copies `../app/dist` to `dist/public`, served by `app.ts`. `CYBERISMO_PUBLIC_DIR` overrides that directory; it is internal, set only by the `cyberismo-dev` binary (`tools/cli-bin`).
- Inside: `routes/` -> `middleware/`, `common/`, `types.ts`; `auth/` and `common/` import no route module; `app.ts` imports routers via `index.ts`.
- Enforced: `package.json` workspace dependencies (pnpm resolves only declared packages) and data-handler's `exports`. Inside rules are checked in review, not linted.

## Key concepts and invariants

- Backend for the app: a route returns what a screen reads, already combined. A handler parses its input, calls the Workspace and shapes the result. It may combine several data-handler results (pick fields, rename, nest, default empty values) but decides nothing. A fact about the project comes from the data-handler even when only one screen uses it, and a fact that takes several reads to decide is one data-handler read.
- `mapping.ts` holds a route module's response shaping, kept out of the router: data-handler results combined into the JSON the app reads or the static site publishes. No rules; it does not import `hono`.
- No `service.ts` layer: a call that only forwards to the Workspace belongs in the handler.
- Every route declares a minimum role; an identifier from a request is resolved against the project before use.
- Errors map to status codes in one place (`common/errors.ts`); client-facing errors stay generic.
- Adapter tests check mapping (status, shape, role) and do not re-test Workspace behaviour.

## Testing

- Domain rules are tested in data-handler, not here. A route test checks
  only what the route owns: it calls the right Workspace operation with the
  parsed arguments and answers with its result in the right shape, and a
  body that breaks the contract gets 400 from zod.
- Data-handler errors map to status codes in `test/errors.test.ts`, once,
  not per route.
- A role test belongs to a route only when it checks the route's own
  `requireRole`.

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
