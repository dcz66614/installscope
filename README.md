# InstallScope

Explains where a package-manager install command would land (npm / pnpm /
uv) — without executing anything.

> **Status:** P044-T001–T013 implemented and frozen at the FIX-R4
> freeze (SPEC 1.0.4; the frozen source commit and ZIP SHA-256 are
> recorded in `../08_release/RELEASE_IDENTITY.md` — the hash cannot
> be written inside the frozen tree itself). Lexer/parser,
> discovery, resolvers, effects/report schema, CLI (text/JSON/HTML),
> UI (T010), and the fixture verifier (T011) are all built. See
> `docs/ENVIRONMENT_LOCK.md` for the locked build environment and
> `../08_release/RELEASE_NOTES.md` for known limitations — notably,
> win32/darwin resolver paths are unit-tested only (never run live on
> this Linux VM) and the CLI has no `--platform` flag, so this build
> only analyzes for the platform it runs on.

## Quick start

```bash
npm ci
npm run typecheck
npm run build
npm test
npm run test:e2e
npm run verify:fixtures
```

## CLI

```bash
# Explain where an install command would land (read-only; nothing runs)
node bin/installscope.js analyze --cwd ./packages/api --command "pnpm add zod" --shell posix-simple

# JSON report to a file (validated against the frozen schema first)
node bin/installscope.js analyze --cwd ./apps/web --command "npm install -g @google/gemini-cli" --format json --out ./installscope-report.json

# Re-render a saved report as a static HTML page (no remote resources)
node bin/installscope.js report --input ./installscope-report.json --format html --out ./installscope-report.html

# Demo over the built-in synthetic layouts from tests/fixtures
node bin/installscope.js demo

# Full usage
node bin/installscope.js --help
```

Exit codes: `0` success — including an `UNKNOWN` analysis verdict,
which is a valid product result, not an error; `1` runtime failure
(unreadable cwd/input, malformed report JSON, unwritable `--out`,
demo fixture failure, internal error — never exits 0 while silently
failing to write `--out`); `2` usage / argument error.

Hard rules: the CLI never spawns a package manager, never accesses the
network, and never writes to the analyzed repository — the only file
write is the user-explicit `--out` path. HTML output escapes all
user-controlled strings.

## Scripts

| Script | Purpose |
|---|---|
| `dev` | Vite dev server on 127.0.0.1 |
| `typecheck` | `tsc --noEmit` |
| `build` | `tsc --noEmit && vite build` |
| `test` | Vitest unit tests |
| `test:e2e` | Playwright E2E tests (owned by T011) |
| `verify:fixtures` | Fixture verifier (owned by T011): 45 layouts / 137 commands, run under `unshare -rn` for the network-isolation proof |
| `verify:release` | Strict freeze-package validator (implemented in FIX-R1, P3-R1-03): verifies `SOURCE_MANIFEST.csv` + `SHA256SUMS.txt` + `source-release.zip` in `../04_source/` against each other; missing records are FAIL, never SKIP. Run from the source tree it defaults to the release package that contains this tree; from an independently extracted copy pass `--dir <release-dir>` (see `../08_release/HOW_TO_REPRODUCE.md`) |
| `preview` | Preview the production build on 127.0.0.1:4173 |

## Rules (frozen, PROJECT_BOOK.md / IMPLEMENTATION_PLAN.md)

- Read-only analysis: never execute installs, never spawn `child_process`,
  never access the network at runtime.
- If the install target cannot be proven, return `UNKNOWN` — never guess.
- License: MIT. Third-party notices: see `THIRD_PARTY_NOTICES.md`.
