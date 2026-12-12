# API Contract — InstallScope (P044, SPEC 1.0.4, frozen by T002, amended by FIX-R1 + FIX-R2 + FIX-R3 + FIX-R4)

Source of truth: `PROJECT_BOOK.md` §11. This document is the human-readable
form of the frozen TypeScript contracts in `src/domain/types.ts` and the
runtime validators in `src/domain/schema.ts`. If this document and the code
disagree, the code wins and this document must be fixed by a contract-change
task — downstream tasks (T003–T013) must not silently invent fields.

## 1. Input — `InstallScopeInputV1`

`schemaVersion` is exactly `"installscope.input/v1"`.

| Field | Type | Required | Notes |
|---|---|---|---|
| `schemaVersion` | `"installscope.input/v1"` | yes | literal |
| `cwd` | `string` | yes | non-empty; normalized working directory |
| `command` | `string` | yes | non-empty; the single command text to explain |
| `shellDialect` | `"posix-simple" \| "powershell-simple" \| "argv"` | yes | how `command`/`argv` should be tokenized |
| `argv` | `string[]` | no | pre-split argv form (used with dialect `"argv"`) |
| `platform` | `"win32" \| "linux" \| "darwin"` | yes | target platform of the paths |
| `managerVersion` | `string` | no | e.g. `"10.0.0"` for pnpm; must be a semver-shaped version string (`X.Y.Z`, optional prerelease/build suffix); a non-semver value (e.g. `"banana"`, `"1.0"`) fails input validation and the analysis degrades to a well-formed UNKNOWN report naming the bad value — it is never silently accepted. A well-formed version **does** change reported paths where the layout is version-sensitive: version profiles are pinned in SPEC 1.0.4 (see §9.1) — npm 6–11, pnpm 9–12, uv 0.5.0–0.9.x. The sharpest cases are the pnpm global bin dir (pnpm 11+ puts executables in `PNPM_HOME/bin`, pnpm ≤10 directly under `PNPM_HOME`) and the pnpm global package store root (pnpm 11+ → `globalDir/v11`, pnpm 9/10 → `globalDir/5`; the `v11` instance directory itself is UNKNOWN, see §9.1). npm workspace resolution requires npm 7+ (Workspaces arrived in npm 7.0.0): npm 6 ignores the `workspaces` declaration and installs members as standalone packages; a missing or out-of-range version where the target depends on workspace semantics is UNKNOWN. Where the target depends on the version and the version is missing or outside the supported range, the verdict is UNKNOWN (§6.4); where the layout is stable across the supported range, a missing version is recorded as an assumption. Missing version ⇒ UNKNOWN where the version changes the answer |
| `environment` | `Record<string, string>` | yes | **whitelist-only** path variables (see §4); never a snapshot |
| `explicitConfigFiles` | `string[]` | no | config files the caller explicitly allows the analyzer to read |

## 2. Output — `InstallScopeReportV1`

`schemaVersion` is exactly `"installscope.report/v1"`.

| Field | Type | Required | Notes |
|---|---|---|---|
| `schemaVersion` | `"installscope.report/v1"` | yes | literal |
| `verdict` | `"DETERMINATE" \| "UNKNOWN"` | yes | see §3 |
| `manager` | `"npm" \| "pnpm" \| "uv" \| "unknown"` | yes | `"unknown"` when the manager itself cannot be identified |
| `action` | `string` | yes | non-empty human label, e.g. `"add dependency"` |
| `cwd` | `string` | yes | non-empty; echoes the analyzed working directory |
| `workspaceRoot` | `string` | no | non-empty when a workspace root was proven |
| `packageRoot` | `string` | no | non-empty when a current package / project root was proven |
| `targetKind` | `TargetKind` | yes | see §2.1 |
| `targetPath` | `string` | conditional | present iff verdict is `DETERMINATE` (see §3) |
| `paths` | `ReportPath[]` | yes | `{ kind: string; path?: string; status: Verdict }` |
| `fileEffects` | `FileEffectEntry[]` | yes | `{ path: string; effect: FileEffect; reason: string }` |
| `reasons` | `ReasonEntry[]` | yes | `{ ruleId: string; message: string; evidencePaths: string[] }` |
| `unknownReasons` | `string[]` | yes | non-empty iff verdict is `UNKNOWN` (see §3) |
| `assumptions` | `string[]` | yes | assumptions the derivation relied on (may be empty) |
| `analyzerVersion` | `string` | yes | version identifier, e.g. `"0.0.0"` |

### 2.1 `TargetKind`

`PROJECT_LOCAL | WORKSPACE | NPM_GLOBAL | PNPM_GLOBAL | PYTHON_PROJECT_ENV |
PYTHON_PIP_ENV | UV_TOOL_ENV | SYSTEM_PYTHON | LOCKFILE | PROJECT_METADATA |
PIP_TARGET_DIR | UNKNOWN`

- `LOCKFILE` (R03 amendment, T012 review P2-1): the target is a lockfile,
  not an environment — `uv lock` / `uv lock --check`, whose `targetPath`
  is the `uv.lock` file. PROJECT_BOOK.md §6.3 itself forbids misreporting
  `uv lock` as an environment install ("只更新/生成项目 lockfile；不把它
  误报成环境安装"); the previous `PYTHON_PROJECT_ENV` label for `uv lock`
  did exactly that. See
  `tests/fixtures/golden/GOLDEN_INDEX.md` §"Amendment after the T012
  independent review (R03)".
- `PROJECT_METADATA` (R04 amendment, FIX-R1, GPT final review R1 P2-R1-01):
  the target is project metadata (manifest + lockfile), not an
  environment — `uv add --no-sync`, whose `targetPath` is the
  `pyproject.toml` file. `--no-sync` skips the environment sync, so
  reporting `PYTHON_PROJECT_ENV` would claim an environment install
  that never happens.
- `PIP_TARGET_DIR` (R04 amendment, FIX-R1, GPT final review R1 P2-R1-01):
  the target is a plain install directory, not a virtual environment —
  `uv pip install --target <dir>`, whose `targetPath` is the directory
  itself (with a `WILL_WRITE` file effect). Reporting `PYTHON_PIP_ENV`
  would claim a venv that never exists.

All three amendments are formal spec errata (PROJECT_BOOK.md Appendix E,
SPEC 1.0.1). All three are determinate kinds, so the UNKNOWN /
DETERMINATE cross-field rules are unchanged.

### 2.2 `FileEffect`

`WILL_WRITE | MAY_WRITE | READ_ONLY | DELETE_RECREATE | UNKNOWN`

- `WILL_WRITE`: the command semantics deterministically write the target.
- `MAY_WRITE`: writing depends on lockfile state, version, or config.
- `READ_ONLY`: the command only reads the file under the supported rules
  (e.g. `npm ci` reads the lockfile; it must not be reported as written).
- `DELETE_RECREATE`: the command deletes and rebuilds the target
  (e.g. `npm ci` on the install tree).
- `UNKNOWN`: the effect cannot be proven.

## 3. UNKNOWN structure (fail-closed)

UNKNOWN is a legitimate, auditable result — never a crash, never a guess.
The validator (`validateInstallScopeReport`) enforces these cross-field
rules and rejects any report that breaks them:

1. `verdict: "UNKNOWN"` ⇒ `targetPath` MUST be absent, `unknownReasons`
   MUST be non-empty (at least one actionable reason, e.g. which
   information is missing), and no entry may present an unproven path as
   determinate (`paths[].status` is `"UNKNOWN"` for unproven entries).
2. `verdict: "DETERMINATE"` ⇒ `targetPath` MUST be present and non-empty,
   `targetKind` MUST NOT be `"UNKNOWN"`, and `unknownReasons` MUST be
   empty.
3. `targetKind: "UNKNOWN"` ⇒ `verdict` MUST be `"UNKNOWN"` and `targetPath`
   MUST be absent.
4. `targetKind` may be known (e.g. `WORKSPACE`) while the verdict is
   `UNKNOWN` and the exact path is unproven — the verdict, not the kind,
   is what stays UNKNOWN in that case.
5. `paths` may still carry known facts under an UNKNOWN verdict, but a
   known fact is never a substitute for the missing `targetPath`.

## 4. Environment whitelist

`InstallScopeInputV1.environment` may contain ONLY these keys
(`ENVIRONMENT_WHITELIST` in `src/domain/types.ts`):

`VIRTUAL_ENV`, `CONDA_PREFIX`, `UV_PROJECT_ENVIRONMENT`, `UV_TOOL_DIR`,
`UV_TOOL_BIN_DIR`, `UV_PYTHON`, `NPM_CONFIG_PREFIX`, `PNPM_HOME`, `HOME`,
`USERPROFILE`, `XDG_DATA_HOME`

Every entry is path-related and is actually needed by a resolver to derive
an install target. Deliberately excluded:

- `PATH` — never exported wholesale (PROJECT_BOOK.md §10.3); only
  user-explicit executable directories are accepted.
- `UV_CACHE_DIR` — a cache location, not an install target.
- Anything credential-shaped (see §5).

The list is frozen by T002; extending it is a contract change.

## 5. Sensitive-information exclusion

Enforced in the schema layer (`src/domain/schema.ts`), not by convention:

- **Reports** must never contain a key matching
  `/token|password|passwd|secret|auth|credential|private[_-]?key|api[_-]?key/i`
  at any depth, nor the exact keys `confidence`, `score`, `environment`,
  `env`, `envSnapshot`, `credentials`. Any such key rejects the whole
  report. Unknown top-level fields are rejected as well, so sensitive or
  invented fields cannot be smuggled in.
- **Inputs** reject any environment key outside the whitelist, any
  credential-shaped key, and `PATH`.
- Reports contain no environment snapshots, no auth tokens, no passwords,
  no file contents, and no personal data beyond what a path already shows.
  Paths are local information; the CLI may hide the home prefix on export
  (PROJECT_BOOK.md §11.2).

## 6. No invented scores

There is no `confidence` field and no numeric score anywhere in the input,
the report, or the fixtures. A result is either proven (`DETERMINATE`) or
explicitly unknown (`UNKNOWN`) with reasons. The validators reject
`confidence` / `score` keys wherever they appear, including nested inside
`reasons`, `paths`, `fileEffects`, or a fixture's `expected` block.

## 7. Fixture contract

Format, file layout, and validation rules live in
`tests/fixtures/schema/README.md` and `tests/fixtures/schema/fixture.ts`.
Summary:

- Layout fixture (`installscope.fixture-layout/v1`): `layoutId`,
  `description`, `files` (path → content, or `null` for a directory).
- Command fixture (`installscope.fixture-command/v1`): `fixtureId`,
  `layoutId`, `input` (a full `InstallScopeInputV1`), `expected`
  (`verdict`, `targetKind`, `targetPath`, `manifestEffects`,
  `lockfileEffects`, `ruleIds`).
- `expected.targetPath` follows the same fail-closed rule as the report:
  required iff `DETERMINATE`, forbidden iff `UNKNOWN`.
- Golden values are written independently of resolver code and are owned
  by the independent oracle (T011). Never regenerate `expected` from an
  implementation's output.

## 8. Validation API

```ts
import {
  validateInstallScopeInput,
  validateInstallScopeReport,
  isInstallScopeInput,
  isInstallScopeReport,
} from "./src/domain/schema.js";

validateInstallScopeReport(unknownValue);
// { ok: true, value: InstallScopeReportV1 }
// | { ok: false, errors: string[] }
```

Hand-written structural checks, no new dependency. Both validators are
fail-closed: anything unprovable is rejected with human-readable errors,
never silently repaired.

## 9. Versioning

- `installscope.input/v1` / `installscope.report/v1` are frozen for
  SPEC 1.0.4. A breaking change requires a new schema version string and
  a contract-change task; the validator rejects anything else.
- `analyzerVersion` identifies the analyzer build that produced a report
  (currently `"0.0.0"`; updated at release freeze by T013).

### 9.1 `managerVersion` version profiles (R04, FIX-R1, extended by FIX-R2, corrected by FIX-R3, corrected by FIX-R4 — supersedes the R03 limitation)

The R03 limitation is resolved: SPEC 1.0.4 pins version profiles
(PROJECT_BOOK.md §10.3 errata E3/F1/F2/G1, §10.4 errata G2/G4, implemented in
`src/domain/versionProfiles.ts`). Supported ranges: npm 6–11, pnpm
9–12, uv 0.5.0–0.9.x. A well-formed `managerVersion` inside the range
selects the version's layout rules — the sharpest cases are the pnpm
global bin dir (pnpm 11+ → `PNPM_HOME/bin`, pnpm ≤10 → `PNPM_HOME`
itself, per the pnpm 11.0 release notes) and the pnpm global package
store root (pnpm 11+ → `globalDir/v11`, pnpm 9/10 → `globalDir/5`,
per the pnpm "Global packages" docs and the pnpm 12.8 release notes;
FIX-R3 corrects FIX-R2's "pnpm ≤10 → `globalDir`"). The `v11` instance directory
(`{hash}`, derived by pnpm from the installed package set) cannot be
determined from the inputs, so the report names the known store root
as the target and lists `global-package-instance` as UNKNOWN with no
path — the parent directory is never presented as the final install
instance. A well-formed version outside the range, or a missing version
where the target depends on it, fails closed to UNKNOWN per
PROJECT_BOOK.md §6.4; a missing version where the layout is stable
across the range is recorded as an assumption on the report. A value
that is not even a plausible version string (not semver-shaped) still
fails input validation instead of being silently accepted. npm
workspace resolution requires npm 7+ (Workspaces arrived in npm
7.0.0): npm 6 ignores the `workspaces` declaration and installs a
member as a standalone package (`PROJECT_LOCAL`, reason
`npm.workspace-ignored-npm6`); a missing or out-of-range version where
the target depends on workspace semantics is UNKNOWN, and an explicit
`--workspace` flag on npm 6 is UNKNOWN (`npm.workspace-version-too-old`).
An UNKNOWN verdict still retains a determined manifest write: a plain
`npm install <pkg>` in a proven package always writes that package's
`package.json` (the version gates tree hoisting, not the manifest
write), so a version-UNKNOWN member install carries the member
manifest as WILL_WRITE plus a DETERMINATE `manifest` path entry
(PROJECT_BOOK.md §10.4 erratum G2; `src/resolver/npmResolver.ts`
`buildUnknown` / `knownFacts`). Golden cases C114–C115 (retargeted to
the `v11` store root) and C120–C126 pin the profile behavior;
C051/C052 pin the pnpm-10 rule. FIX-R3 adds C127 (pnpm 10 + XDG →
`global/5`), C128 (npm `--prefix` member, missing version →
UNKNOWN with the member manifest WILL_WRITE), and retargets
C051–C054/C058/C121 to `global/5`; C086/C124/C126 retain the member
manifest WILL_WRITE under UNKNOWN. FIX-R4 (PROJECT_BOOK.md §10.4
erratum G4): the retained effect is decided by the command — `npm ci`,
`npm update`, and a bare `npm install` retain the member manifest as
READ_ONLY (C129–C137), because only a package-naming install writes
it; the WILL_WRITE retentions (C086/C124/C126/C128) are unchanged.
