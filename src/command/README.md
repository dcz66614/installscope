# Command parser (P044-T003)

Entry point: `parseCommand(input: InstallScopeInputV1): ParseOutcome<CommandAst>`
in `src/command/index.ts`. The result is either a manager-specific AST
(`NpmAst` / `PnpmAst` / `UvAst`) or a structured failure
`{ ok: false, ruleId, reason, manager? }`. Parsing never throws and never
guesses — anything outside the grammar below is a failure the resolver
carries into `unknownReasons`.

## Layers

| File | Owns |
|---|---|
| `lexer.ts` | Tokenization (`tokenizeCommand`, `tokenizeArgv`), shared flag parser (`parseFlags`), `ParseOutcome` type |
| `npm.ts` | `parseNpmTokens` |
| `pnpm.ts` | `parsePnpmTokens` |
| `uv.ts` | `parseUvTokens` |
| `index.ts` | `parseCommand` dispatcher + re-exports |

## Supported grammar (PROJECT_BOOK.md §6 — the only authority)

```
npm install|i|add [pkgs...] [-g|--global] [--prefix <path>] [--workspace|-w <v>]...
npm ci [--prefix <path>] [--workspace|-w <v>]...
npm update [pkgs...] [-g|--global] [--prefix <path>] [--workspace|-w <v>]...

pnpm install|i [--lockfile-only] [--ignore-workspace]
pnpm add <pkg>... [-g|--global] [-w|--workspace] [--lockfile-only] [--ignore-workspace]
pnpm update|up [pkgs...] [-g|--global] [--lockfile-only] [--ignore-workspace]

uv add <pkg>... [--dev] [--optional <g>] [--group <g>] [--package <n>]
    [--project <path>] [--python <spec>] [--active] [--system]
    [--no-sync] [--frozen] [--locked]
uv sync [--active] [--system] [--python <spec>] [--project <path>]
    [--group <g>] [--optional <g>] [--package <n>] [--all-packages]
    [--check] [--frozen] [--locked]
uv lock [--check] [--upgrade] [--python <spec>] [--project <path>]
uv pip install <pkg>... [-r <f>]... [-e <path>]... [--python <spec>]
    [--system] [--target <path>] [--prefix <path>] [--break-system-packages]
uv pip sync <file>... [-r <f>]... [--python <spec>] [--system]
    [--target <path>] [--prefix <path>] [--break-system-packages]
uv tool install <tool>... [--python <spec>] [--with <pkg>]... [--from <pkg>]
    [--force] [--reinstall]
uv tool upgrade [<tool>...] [--all] [--python <spec>] [--force] [--reinstall]
```

Also supported:

- `argv` dialect (pre-split tokens; bare operator tokens rejected).
- `--flag=value` and attached short values (`-wfoo`, `-w=foo`).
- `--` separator (everything after it is positional).
- uv global `--project` / `--python` before the subcommand.
- PowerShell leading `&` call operator (stripped).

## Deliberate narrowings (fail-closed, not bugs)

- **Only the flags listed above are accepted.** Any other flag
  (`--save-dev`, `--save-exact`, `--dry-run`, `--frozen-lockfile`,
  `--dir`, `uv --offline`, …) is `command.unknown-flag` → UNKNOWN.
  The grammar can be widened later by a fix task; it must never be
  widened silently by guessing.
- **`-w` means different things per manager**: npm `-w` takes a value
  (workspace name/path); pnpm `-w` is a boolean (workspace root). The
  parsers deliberately differ here.
- **npm `ci` takes no packages and no `-g`.** `pnpm install` takes no
  packages and no `-g`. `pnpm add`, `uv add`, `uv tool install`,
  `uv pip install` require at least one package (or `-r`/`-e` for pip).
- **Contradictory scopes fail closed**: npm `-g` + `--workspace`,
  npm `--prefix` + `--workspace`, pnpm `-g` + `-w`/`--lockfile-only`/
  `--ignore-workspace`, uv `--active` + `--system`, uv `--python` /
  `--project` given both globally and on the subcommand.
- **`pnpm --filter` / `-F` is always rejected** (`pnpm.filter-unsupported`).
- **Shell constructs are rejected, not executed or emulated**: `&&`,
  `;`, `|`, `>`, `<`, `$(...)`, backticks, `$VAR`, `${VAR}`, `~` at
  token start, `#` comments, unquoted globs (`* ? [`), unterminated
  quotes, multi-line strings. `shell.compound-command` is the rule ID
  cited by example fixture C003 — keep it stable.
- **Flags must come after the action verb** for npm/pnpm
  (`npm --prefix /x install` is UNKNOWN). uv is the exception: global
  `--project` / `--python` may precede the subcommand.

## Rule IDs emitted by this module

| ID | Meaning |
|---|---|
| `shell.compound-command` | `&& ; \| > < ( ) { }`, backticks, multi-line, `@(`/`@{` (PS), argv operator tokens |
| `shell.variable-expansion` | `$VAR`, `${VAR}`, `$(...)`, `~` at token start |
| `shell.unterminated-quote` | unterminated `'` / `"` span |
| `shell.empty-command` | empty command / empty argv |
| `shell.ambiguous-tokenization` | control chars, dangling escape, unquoted glob, empty argument |
| `shell.comment` | `#` at token start |
| `command.unknown-manager` | first token is not `npm` / `pnpm` / `uv` |
| `command.unknown-action` | unsupported subcommand (incl. missing subcommand) |
| `command.unknown-flag` | flag outside the supported subset |
| `command.missing-flag-value` | value flag without a usable value |
| `command.duplicate-flag` | non-repeatable value flag given twice |
| `command.unexpected-argument` | e.g. packages after `npm ci` / `pnpm install` |
| `command.missing-argument` | e.g. `pnpm add` with no package |
| `command.conflicting-scope` | contradictory scope flags |
| `command.conflicting-environment` | uv `--active` + `--system` |
| `command.missing-argv` | `argv` dialect with no argv array |
| `command.parse-failure` | last-resort guard (parser bug → UNKNOWN, never throw) |
| `pnpm.filter-unsupported` | any `--filter` / `-F` token |

Existing fixture rule IDs are untouched: `shell.compound-command`
(C003), `pnpm.workspace-member-add`, `pnpm.shared-lockfile`,
`npm.global-install`, `uv.tool-install`, `uv.tool-dir`,
`uv.project-add`, `uv.project-environment`,
`pnpm.python-integration-unsupported` (C001–C006) are resolver-level
IDs owned by T005–T007 and are not renamed or redefined here.
