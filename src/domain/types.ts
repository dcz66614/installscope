// P044-T002: frozen domain contracts for InstallScope (SPEC 1.0.0).
//
// Source of truth: PROJECT_BOOK.md §11.1–11.2. These interfaces are frozen
// by T002 (IMPLEMENTATION_PLAN.md §6.1); later tasks may read them but must
// not change them. Any change needs an explicit dependency fix task.
//
// Hard rules baked into this contract:
// - No "confidence" field and no invented numeric score anywhere. A report
//   is either provably DETERMINATE or explicitly UNKNOWN.
// - UNKNOWN is a first-class, auditable result, never a crash and never a
//   guessed path: an UNKNOWN report MUST NOT carry a targetPath.
// - Sensitive information is excluded at the schema layer: no environment
//   snapshots, auth tokens, passwords, credentials, or full PATH may ever
//   appear in a report. See SENSITIVE_KEY_PATTERN / FORBIDDEN_REPORT_KEYS
//   and the runtime validator in ./schema.ts.

export const INPUT_SCHEMA_VERSION = "installscope.input/v1" as const;
export const REPORT_SCHEMA_VERSION = "installscope.report/v1" as const;

/** Version string identifying the analyzer build that produced a report. */
export const ANALYZER_VERSION = "0.0.0" as const;

export type Verdict = "DETERMINATE" | "UNKNOWN";

export type TargetKind =
  | "PROJECT_LOCAL"
  | "WORKSPACE"
  | "NPM_GLOBAL"
  | "PNPM_GLOBAL"
  | "PYTHON_PROJECT_ENV"
  | "PYTHON_PIP_ENV"
  | "UV_TOOL_ENV"
  | "SYSTEM_PYTHON"
  // R03 amendment (P044-FIX-T012-R03, T012 review P2-1): `uv lock` /
  // `uv lock --check` write only the lockfile and touch no environment
  // (PROJECT_BOOK.md §6.3: "只更新/生成项目 lockfile；不把它误报成
  // 环境安装"). Reporting that target as PYTHON_PROJECT_ENV mislabelled
  // it as an environment install, so LOCKFILE names the lockfile itself
  // as the target. See docs/API_CONTRACT.md §2.1 and
  // tests/fixtures/golden/GOLDEN_INDEX.md §"Amendment after the T012
  // independent review (R03)".
  | "LOCKFILE"
  // R04 amendment (P044-FIX-R1, GPT final review R1, P2-R1-01):
  // two more targets that are not environments. `uv add --no-sync`
  // writes only the project manifest and lockfile and never syncs
  // the project environment, so PROJECT_METADATA names the metadata
  // files themselves as the target. `uv pip install --target <dir>`
  // installs into a plain directory, not a virtual environment, so
  // PIP_TARGET_DIR names that directory as the target. See
  // docs/API_CONTRACT.md §2.1 and
  // tests/fixtures/golden/GOLDEN_INDEX.md §"Amendment after the R1
  // final review (R04)".
  | "PROJECT_METADATA"
  | "PIP_TARGET_DIR"
  | "UNKNOWN";

export type Manager = "npm" | "pnpm" | "uv" | "unknown";

export type ShellDialect = "posix-simple" | "powershell-simple" | "argv";

export type Platform = "win32" | "linux" | "darwin";

export type FileEffect =
  | "WILL_WRITE"
  | "MAY_WRITE"
  | "READ_ONLY"
  | "DELETE_RECREATE"
  | "UNKNOWN";

/**
 * Input to the analyzer (PROJECT_BOOK.md §11.1).
 *
 * `environment` holds ONLY whitelisted path-related variables
 * (see ENVIRONMENT_WHITELIST). It is never an environment snapshot:
 * PATH, tokens, passwords, and credentials are forbidden here and are
 * rejected by the validator in ./schema.ts.
 */
export interface InstallScopeInputV1 {
  schemaVersion: "installscope.input/v1";
  cwd: string;
  command: string;
  shellDialect: ShellDialect;
  argv?: string[];
  platform: Platform;
  managerVersion?: string;
  environment: Record<string, string>;
  explicitConfigFiles?: string[];
}

/** One resolved/known path entry inside a report. */
export interface ReportPath {
  kind: string;
  path?: string;
  status: Verdict;
}

/** Predicted effect of the analyzed command on one file or directory. */
export interface FileEffectEntry {
  path: string;
  effect: FileEffect;
  reason: string;
}

/** One step of the derivation chain: rule hit, human-readable message,
 *  and the evidence files that support it. */
export interface ReasonEntry {
  ruleId: string;
  message: string;
  evidencePaths: string[];
}

/**
 * Analyzer output (PROJECT_BOOK.md §11.2).
 *
 * UNKNOWN structure (enforced by ./schema.ts):
 * - verdict "UNKNOWN" => targetPath MUST be absent, unknownReasons MUST
 *   be non-empty, and targetKind MUST be "UNKNOWN".
 * - verdict "DETERMINATE" => targetPath MUST be present, targetKind MUST
 *   NOT be "UNKNOWN", and unknownReasons MUST be empty.
 * - `paths` may still carry known facts under an UNKNOWN verdict, but no
 *   entry may present an unproven path as determinate (status "UNKNOWN"
 *   for unproven entries).
 *
 * The report never contains environment snapshots, credentials, usernames
 * beyond what a path already shows, file contents, or any "confidence" /
 * numeric score field.
 */
export interface InstallScopeReportV1 {
  schemaVersion: "installscope.report/v1";
  verdict: Verdict;
  manager: Manager;
  action: string;
  cwd: string;
  workspaceRoot?: string;
  packageRoot?: string;
  targetKind: TargetKind;
  targetPath?: string;
  paths: ReportPath[];
  fileEffects: FileEffectEntry[];
  reasons: ReasonEntry[];
  unknownReasons: string[];
  assumptions: string[];
  analyzerVersion: string;
}

// ---------------------------------------------------------------------------
// Environment whitelist (PROJECT_BOOK.md §10.3, §11.1, §14)
// ---------------------------------------------------------------------------

/**
 * The ONLY environment variables an InstallScope input may carry. Every
 * entry is path-related and is actually needed by a resolver to derive an
 * install target:
 *
 * - VIRTUAL_ENV / CONDA_PREFIX: uv pip environment discovery.
 * - UV_PROJECT_ENVIRONMENT: uv project environment override.
 * - UV_TOOL_DIR / UV_TOOL_BIN_DIR: uv tool environment and user bin dir.
 * - UV_PYTHON: explicit Python interpreter for uv pip / --python.
 * - NPM_CONFIG_PREFIX: npm global prefix.
 * - PNPM_HOME: pnpm global package home / bin dir.
 * - HOME / USERPROFILE: home-derived defaults for global and tool dirs.
 * - XDG_DATA_HOME: XDG override for uv tool dirs on POSIX.
 *
 * Deliberately NOT whitelisted: PATH (never exported wholesale; only
 * user-explicit executable dirs are accepted, per §10.3), UV_CACHE_DIR
 * (cache location, not an install target), and anything credential-like.
 *
 * Frozen by T002. Extending this list is a contract change, not a
 * resolver-local decision.
 */
export const ENVIRONMENT_WHITELIST = [
  "VIRTUAL_ENV",
  "CONDA_PREFIX",
  "UV_PROJECT_ENVIRONMENT",
  "UV_TOOL_DIR",
  "UV_TOOL_BIN_DIR",
  "UV_PYTHON",
  "NPM_CONFIG_PREFIX",
  "PNPM_HOME",
  "HOME",
  "USERPROFILE",
  "XDG_DATA_HOME",
] as const;

export type WhitelistedEnvironmentKey =
  (typeof ENVIRONMENT_WHITELIST)[number];

export function isWhitelistedEnvironmentKey(
  key: string,
): key is WhitelistedEnvironmentKey {
  return (ENVIRONMENT_WHITELIST as readonly string[]).includes(key);
}

// ---------------------------------------------------------------------------
// Sensitive-information exclusion (PROJECT_BOOK.md §10.3, §11.2, §14)
// ---------------------------------------------------------------------------

/**
 * Key names that must never appear in an InstallScope report (or in the
 * `environment` map of an input) at any depth. Matches credential-shaped
 * names: tokens, passwords, secrets, auth material, private keys, API keys.
 * Checked case-insensitively by the validator in ./schema.ts.
 */
export const SENSITIVE_KEY_PATTERN =
  /token|password|passwd|secret|auth|credential|private[_-]?key|api[_-]?key/i;

/** Exact key names that are forbidden in a report even though they do not
 *  match SENSITIVE_KEY_PATTERN. "confidence" / "score" are banned because
 *  this product never invents a numeric certainty; "environment" / "env" /
 *  "envSnapshot" are banned because a report must never carry an
 *  environment snapshot. Checked case-insensitively. */
export const FORBIDDEN_REPORT_KEYS = [
  "confidence",
  "score",
  "environment",
  "env",
  "envsnapshot",
  "credentials",
] as const;

export function isForbiddenReportKey(key: string): boolean {
  const lower = key.toLowerCase();
  return (
    (FORBIDDEN_REPORT_KEYS as readonly string[]).includes(lower) ||
    SENSITIVE_KEY_PATTERN.test(key)
  );
}
