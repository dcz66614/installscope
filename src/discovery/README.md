# Discovery (P044-T004)

Read-only workspace / project discovery for the resolver layer
(T005–T007). Implements PROJECT_BOOK.md §10.2, §6.4 and §5.2.

## Entry points

| Function | File | Returns |
|---|---|---|
| `discoverNodeWorkspace(cwd, { platform })` | `nodeWorkspace.ts` | Nearest `package.json`, workspace root, per-manager membership, member list, lockfiles, pnpm Python-integration flag |
| `discoverPythonProject(cwd, { platform, environment })` | `pythonProject.ts` | Nearest uv project / `[tool.uv.workspace]` root, member list, `uv.lock`, project environment (`.venv` / `UV_PROJECT_ENVIRONMENT`) |
| `readNpmrcChain({ cwd, platform, environment, explicitConfigFiles })` | `config.ts` | Whitelisted `.npmrc` keys (`prefix`, `globalconfig`) in npm precedence |
| `resolvePnpmGlobalDirs(environment, platform, { cwd, explicitConfigFiles })` | `config.ts` | pnpm `globalDir` / `globalBinDir` (config file → `PNPM_HOME` → `XDG_DATA_HOME` → home default) |
| `resolveUvEnvironment(environment, platform, { cwd })` | `config.ts` | `VIRTUAL_ENV`, `CONDA_PREFIX`, `UV_PYTHON`, `UV_TOOL_DIR`, `UV_TOOL_BIN_DIR` from the snapshot |
| `scanPnpmPythonIntegration({ workspaceRoot, packageRoot, memberDirs })` | `pythonProject.ts` | Whether a pnpm workspace contains Python integration markers |

All results carry `unknown: DiscoveryUnknown[]` (structured
`{ ruleId, reason }`, never a throw) plus `reasons`, `evidencePaths`
and `assumptions`. An empty `unknown` means every reported fact was
proven; resolvers must treat a non-empty `unknown` as fail-closed.

## Hard rules

- **Ancestor chain only.** Discovery walks from the cwd upward to the
  filesystem root. It never recurses a repository, never lists a whole
  tree, and never reads source files. Workspace members are listed by
  reading at most one directory level per glob (its static prefix).
- **No symlink following out of the repo.** The cwd is canonicalised
  with `realpath`. A symlinked marker file (`package.json`,
  `pnpm-workspace.yaml`, `pyproject.toml`) is never read — it is
  UNKNOWN. A symlinked candidate member directory is resolved and kept
  only when its real target stays inside the workspace root.
- **Supported glob subset only** (`common.ts`): literal segments, `*`
  (one segment), `**` (any depth). Negation (`!`), braces, brackets,
  `?`, extglob, backslashes, absolute patterns and `..` segments are
  unsupported and yield UNKNOWN, never a guessed match. One unsupported
  pattern makes the whole declaration's membership unprovable — an
  unevaluated pattern may exclude or include the package — even when
  another pattern matches.
- **Per-manager workspace rules.** npm reads `package.json#workspaces`
  (array or `{ packages: [...] }`) and ignores
  `pnpm-workspace.yaml`; pnpm reads `pnpm-workspace.yaml#packages` and
  ignores `package.json#workspaces`. Both declarations at one root with
  different globs is reported as `workspaceDeclarationConflict` and
  membership is resolved separately per manager — it is not by itself
  UNKNOWN. Multiple competing workspace roots that both claim the
  package, and a cwd inside a workspace but outside any package, are
  UNKNOWN.
- **pnpm Python integration is out of scope** (§5.2): `python.enabled:
  true` in `pnpm-workspace.yaml`, a `pyproject.toml` at the workspace
  root / member root, or a `pylock.toml` sets `pnpmPythonIntegration`
  and adds UNKNOWN. `sharedWorkspaceLockfile: false` is likewise
  UNKNOWN.
- **uv project vs pip environments are kept apart** (§6.3):
  `discoverPythonProject` reports the project environment (`.venv` /
  `UV_PROJECT_ENVIRONMENT`) and separately reports `VIRTUAL_ENV` /
  `CONDA_PREFIX` as known facts for the `uv pip` resolver. Project
  operations never use `VIRTUAL_ENV`.
- **Config whitelist only** (§10.3, §14): `.npmrc` parsing keeps only
  `prefix` and `globalconfig`; every other value (auth tokens,
  passwords, registry credentials, …) is discarded during parsing and
  never retained. No `.env` files, SSH keys, credentials or full PATH
  are ever read. All environment values come from the caller's
  snapshot — `process.env` is never consulted.
- **Relative values are resolved explicitly and recorded.**
  `UV_PROJECT_ENVIRONMENT` resolves against the project root;
  relative `.npmrc` / pnpm values resolve against their file's
  directory; relative env paths resolve against the cwd. Each such
  resolution is recorded in `assumptions`.

## Known limitations (deferred, not guessed)

- A relative `UV_PROJECT_ENVIRONMENT` is resolved against the project
  root; uv's own resolution base for this variable is not pinned by the
  frozen spec, so the assumption is surfaced for the resolver/report.
- uv tool-dir platform defaults are only derived on Linux/macOS
  (`$XDG_DATA_HOME/uv/tools` or `$HOME/.local/share/uv/tools`,
  `$HOME/.local/bin`). On Windows the defaults need `%LOCALAPPDATA%`,
  which is not whitelisted, so explicit `UV_TOOL_DIR` /
  `UV_TOOL_BIN_DIR` are required there; anything else is UNKNOWN.
  (macOS secondary sources disagree between `~/.local/share/uv/tools`
  and `~/Library/Application Support/uv/tools`; the former — validated
  against a recent uv install — is used and the choice is recorded
  here, not hidden.)
- pnpm's global `config.yaml` is only read when the caller names it
  explicitly (`explicitConfigFiles`); its location is not probed.
- `npm prefix` has no provable default from the snapshot: when no
  `.npmrc` states a prefix, the prefix is simply absent (the resolver
  reports UNKNOWN for global targets that need it).
- Member listing reads each listed member's manifest only for its
  `name`; a member whose manifest is unreadable is still listed, with
  no name.
