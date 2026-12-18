# node-common

Non-browser code shared by the Node packages (data-handler, cli, backend,
migrations, mcp). Browser code (app) must not import it.

## Layout

- One subpath export per tenant (`@cyberismo/node-common/log`). There is no root
  barrel and no `main`; consumers import the subpath they need.
- A tenant lives in `src/<name>/` with an `index.ts` as its public surface.
- Add a tenant only when two or more packages need the same Node-only code.

## Logging (`/log`)

Logging is process-wide and host-configured. A process entry point makes one
call that sets where logs go, following Cyberismo's rules for that kind of
host; library code calls `getLogger({ module: '...' })`.

- Local hosts (the CLI, and the app and MCP server it starts) call
  `logToSystemFolder`: one file per day in the operating system's log folder
  (via `env-paths`), at debug, plus stderr at the `-L` level. A process
  running past midnight moves to the new day's file. Files older than two
  weeks are deleted when logging starts and at each new day. Logs never go
  inside a project: `.logs` is gitignored so they never travelled with it, and
  a project may be read-only or not yet known at startup. `systemLogFile`
  and `systemLogFiles` give a day's file and the daily files there, for a
  reader such as `cyberismo logs`; `systemReportFile` gives the day's support
  report beside them (`cyberismo logs report`), which the cleanup leaves: a
  report is the user's, to delete.
- Hosts that collect output themselves (a server in a container, or a program
  that embeds the backend through `createServer`) call `logToStream`: JSON
  lines to stdout or to a stream they pass, at `info` unless given a level.
  `base` adds fields to every record, such as the name of the service. It
  never writes files. The backend's standalone server (`main.ts`) calls it at
  its `LOG_LEVEL`.

`withLogContext(bindings, fn)` adds `bindings` to every record logged while
`fn` runs, through what it awaits (AsyncLocalStorage, read by pino's
`mixin`), loggers made at import included. Nested contexts merge. An
operation on a project runs in `{ project: <prefix> }`; other bindings, such
as a request's id, go in the same way. A key the logger or the log call sets
wins, so no key is written twice. Outside any context a record carries only
what `setLogContext` bound. `addLogBindings(bindings)` adds to the current
context, for a host that learns part of it partway through, such as a
request's project; outside a context it does nothing.
`setLogContext(bindings)` binds them to every record of the process, for a
host that works on one project for its whole run (a CLI command); a
context's bindings win over them. Set either where work on a project starts:
a host's request, tool call or command, or library code that starts work no
request or command started for that project, such as data-handler opening a
folder's project or its resource watcher (see data-handler's
`ARCHITECTURE.md`).

The destinations mechanism (`configureLogging`) is internal; add a new host
kind as another function next to these two.

`LOG_LEVELS` and `isLogLevel` are the level names, for an entry point that
reads a level from a flag or the environment.

An error logged under `err` or `error` is written as pino's err serializer
writes it, with the userinfo of URLs (`//user:token@`) removed from every
string in it: message, stack, causes and own fields. A module source or a
hub location can carry credentials, and git and fetch quote it in their
errors. Text the caller puts elsewhere in a record, such as its message,
is the caller's to redact, with `redactUserinfo`.

The rule for data-handler, backend, mcp and migrations:

- emit application logs through `getLogger` only;
- never write to `console` or `process.stdout`/`process.stderr`;
- hand information meant for the user back to the caller (return value or
  thrown error); the entry point prints it;
- never choose a log destination and never read logging configuration from env
  or flags. Only process entry points set up logging.

In data-handler, backend (all but its entry point `main.ts`), mcp and
migrations, eslint's `no-console` enforces the second point. The one
exception is a report template's `{{log}}`, which data-handler writes to
stderr for the report's author.

A logger obtained before `configureLogging` works afterwards: the handle
resolves the current destinations on every call. Unconfigured, logging is a
no-op. Setting up logging again replaces all destinations and closes the files
it had opened. A file destination creates its folders. When its file cannot be
opened, at the start or at a new day, the destination stays quiet while the
others still log, and retries at most once a minute.
