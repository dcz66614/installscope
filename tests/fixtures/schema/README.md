# Fixture contract (P044-T002, frozen)

Corpus target (PROJECT_BOOK.md §13.3, IMPLEMENTATION_PLAN.md §9.1–9.2):
45 synthetic layouts (L01–L45) and 137 command fixtures (C001–C137);
93 supported, 44 deliberately unsupported / ambiguous. T011 owns the full
corpus; this directory freezes the **format** and ships examples only.
(P044-T012 FIX-R01/R02 grew the corpus from 40 / 100 / 80 / 20;
P044-FIX-R1 grew it to 45 / 119 / 88 / 31; P044-FIX-R2 grew it to
45 / 126 / 92 / 34; P044-FIX-R3 grew it to 45 / 128 / 93 / 35;
P044-FIX-R4 grew it to 45 / 137 / 93 / 44; see
`tests/fixtures/golden/GOLDEN_INDEX.md` for the history.)

## Layout fixture — `tests/fixtures/layouts/L<nn>-<slug>.json`

```jsonc
{
  "schemaVersion": "installscope.fixture-layout/v1",
  "layoutId": "L17",
  "description": "pnpm JS workspace: root + apps/web + packages/api",
  "files": {
    // layout-relative path -> file content, or null for a directory marker
    "package.json": "{ \"name\": \"repo\", \"private\": true }",
    "pnpm-workspace.yaml": "packages:\n  - \"apps/*\"\n  - \"packages/*\"\n",
    "pnpm-lock.yaml": "",
    "node_modules": null,
    "apps/web/package.json": "{ \"name\": \"@repo/web\" }",
    "packages/api/package.json": "{ \"name\": \"@repo/api\" }"
  }
}
```

Rules:

- Only manifest / config text the analyzer is allowed to read. Never source
  code, never credentials, never real user paths (synthetic root `/work/...`).
- `null` marks a directory (e.g. `node_modules`, `.venv`); a string is file
  content (empty string for an empty file).
- Layout IDs follow the plan §9.1 bands: L01–L08 single npm package,
  L09–L16 npm workspaces, L17–L24 pnpm workspaces, L25–L32 uv projects,
  L33–L36 uv tool dirs, L37–L40 mixed / conflict / unsupported,
  L41–L45 pnpm install-layout keys (P044-T012 FIX-R01).

## Command fixture — `tests/fixtures/commands/C<nnn>-<slug>.json`

```jsonc
{
  "schemaVersion": "installscope.fixture-command/v1",
  "fixtureId": "C001",
  "layoutId": "L17",
  "input": {
    // a full InstallScopeInputV1 (see docs/API_CONTRACT.md)
    "schemaVersion": "installscope.input/v1",
    "cwd": "/work/repo/packages/api",
    "command": "pnpm add zod",
    "shellDialect": "posix-simple",
    "platform": "linux",
    "managerVersion": "10.0.0",
    "environment": {}
  },
  "expected": {
    "verdict": "DETERMINATE",
    "targetKind": "WORKSPACE",
    "targetPath": "/work/repo/node_modules/.pnpm",
    "manifestEffects": [
      { "path": "/work/repo/packages/api/package.json", "effect": "WILL_WRITE" }
    ],
    "lockfileEffects": [
      { "path": "/work/repo/pnpm-lock.yaml", "effect": "MAY_WRITE" }
    ],
    "paths": [
      { "kind": "workspace-root", "path": "/work/repo", "status": "DETERMINATE" },
      { "kind": "package-root", "path": "/work/repo/packages/api", "status": "DETERMINATE" },
      { "kind": "install-tree", "path": "/work/repo/node_modules/.pnpm", "status": "DETERMINATE" },
      { "kind": "lockfile", "path": "/work/repo/pnpm-lock.yaml", "status": "DETERMINATE" },
      { "kind": "manifest", "path": "/work/repo/packages/api/package.json", "status": "DETERMINATE" }
    ],
    "directoryEffects": [
      { "path": "/work/repo/node_modules/.pnpm", "effect": "WILL_WRITE" }
    ],
    "ruleIds": ["pnpm.workspace-member-add", "pnpm.shared-lockfile"]
  }
}
```

Rules:

- `input` must validate as `InstallScopeInputV1` (environment whitelist
  enforced; PATH / tokens / passwords rejected).
- `expected.verdict` is `DETERMINATE` or `UNKNOWN`.
- `expected.targetPath` is **required** iff verdict is `DETERMINATE` and
  **forbidden** iff verdict is `UNKNOWN` (fail-closed; no guessed path).
- `expected.targetKind` uses the frozen `TargetKind` enum. An UNKNOWN
  verdict does not force `targetKind: "UNKNOWN"`: the kind may be known
  while the exact path is unproven.
- `manifestEffects` / `lockfileEffects` are `{ path, effect }` pairs with
  `effect` from the frozen `FileEffect` enum.
- `paths` is the full report paths set: `{ kind, path?, status }`
  entries, where `path` is required iff status is `DETERMINATE` and
  forbidden iff status is `UNKNOWN` (same fail-closed rule as
  `targetPath`). `directoryEffects` is the non-manifest/non-lockfile
  file effects (install tree, global bin dir, `--target` directory),
  as `{ path, effect }` pairs. Both are part of the golden label since
  P044-FIX-R1 (the R1 blind spot: the oracle never checked them).
- `ruleIds` is a non-empty list of resolver rule identifiers (registry
  owned by T005–T007; IDs must stay stable once a fixture cites them).
- No `confidence` / `score` field anywhere in a fixture.

## Golden truth

`tests/fixtures/golden/` is owned by the independent oracle (T011). Golden
values live inside each command fixture's `expected` block; they must be
written independently of resolver code and reviewed by a separate session.
Never regenerate `expected` from an implementation's output.

## Validation

`validateLayoutFixture` / `validateCommandFixture` in `fixture.ts`
(structural checks only, no new dependency). `tests/domain/fixtures.test.ts`
validates every example fixture in this tree.
