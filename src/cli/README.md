# `src/cli/` — InstallScope CLI (P044-T009)

Implements `installscope analyze | report | demo`
(PROJECT_BOOK.md §11.3; IMPLEMENTATION_PLAN.md §5 "P044-T009").
Entry point: `bin/installscope.js` (plain JavaScript; see below).

## Files

| File | Role |
|---|---|
| `main.ts` | Dispatcher, help text, exit-code contract. |
| `args.ts` | Pure argv parsing (Node built-ins only, no commander). |
| `analyze.ts` | `analyze`: builds the input, calls the frozen `buildReport`, validates the report against the frozen schema, renders text/JSON, writes `--out`. |
| `reportCommand.ts` | `report`: reads + JSON-parses + schema-validates a saved report, re-renders text/JSON/HTML. |
| `demo.ts` | `demo`: materializes the built-in synthetic layouts from `tests/fixtures/layouts/`, runs the six command cases (C001–C006), prints a text summary. |
| `format.ts` | Pure text / JSON / HTML renderers. HTML is a static page with inline CSS only — no remote fonts/scripts, every user-controlled string escaped. |
| `environment.ts` | Bridges `process.env` into the whitelisted environment snapshot (`ENVIRONMENT_WHITELIST` only; PATH/tokens/credentials never copied). The analyzer itself never reads `process.env`. |
| `errors.ts` | `CliError` (exit code attached) and the injectable `CliIo` streams. |
| `resolve-ts-hooks.mjs` | Node module-resolution hook used only by `bin/installscope.js` (see below). |

## How the CLI runs without a build step

The source tree is TypeScript with bundler-style `.js` import specifiers,
and `npm run build` is `tsc --noEmit && vite build` (emits no JS).
`bin/installscope.js` therefore runs the TypeScript directly on Node 24's
built-in type stripping, registering `resolve-ts-hooks.mjs` first: the hook
rewrites a relative `.js` specifier to its `.ts` sibling when no `.js`
file exists on disk. Bare specifiers (npm packages) and real `.js` files
pass through untouched. The hook is registered once, before the CLI
module is imported, and is never used by the analyzer itself.

`demo.ts` imports the frozen layout-fixture validator from
`tests/fixtures/schema/fixture.ts` — the validator is the contract for
the layout format, so the demo reuses it instead of re-implementing the
check. That is the only `src/` → `tests/` import in the product.

## Exit codes

| Code | Meaning |
|---:|---|
| 0 | Success — including an UNKNOWN analysis verdict (a valid product result, not an error). |
| 1 | Runtime failure: unreadable cwd, unreadable / malformed / invalid report input, unwritable `--out`, demo fixture failure, internal error. Never exits 0 while silently failing to write `--out`. |
| 2 | Usage / argument error: unknown subcommand or flag, missing required option, invalid `--shell` / `--format` value. |

## Hard rules (enforced here, not just documented)

- The CLI never spawns a package manager, never accesses the network,
  never writes to the analyzed repository. The only file write any
  subcommand performs is the user-explicit `--out` path.
- `analyze` validates its report with `validateInstallScopeReport`
  before writing it (JSON or text); an internally invalid report exits 1
  instead of being emitted.
- `report` validates its input file the same way before rendering.
- HTML output escapes all user-controlled strings (see `escapeHtml` in
  `format.ts`); the page contains no `<script>`, no `<link>`, no remote
  resource.
