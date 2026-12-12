// P044-T002: fixture contract for the synthetic verification corpus
// (PROJECT_BOOK.md §13.3: 45 layouts / 137 commands; IMPLEMENTATION_PLAN.md
// §9.1–9.2).
//
// A command fixture is ONE analyzed command against ONE synthetic layout,
// carrying the expected result as an independent golden label. Golden
// values are NEVER generated from resolver code; they are written by a
// human / independent oracle session and only checked by the validators
// below. T011 owns the full 45-layout / 137-command corpus; T002 only
// freezes the format and ships a few examples.
//
// Layout of the corpus (IMPLEMENTATION_PLAN.md §6):
//   tests/fixtures/layouts/    one JSON file per synthetic layout (L01–L45)
//   tests/fixtures/commands/   one JSON file per command fixture (C001–C137)
//   tests/fixtures/golden/     owned by the independent oracle (T011);
//                              command fixtures already embed their
//                              expected values, see CommandFixture.expected
//   tests/fixtures/schema/     this file + README.md (the format itself)

import {
  isNonEmptyString,
  isRecord,
  isStringArray,
  validateInstallScopeInput,
  type ValidationResult,
} from "../../../src/domain/schema.js";
import {
  isWhitelistedEnvironmentKey,
  SENSITIVE_KEY_PATTERN,
  type FileEffect,
  type TargetKind,
  type Verdict,
} from "../../../src/domain/types.js";

export const LAYOUT_FIXTURE_SCHEMA_VERSION =
  "installscope.fixture-layout/v1" as const;
export const COMMAND_FIXTURE_SCHEMA_VERSION =
  "installscope.fixture-command/v1" as const;

/**
 * One synthetic project layout: a minimal file tree, described declaratively.
 * `files` maps a layout-relative path to its content, or `null` for a
 * directory marker (e.g. "node_modules": null, ".venv": null). Content is
 * only the manifest/config text the analyzer is allowed to read; never
 * source code, never credentials.
 */
export interface LayoutFixture {
  schemaVersion: "installscope.fixture-layout/v1";
  layoutId: string;
  description: string;
  files: Record<string, string | null>;
}

/** One expected file effect inside a command fixture's golden label. */
export interface ExpectedFileEffect {
  path: string;
  effect: FileEffect;
}

/**
 * One expected report path inside a golden label (P044-FIX-R1): the
 * same fail-closed rule as the report schema — `path` is required iff
 * status is DETERMINATE and forbidden iff status is UNKNOWN.
 */
export interface ExpectedReportPath {
  kind: string;
  path?: string;
  status: "DETERMINATE" | "UNKNOWN";
}

/**
 * Golden label for one command fixture (IMPLEMENTATION_PLAN.md §9.2).
 * `targetPath` is required iff verdict is DETERMINATE and forbidden iff
 * verdict is UNKNOWN — the same fail-closed rule as the report schema.
 * `ruleIds` are the resolver rule identifiers the derivation is expected
 * to cite; the rule-ID registry itself is owned by the resolver tasks
 * (T005–T007), which must keep these IDs stable.
 * `paths` is the full report paths set (P044-FIX-R1: the R1 blind spot
 * was that the oracle never checked it, so the wrong pnpm-10 bin dir
 * passed 109/109). `directoryEffects` is the non-manifest/non-lockfile
 * file effects (install tree, global bin dir, --target directory).
 */
export interface ExpectedResult {
  verdict: Verdict;
  targetKind: TargetKind;
  targetPath?: string;
  manifestEffects: ExpectedFileEffect[];
  lockfileEffects: ExpectedFileEffect[];
  paths: ExpectedReportPath[];
  directoryEffects: ExpectedFileEffect[];
  ruleIds: string[];
}

/**
 * One command fixture (IMPLEMENTATION_PLAN.md §9.2): fixture_id, layout
 * id, cwd, command/argv, manager version, environment whitelist, and the
 * expected verdict / target kind+path / manifest effects / lockfile
 * effects / reason rule IDs.
 *
 * The `input` block is a full InstallScopeInputV1, so a fixture doubles
 * as a ready-made analyzer input; `expected` is the independent golden
 * label the analyzer output is compared against.
 */
export interface CommandFixture {
  schemaVersion: "installscope.fixture-command/v1";
  fixtureId: string;
  layoutId: string;
  input: {
    schemaVersion: "installscope.input/v1";
    cwd: string;
    command: string;
    shellDialect: "posix-simple" | "powershell-simple" | "argv";
    argv?: string[];
    platform: "win32" | "linux" | "darwin";
    managerVersion?: string;
    environment: Record<string, string>;
    explicitConfigFiles?: string[];
  };
  expected: ExpectedResult;
}

const FILE_EFFECT_VALUES: readonly FileEffect[] = [
  "WILL_WRITE",
  "MAY_WRITE",
  "READ_ONLY",
  "DELETE_RECREATE",
  "UNKNOWN",
];

const TARGET_KIND_VALUES: readonly TargetKind[] = [
  "PROJECT_LOCAL",
  "WORKSPACE",
  "NPM_GLOBAL",
  "PNPM_GLOBAL",
  "PYTHON_PROJECT_ENV",
  "PYTHON_PIP_ENV",
  "UV_TOOL_ENV",
  // R04 amendment (P044-FIX-R1, P2-R1-01): PROJECT_METADATA is the
  // target kind for `uv add --no-sync` (manifest + lockfile only, no
  // environment sync); PIP_TARGET_DIR is the target kind for
  // `uv pip install --target <dir>` (a plain install directory, not
  // a virtual environment).
  "PROJECT_METADATA",
  "PIP_TARGET_DIR",
  "SYSTEM_PYTHON",
  // R03 amendment (T012 review P2-1): LOCKFILE is the target kind for
  // `uv lock` / `uv lock --check`.
  "LOCKFILE",
  "UNKNOWN",
];

function checkExpectedPaths(
  value: unknown,
  where: string,
  errors: string[],
): void {
  if (!Array.isArray(value)) {
    errors.push(`${where}: must be an array`);
    return;
  }
  value.forEach((entry, i) => {
    const at = `${where}[${i}]`;
    if (!isRecord(entry)) {
      errors.push(`${at}: must be an object`);
      return;
    }
    for (const key of Object.keys(entry)) {
      if (key !== "kind" && key !== "path" && key !== "status") {
        errors.push(`${at}: unexpected field "${key}"`);
      }
    }
    if (!isNonEmptyString(entry.kind)) {
      errors.push(`${at}.kind: must be a non-empty string`);
    }
    if (entry.status !== "DETERMINATE" && entry.status !== "UNKNOWN") {
      errors.push(
        `${at}.status: must be "DETERMINATE" or "UNKNOWN" (got ${JSON.stringify(entry.status)})`,
      );
    }
    const hasPath = entry.path !== undefined && entry.path !== null;
    if (hasPath && !isNonEmptyString(entry.path)) {
      errors.push(`${at}.path: must be a non-empty string when present`);
    }
    if (entry.status === "DETERMINATE" && !hasPath) {
      errors.push(`${at}: status "DETERMINATE" requires path`);
    }
    if (entry.status === "UNKNOWN" && hasPath) {
      errors.push(`${at}: status "UNKNOWN" must not carry path`);
    }
  });
}

function checkExpectedEffects(
  value: unknown,
  where: string,
  errors: string[],
): void {
  if (!Array.isArray(value)) {
    errors.push(`${where}: must be an array`);
    return;
  }
  value.forEach((entry, i) => {
    const at = `${where}[${i}]`;
    if (!isRecord(entry)) {
      errors.push(`${at}: must be an object`);
      return;
    }
    for (const key of Object.keys(entry)) {
      if (key !== "path" && key !== "effect") {
        errors.push(`${at}: unexpected field "${key}"`);
      }
    }
    if (!isNonEmptyString(entry.path)) {
      errors.push(`${at}.path: must be a non-empty string`);
    }
    if (
      typeof entry.effect !== "string" ||
      !FILE_EFFECT_VALUES.includes(entry.effect as FileEffect)
    ) {
      errors.push(
        `${at}.effect: must be one of ${FILE_EFFECT_VALUES.join(", ")} (got ${JSON.stringify(entry.effect)})`,
      );
    }
  });
}

export function validateLayoutFixture(
  value: unknown,
): ValidationResult<LayoutFixture> {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return { ok: false, errors: ["layout fixture: must be an object"] };
  }
  for (const key of Object.keys(value)) {
    if (key !== "schemaVersion" && key !== "layoutId" && key !== "description" && key !== "files") {
      errors.push(`layout fixture: unexpected field "${key}"`);
    }
  }
  if (value.schemaVersion !== LAYOUT_FIXTURE_SCHEMA_VERSION) {
    errors.push(
      `layout fixture.schemaVersion: must be "${LAYOUT_FIXTURE_SCHEMA_VERSION}" (got ${JSON.stringify(value.schemaVersion)})`,
    );
  }
  if (!isNonEmptyString(value.layoutId)) {
    errors.push('layout fixture.layoutId: must be a non-empty string');
  }
  if (!isNonEmptyString(value.description)) {
    errors.push('layout fixture.description: must be a non-empty string');
  }
  if (!isRecord(value.files)) {
    errors.push('layout fixture.files: must be an object');
  } else if (Object.keys(value.files).length === 0) {
    errors.push('layout fixture.files: must not be empty');
  } else {
    for (const [path, content] of Object.entries(value.files)) {
      if (content !== null && typeof content !== "string") {
        errors.push(
          `layout fixture.files.${path}: must be a string (file content) or null (directory)`,
        );
      }
      if (SENSITIVE_KEY_PATTERN.test(path)) {
        errors.push(
          `layout fixture.files.${path}: path looks credential-shaped and is forbidden in fixtures`,
        );
      }
    }
  }
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: value as unknown as LayoutFixture };
}

export function validateCommandFixture(
  value: unknown,
): ValidationResult<CommandFixture> {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return { ok: false, errors: ["command fixture: must be an object"] };
  }
  for (const key of Object.keys(value)) {
    if (
      key !== "schemaVersion" &&
      key !== "fixtureId" &&
      key !== "layoutId" &&
      key !== "input" &&
      key !== "expected"
    ) {
      errors.push(`command fixture: unexpected field "${key}"`);
    }
  }
  if (value.schemaVersion !== COMMAND_FIXTURE_SCHEMA_VERSION) {
    errors.push(
      `command fixture.schemaVersion: must be "${COMMAND_FIXTURE_SCHEMA_VERSION}" (got ${JSON.stringify(value.schemaVersion)})`,
    );
  }
  if (!isNonEmptyString(value.fixtureId)) {
    errors.push('command fixture.fixtureId: must be a non-empty string');
  }
  if (!isNonEmptyString(value.layoutId)) {
    errors.push('command fixture.layoutId: must be a non-empty string');
  }

  // The input block must itself be a valid InstallScopeInputV1 (this also
  // enforces the environment whitelist and the sensitive-key ban).
  const inputResult = validateInstallScopeInput(value.input);
  if (!inputResult.ok) {
    errors.push(...inputResult.errors.map((e) => `command fixture.input: ${e}`));
  }

  // The expected block is the golden label.
  const expected = value.expected;
  if (!isRecord(expected)) {
    errors.push('command fixture.expected: must be an object');
  } else {
    for (const key of Object.keys(expected)) {
      if (
        key !== "verdict" &&
        key !== "targetKind" &&
        key !== "targetPath" &&
        key !== "manifestEffects" &&
        key !== "lockfileEffects" &&
        key !== "paths" &&
        key !== "directoryEffects" &&
        key !== "ruleIds"
      ) {
        errors.push(`command fixture.expected: unexpected field "${key}"`);
      }
    }
    const verdict = expected.verdict;
    if (verdict !== "DETERMINATE" && verdict !== "UNKNOWN") {
      errors.push(
        `command fixture.expected.verdict: must be "DETERMINATE" or "UNKNOWN" (got ${JSON.stringify(verdict)})`,
      );
    }
    const targetKind = expected.targetKind;
    if (
      typeof targetKind !== "string" ||
      !TARGET_KIND_VALUES.includes(targetKind as TargetKind)
    ) {
      errors.push(
        `command fixture.expected.targetKind: must be one of ${TARGET_KIND_VALUES.join(", ")} (got ${JSON.stringify(targetKind)})`,
      );
    }
    const hasTargetPath =
      expected.targetPath !== undefined && expected.targetPath !== null;
    if (hasTargetPath && !isNonEmptyString(expected.targetPath)) {
      errors.push(
        'command fixture.expected.targetPath: must be a non-empty string when present',
      );
    }
    if (verdict === "DETERMINATE") {
      if (!hasTargetPath) {
        errors.push(
          'command fixture.expected: verdict "DETERMINATE" requires targetPath',
        );
      }
      if (targetKind === "UNKNOWN") {
        errors.push(
          'command fixture.expected: verdict "DETERMINATE" must not have targetKind "UNKNOWN"',
        );
      }
    }
    if (verdict === "UNKNOWN") {
      if (hasTargetPath) {
        errors.push(
          'command fixture.expected: verdict "UNKNOWN" must not carry targetPath',
        );
      }
      // Note: targetKind is NOT forced to "UNKNOWN" here. A fixture may
      // legitimately know the target kind (e.g. WORKSPACE) while the exact
      // path is unproven — the verdict is what must stay UNKNOWN, and no
      // targetPath may be claimed. This matches the report validator.
    }
    checkExpectedEffects(
      expected.manifestEffects,
      "command fixture.expected.manifestEffects",
      errors,
    );
    checkExpectedEffects(
      expected.lockfileEffects,
      "command fixture.expected.lockfileEffects",
      errors,
    );
    checkExpectedPaths(
      expected.paths,
      "command fixture.expected.paths",
      errors,
    );
    checkExpectedEffects(
      expected.directoryEffects,
      "command fixture.expected.directoryEffects",
      errors,
    );
    if (!isStringArray(expected.ruleIds) || expected.ruleIds.length === 0) {
      errors.push(
        'command fixture.expected.ruleIds: must be a non-empty array of strings',
      );
    }
    // No "confidence" / score field may be smuggled into a golden label.
    for (const key of Object.keys(expected)) {
      const lower = key.toLowerCase();
      if (lower === "confidence" || lower === "score") {
        errors.push(
          `command fixture.expected: forbidden field "${key}" (no invented scores)`,
        );
      }
    }
  }

  // Cross-check: a fixture's environment must use whitelisted keys only.
  // (validateInstallScopeInput already enforces this; this is a second,
  // explicit pass so a future input-schema change cannot silently widen
  // what fixtures are allowed to carry.)
  if (isRecord(value.input) && isRecord(value.input.environment)) {
    for (const key of Object.keys(value.input.environment)) {
      if (!isWhitelistedEnvironmentKey(key)) {
        errors.push(
          `command fixture.input.environment.${key}: not in the environment whitelist`,
        );
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: value as unknown as CommandFixture };
}
