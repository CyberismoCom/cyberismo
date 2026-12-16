# cli architecture

The `cyberismo` command-line adapter (Commander). It parses arguments, opens a
project through `@cyberismo/data-handler`, calls the `Workspace` API and prints
the result. It also hosts the backend (`app`, `export`, `preview`). It holds no
project rules; those live in data-handler.

## Structure

| Folder / file     | What it is                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `commands/`       | One file per top-level verb: a `registerX(program)` plus its action.                                                      |
| `lib/`            | CLI plumbing: `program.ts`, `args.ts`, `errors.ts` (`onProject`), `output.ts`, `prompts.ts`, `open.ts`, `log-records.ts`. |
| `install-skills/` | Logic behind `install-skills`; `commands/install-skills.ts` is its wrapper.                                               |
| root files        | `index.ts` builds the program; `options.ts` option types; `update-plan-lines.ts` plan renderer.                           |

## Dependencies

- May use `@cyberismo/data-handler` (root entry, not `utils/*` deep paths), `@cyberismo/model`, `@cyberismo/assets`, and `@cyberismo/backend` for hosting only (`app`, `export`, `preview`).
- Never `@cyberismo/mcp` or `@cyberismo/app`.
- Inside: `commands/` -> `lib/`; `lib/` imports no command; a command does not import another command.
- Enforced: `package.json` workspace dependencies (pnpm resolves only declared packages). The rest is checked in review.

## Key concepts and invariants

- Adapter only: arguments in, Workspace call, output out. No business rules, defaults or orchestration.
- Project access goes through `onProject` and the public Workspace API, never `Checkout` or `state/`.
- Logging is set up once, in a `preAction` hook, before any command opens a project (`logToSystemFolder`, stderr at `-L`). stdout carries only command output and the MCP protocol: an operation's warnings go to stderr as `Warning: …` lines (`printWarnings`), and `cyberismo mcp` relies on the packages under it never printing rather than redirecting the console.
- The `preAction` hook binds the project's prefix to every record of the command (`setLogContext`), read from its configuration before opening it, so a command's failure is logged with the project. `app`, `mcp`, `create project` and `logs` bind none: the first two serve a folder that need not be the current folder's project and bind each project they open, the third makes another project, and `logs` does no work on a project. `logs` and `logs report` log no 'Command started' record, which would otherwise be the newest record they list. `cyberismo logs` reads the daily files of the system log folder (node-common's `systemLogFiles`) from the end and prints the project's records, one JSON object per line, oldest first; records are matched by prefix, so copies of a project share them; in a project whose configuration cannot be read both commands fail rather than show other projects' records. `logs report` writes them for support with versions and the project's modules to the day's report file in the log folder (`systemReportFile`). Both replace URL credentials with `***`.
- Help text is a contract: refresh `test/help.txt` when it changes.
- Adapter tests check mapping (args, Workspace call, printed output, exit code), not domain behaviour.

## Known debt

- Commands import actions from other commands (`app`/`validate`, `create`/`module`); deep imports of data-handler `utils/*` (8 sites).
- Rules in the adapter: `validate.ts`, `module.ts`, `create.ts` reach for data-handler classes and constants (no ticket yet).
