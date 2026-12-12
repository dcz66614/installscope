// P044-T002: hand-written runtime validators for the frozen contracts in
// ./types.ts. No new dependency: structural checks only, using the Node /
// TypeScript runtime already present (PROJECT_BOOK.md §13.1: JSON uses
// Node built-ins; IMPLEMENTATION_PLAN.md §7 forbids adding a dependency
// without a license check, and none is needed here).
//
// Both validators are fail-closed: anything they cannot prove valid is
// rejected with a list of human-readable errors, never silently repaired.
// In particular:
// - an UNKNOWN report MUST NOT carry a targetPath (no fake determinate
//   path), and MUST list at least one unknown reason;
// - a DETERMINATE report MUST carry a targetPath, MUST NOT have
//   targetKind "UNKNOWN", and MUST have empty unknownReasons;
// - any sensitive / "confidence" / "score" / environment-snapshot key at
//   any depth rejects the whole report;
// - an input environment map may only use ENVIRONMENT_WHITELIST keys.

import {
  ANALYZER_VERSION,
  FORBIDDEN_REPORT_KEYS,
  INPUT_SCHEMA_VERSION,
  REPORT_SCHEMA_VERSION,
  SENSITIVE_KEY_PATTERN,
  isWhitelistedEnvironmentKey,
  type FileEffect,
  type InstallScopeInputV1,
  type InstallScopeReportV1,
  type Manager,
  type Platform,
  type ShellDialect,
  type TargetKind,
  type Verdict,
} from "./types.js";

export interface ValidationSuccess<T> {
  ok: true;
  value: T;
}

export interface ValidationFailure {
  ok: false;
  errors: string[];
}

export type ValidationResult<T> = ValidationSuccess<T> | ValidationFailure;

// ---------------------------------------------------------------------------
// Shared structural primitives (also reused by the fixture validators in
// tests/fixtures/schema/fixture.ts).
// ---------------------------------------------------------------------------

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

/**
 * A plausible manager version string: semver-shaped `X.Y.Z` with an
 * optional prerelease / build suffix (e.g. "10.0.0", "0.8.0",
 * "1.2.3-rc.1", "99.99.99"). R03 (T012 review P2-2): anything else
 * ("banana", "1.0", "v1.2.3") fails input validation instead of being
 * silently accepted and ignored. A well-formed version is checked
 * against the version profiles in src/domain/versionProfiles.ts
 * (P044-FIX-R1, GPT final review R1, P1-R1-02): pnpm global bins
 * branch on the pnpm major version, and a version outside the
 * modeled range fails closed to UNKNOWN where the version could
 * change the target (PROJECT_BOOK.md §6.4 / §10.3). See
 * docs/API_CONTRACT.md §1.
 */
export function isPlausibleVersionString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value)
  );
}

/** Error if `record` carries any key outside `allowed` (exact-keys rule:
 *  unknown fields are rejected, never ignored, so sensitive or invented
 *  fields cannot be smuggled into a report). */
function checkExactKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  where: string,
  errors: string[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      errors.push(`${where}: unexpected field "${key}"`);
    }
  }
}

function checkRequiredKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  where: string,
  errors: string[],
): void {
  for (const key of required) {
    if (!(key in record)) {
      errors.push(`${where}: missing required field "${key}"`);
    }
  }
}

/**
 * Recursively walk `value`, reporting every key that must never appear in
 * a report: credential-shaped names (SENSITIVE_KEY_PATTERN) and the exact
 * forbidden names (FORBIDDEN_REPORT_KEYS: "confidence", "score",
 * "environment", "env", "envSnapshot", "credentials").
 */
export function collectForbiddenKeys(
  value: unknown,
  path: string,
  errors: string[],
): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => collectForbiddenKeys(item, `${path}[${i}]`, errors));
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    const at = path ? `${path}.${key}` : key;
    const lower = key.toLowerCase();
    if (
      (FORBIDDEN_REPORT_KEYS as readonly string[]).includes(lower) ||
      SENSITIVE_KEY_PATTERN.test(key)
    ) {
      errors.push(`forbidden key "${key}" at ${at}`);
    }
    collectForbiddenKeys(child, at, errors);
  }
}

// ---------------------------------------------------------------------------
// Enum value sets (kept as const arrays so the validator and the error
// messages stay in sync with ./types.ts).
// ---------------------------------------------------------------------------

const VERDICTS: readonly Verdict[] = ["DETERMINATE", "UNKNOWN"];
const MANAGERS: readonly Manager[] = ["npm", "pnpm", "uv", "unknown"];
const TARGET_KINDS: readonly TargetKind[] = [
  "PROJECT_LOCAL",
  "WORKSPACE",
  "NPM_GLOBAL",
  "PNPM_GLOBAL",
  "PYTHON_PROJECT_ENV",
  "PYTHON_PIP_ENV",
  "UV_TOOL_ENV",
  "SYSTEM_PYTHON",
  // R03 amendment (P2-1): LOCKFILE is the target kind for `uv lock` /
  // `uv lock --check`, whose target is the lockfile itself, not an
  // environment (PROJECT_BOOK.md §6.3).
  "LOCKFILE",
  // R04 amendment (P044-FIX-R1, GPT final review R1, P2-R1-01):
  // PROJECT_METADATA is the target kind for `uv add --no-sync`
  // (the manifest + lockfile, no environment); PIP_TARGET_DIR is
  // the target kind for `uv pip install --target <dir>` (a plain
  // install directory, not a virtual environment).
  "PROJECT_METADATA",
  "PIP_TARGET_DIR",
  "UNKNOWN",
];
const FILE_EFFECTS: readonly FileEffect[] = [
  "WILL_WRITE",
  "MAY_WRITE",
  "READ_ONLY",
  "DELETE_RECREATE",
  "UNKNOWN",
];
const SHELL_DIALECTS: readonly ShellDialect[] = [
  "posix-simple",
  "powershell-simple",
  "argv",
];
const PLATFORMS: readonly Platform[] = ["win32", "linux", "darwin"];

function checkEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  where: string,
  errors: string[],
): value is T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    errors.push(
      `${where}: must be one of ${allowed.join(", ")} (got ${JSON.stringify(value)})`,
    );
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// InstallScopeInputV1
// ---------------------------------------------------------------------------

const INPUT_REQUIRED_KEYS = [
  "schemaVersion",
  "cwd",
  "command",
  "shellDialect",
  "platform",
  "environment",
] as const;

const INPUT_ALLOWED_KEYS = [
  ...INPUT_REQUIRED_KEYS,
  "argv",
  "managerVersion",
  "explicitConfigFiles",
] as const;

export function validateInstallScopeInput(
  value: unknown,
): ValidationResult<InstallScopeInputV1> {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return { ok: false, errors: ["input: must be an object"] };
  }
  checkRequiredKeys(value, INPUT_REQUIRED_KEYS, "input", errors);
  checkExactKeys(value, INPUT_ALLOWED_KEYS, "input", errors);

  if (value.schemaVersion !== INPUT_SCHEMA_VERSION) {
    errors.push(
      `input.schemaVersion: must be "${INPUT_SCHEMA_VERSION}" (got ${JSON.stringify(value.schemaVersion)})`,
    );
  }
  if (!isNonEmptyString(value.cwd)) {
    errors.push('input.cwd: must be a non-empty string');
  }
  if (!isNonEmptyString(value.command)) {
    errors.push('input.command: must be a non-empty string');
  }
  checkEnum(value.shellDialect, SHELL_DIALECTS, "input.shellDialect", errors);
  checkEnum(value.platform, PLATFORMS, "input.platform", errors);
  if (value.argv !== undefined && !isStringArray(value.argv)) {
    errors.push('input.argv: must be an array of strings');
  }
  if (value.managerVersion !== undefined && !isPlausibleVersionString(value.managerVersion)) {
    errors.push(
      'input.managerVersion: must be a semver-shaped version string like "10.0.0" (got ' +
        JSON.stringify(value.managerVersion) +
        ')',
    );
  }
  if (value.explicitConfigFiles !== undefined && !isStringArray(value.explicitConfigFiles)) {
    errors.push('input.explicitConfigFiles: must be an array of strings');
  }

  // environment: required, string-valued, whitelist-only. PATH, tokens,
  // passwords and any other non-whitelisted key are rejected outright.
  if (!isRecord(value.environment)) {
    errors.push('input.environment: must be an object');
  } else {
    for (const [key, envValue] of Object.entries(value.environment)) {
      if (typeof envValue !== "string") {
        errors.push(`input.environment.${key}: value must be a string`);
      }
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        errors.push(
          `input.environment.${key}: sensitive environment key is forbidden`,
        );
      }
      if (!isWhitelistedEnvironmentKey(key)) {
        errors.push(
          `input.environment.${key}: not in the environment whitelist (see ENVIRONMENT_WHITELIST)`,
        );
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: value as unknown as InstallScopeInputV1 };
}

export function isInstallScopeInput(
  value: unknown,
): value is InstallScopeInputV1 {
  return validateInstallScopeInput(value).ok;
}

// ---------------------------------------------------------------------------
// InstallScopeReportV1
// ---------------------------------------------------------------------------

const REPORT_REQUIRED_KEYS = [
  "schemaVersion",
  "verdict",
  "manager",
  "action",
  "cwd",
  "targetKind",
  "paths",
  "fileEffects",
  "reasons",
  "unknownReasons",
  "assumptions",
  "analyzerVersion",
] as const;

const REPORT_ALLOWED_KEYS = [
  ...REPORT_REQUIRED_KEYS,
  "workspaceRoot",
  "packageRoot",
  "targetPath",
] as const;

export function validateInstallScopeReport(
  value: unknown,
): ValidationResult<InstallScopeReportV1> {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return { ok: false, errors: ["report: must be an object"] };
  }
  checkRequiredKeys(value, REPORT_REQUIRED_KEYS, "report", errors);
  checkExactKeys(value, REPORT_ALLOWED_KEYS, "report", errors);

  // Sensitive-info exclusion: no credential / confidence / score /
  // environment-snapshot key may appear anywhere in the report.
  collectForbiddenKeys(value, "", errors);

  if (value.schemaVersion !== REPORT_SCHEMA_VERSION) {
    errors.push(
      `report.schemaVersion: must be "${REPORT_SCHEMA_VERSION}" (got ${JSON.stringify(value.schemaVersion)})`,
    );
  }
  const verdictOk = checkEnum(value.verdict, VERDICTS, "report.verdict", errors);
  checkEnum(value.manager, MANAGERS, "report.manager", errors);
  if (!isNonEmptyString(value.action)) {
    errors.push('report.action: must be a non-empty string');
  }
  if (!isNonEmptyString(value.cwd)) {
    errors.push('report.cwd: must be a non-empty string');
  }
  if (value.workspaceRoot !== undefined && !isNonEmptyString(value.workspaceRoot)) {
    errors.push('report.workspaceRoot: must be a non-empty string');
  }
  if (value.packageRoot !== undefined && !isNonEmptyString(value.packageRoot)) {
    errors.push('report.packageRoot: must be a non-empty string');
  }
  const targetKindOk = checkEnum(
    value.targetKind,
    TARGET_KINDS,
    "report.targetKind",
    errors,
  );
  if (value.analyzerVersion !== undefined && !isNonEmptyString(value.analyzerVersion)) {
    errors.push('report.analyzerVersion: must be a non-empty string');
  } else if (
    value.analyzerVersion !== undefined &&
    typeof value.analyzerVersion === "string" &&
    value.analyzerVersion !== ANALYZER_VERSION &&
    !/^\d+\.\d+\.\d+$/.test(value.analyzerVersion)
  ) {
    // analyzerVersion must be a plain version identifier, not free text.
    errors.push(
      'report.analyzerVersion: must be a version identifier like "0.0.0"',
    );
  }

  // paths: [{kind, path?, status}]
  if (!Array.isArray(value.paths)) {
    errors.push('report.paths: must be an array');
  } else {
    value.paths.forEach((entry, i) => {
      const where = `report.paths[${i}]`;
      if (!isRecord(entry)) {
        errors.push(`${where}: must be an object`);
        return;
      }
      checkExactKeys(entry, ["kind", "path", "status"], where, errors);
      if (!isNonEmptyString(entry.kind)) {
        errors.push(`${where}.kind: must be a non-empty string`);
      }
      if (entry.path !== undefined && !isNonEmptyString(entry.path)) {
        errors.push(`${where}.path: must be a non-empty string`);
      }
      checkEnum(entry.status, VERDICTS, `${where}.status`, errors);
    });
  }

  // fileEffects: [{path, effect, reason}]
  if (!Array.isArray(value.fileEffects)) {
    errors.push('report.fileEffects: must be an array');
  } else {
    value.fileEffects.forEach((entry, i) => {
      const where = `report.fileEffects[${i}]`;
      if (!isRecord(entry)) {
        errors.push(`${where}: must be an object`);
        return;
      }
      checkExactKeys(entry, ["path", "effect", "reason"], where, errors);
      if (!isNonEmptyString(entry.path)) {
        errors.push(`${where}.path: must be a non-empty string`);
      }
      checkEnum(entry.effect, FILE_EFFECTS, `${where}.effect`, errors);
      if (!isNonEmptyString(entry.reason)) {
        errors.push(`${where}.reason: must be a non-empty string`);
      }
    });
  }

  // reasons: [{ruleId, message, evidencePaths}]
  if (!Array.isArray(value.reasons)) {
    errors.push('report.reasons: must be an array');
  } else {
    value.reasons.forEach((entry, i) => {
      const where = `report.reasons[${i}]`;
      if (!isRecord(entry)) {
        errors.push(`${where}: must be an object`);
        return;
      }
      checkExactKeys(entry, ["ruleId", "message", "evidencePaths"], where, errors);
      if (!isNonEmptyString(entry.ruleId)) {
        errors.push(`${where}.ruleId: must be a non-empty string`);
      }
      if (!isNonEmptyString(entry.message)) {
        errors.push(`${where}.message: must be a non-empty string`);
      }
      if (!isStringArray(entry.evidencePaths)) {
        errors.push(`${where}.evidencePaths: must be an array of strings`);
      }
    });
  }

  if (!isStringArray(value.unknownReasons)) {
    errors.push('report.unknownReasons: must be an array of strings');
  }
  if (!isStringArray(value.assumptions)) {
    errors.push('report.assumptions: must be an array of strings');
  }

  // ---- UNKNOWN / DETERMINATE cross-field rules (fail-closed) ----
  const hasTargetPath =
    value.targetPath !== undefined && value.targetPath !== null;
  if (hasTargetPath && !isNonEmptyString(value.targetPath)) {
    errors.push('report.targetPath: must be a non-empty string when present');
  }
  if (verdictOk && targetKindOk) {
    const verdict = value.verdict as Verdict;
    const targetKind = value.targetKind as TargetKind;
    if (verdict === "UNKNOWN") {
      if (hasTargetPath) {
        errors.push(
          'report: verdict "UNKNOWN" must not carry targetPath (no guessed path)',
        );
      }
      if (Array.isArray(value.unknownReasons) && value.unknownReasons.length === 0) {
        errors.push(
          'report: verdict "UNKNOWN" must list at least one unknownReason',
        );
      }
    }
    if (verdict === "DETERMINATE") {
      if (!hasTargetPath) {
        errors.push(
          'report: verdict "DETERMINATE" must carry targetPath',
        );
      }
      if (targetKind === "UNKNOWN") {
        errors.push(
          'report: verdict "DETERMINATE" must not have targetKind "UNKNOWN"',
        );
      }
      if (Array.isArray(value.unknownReasons) && value.unknownReasons.length > 0) {
        errors.push(
          'report: verdict "DETERMINATE" must have empty unknownReasons',
        );
      }
    }
    if (targetKind === "UNKNOWN" && verdict !== "UNKNOWN") {
      errors.push(
        'report: targetKind "UNKNOWN" requires verdict "UNKNOWN"',
      );
    }
    if (targetKind === "UNKNOWN" && hasTargetPath) {
      errors.push(
        'report: targetKind "UNKNOWN" must not carry targetPath',
      );
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: value as unknown as InstallScopeReportV1 };
}

export function isInstallScopeReport(
  value: unknown,
): value is InstallScopeReportV1 {
  return validateInstallScopeReport(value).ok;
}
