// P044-T007: uv resolver (PROJECT_BOOK.md §6.3, §6.4, §10.3, §10.4).
//
// Resolves a parsed uv AST (T003) against Python project discovery
// (T004) and the whitelisted environment snapshot into one of three
// mutually exclusive targets:
//
//   (a) project operations (`uv add` / `uv sync` / `uv lock`):
//       the project environment — `<project>/.venv` by default,
//       overridable by `UV_PROJECT_ENVIRONMENT`. When the project is
//       a member of a uv workspace, the shared environment lives at
//       the WORKSPACE ROOT (`<workspace-root>/.venv`): uv workspaces
//       share one virtual environment — "All members install into the
//       workspace root's `.venv`" (uv docs, Workspaces) — so a member
//       has no environment of its own (P044-FIX-T012-R02, P1-2). A
//       member's own `.venv` applies only when the member is itself a
//       standalone project (no workspace root above it). Project
//       operations do NOT switch to `VIRTUAL_ENV` just because it is
//       set; only an explicit `--active` selects the active
//       environment (uv docs, projects/config — R12: "By default, uv
//       does not read the VIRTUAL_ENV environment variable during
//       project operations... The --active flag can be used to opt-in
//       to respecting VIRTUAL_ENV"; frozen spec §6.3 says the same).
//       `uv lock` writes `uv.lock` only and never touches an
//       environment — its targetKind is LOCKFILE (R03 amendment, T012
//       review P2-1), not PYTHON_PROJECT_ENV. `uv add --no-sync`
//       likewise touches no environment — it writes only the manifest
//       and lockfile, so its targetKind is PROJECT_METADATA (R04
//       amendment, FIX-R1, GPT final review R1, P2-R1-01).
//   (b) pip operations (`uv pip install` / `uv pip sync`): the
//       pip-compatible environment, discovered in uv's own order
//       (uv docs, pip/environments — R9): `VIRTUAL_ENV`, then
//       `CONDA_PREFIX`, then the nearest `.venv` (cwd or nearest
//       parent), then `--python` / `UV_PYTHON`, then `--system`.
//       `UV_PROJECT_ENVIRONMENT` is deliberately NOT consulted here.
//       `uv pip install --target <dir>` installs into a plain
//       directory, not an environment — its targetKind is
//       PIP_TARGET_DIR (R04 amendment, FIX-R1, P2-R1-01).
//   (c) tool operations (`uv tool install` / `uv tool upgrade`): an
//       isolated environment `<tool-dir>/<tool>` plus the user
//       executable/bin directory (`UV_TOOL_DIR` / `UV_TOOL_BIN_DIR`
//       or the Linux/macOS platform defaults; on Windows explicit
//       variables are required, else UNKNOWN).
//
// Hard rules (frozen spec §6.4 + task brief):
// - A missing key environment path that changes the conclusion yields
//   UNKNOWN with the missing variable named in `unknownReasons`.
// - A system Python path is NEVER inferred: `--system`, and a
//   `--python` value that cannot be resolved to a verifiable
//   environment path, are UNKNOWN, never a guessed path.
// - No subprocess is ever spawned; no network; read-only filesystem
//   checks only (directory existence for env paths).
// - An UNKNOWN resolution MUST NOT carry a targetPath (enforced by
//   the report schema in src/domain/schema.ts).
//
// Rule IDs are stable: the golden fixtures C004/C005 pin
// ["uv.tool-install", "uv.tool-dir"] and
// ["uv.project-add", "uv.project-environment"] respectively.

import { existsSync, statSync } from "node:fs";
import path from "node:path";
import type { UvAst } from "../command/uv.js";
import {
  discoverPythonProject,
  resolveUvEnvironment,
  type EnvironmentSnapshot,
  type PythonProjectDiscovery,
} from "../discovery/index.js";
import {
  ANALYZER_VERSION,
  REPORT_SCHEMA_VERSION,
  type FileEffectEntry,
  type InstallScopeReportV1,
  type Platform,
  type ReasonEntry,
  type ReportPath,
  type TargetKind,
  type Verdict,
} from "../domain/types.js";
import { resolveVersionProfile } from "../domain/versionProfiles.js";

// ---------------------------------------------------------------------------
// Public result type
// ---------------------------------------------------------------------------

/**
 * The resolver's output: exactly the report-shaped fields T008 needs
 * to build an `InstallScopeReportV1` (verdict, target, paths, file
 * effects, reasons, unknown reasons, assumptions), plus the `action`
 * label. `targetPath` is present if and only if verdict is
 * DETERMINATE.
 */
export interface UvResolution {
  verdict: Verdict;
  /** Human-readable action label, e.g. "add dependency". */
  action: string;
  targetKind: TargetKind;
  targetPath?: string;
  /** uv workspace root, when the command resolves inside one. */
  workspaceRoot?: string;
  /** Project root (the report's `packageRoot`), when known. */
  projectRoot?: string;
  paths: ReportPath[];
  fileEffects: FileEffectEntry[];
  reasons: ReasonEntry[];
  unknownReasons: string[];
  assumptions: string[];
}

export interface UvResolverInput {
  cwd: string;
  platform: Platform;
  environment: EnvironmentSnapshot;
  /**
   * Discovery result for `cwd`. When omitted the resolver runs
   * `discoverPythonProject(cwd)` itself (project operations only;
   * pip/tool operations do not need project discovery).
   */
  discovery?: PythonProjectDiscovery;
  /** Manager version from `--manager-version` (validated semver
   *  string, or absent when not given). P044-FIX-R1 (P1-R1-02):
   *  an unsupported version fails closed to UNKNOWN for every uv
   *  operation — the version is unmodeled, so no uv target can be
   *  proven for it. A missing version keeps the current rules
   *  (stable across the modeled uv 0.5.0–0.9.x range) and is
   *  recorded as an assumption on the report. See
   *  src/domain/versionProfiles.ts. */
  managerVersion?: string;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function isDirectory(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function reason(
  ruleId: string,
  message: string,
  evidencePaths: string[],
): ReasonEntry {
  return { ruleId, message, evidencePaths };
}

function unknownResolution(
  action: string,
  unknownReasons: string[],
  extra: Partial<UvResolution> = {},
): UvResolution {
  return {
    verdict: "UNKNOWN",
    action,
    targetKind: "UNKNOWN",
    paths: [],
    fileEffects: [],
    reasons: [],
    unknownReasons,
    assumptions: [],
    ...extra,
  };
}

/** Discovery unknowns that can change a project-operation conclusion.
 *  `VIRTUAL_ENV` / `CONDA_PREFIX` resolution noise is excluded: project
 *  operations ignore those variables unless `--active` is given. */
const PROJECT_BLOCKING_UNKNOWN_RULES = new Set([
  "discovery.no-python-project",
  "discovery.platform-mismatch",
  "discovery.symlink-marker",
  "discovery.unreadable-pyproject-toml",
  "discovery.unparseable-pyproject-toml",
  "discovery.uv-workspace-members-missing",
  "discovery.uv-workspace-exclude-unsupported",
  "discovery.unsupported-workspace-glob",
  "discovery.competing-workspace-roots",
  "discovery.internal-error",
  "discovery.relative-path-unresolvable",
]);

function projectBlockingUnknowns(
  discovery: PythonProjectDiscovery,
): string[] {
  return discovery.unknown
    .filter((u) => PROJECT_BLOCKING_UNKNOWN_RULES.has(u.ruleId))
    .map((u) => u.reason);
}

/**
 * Resolve the project discovery to use. `--project <path>` selects a
 * different project directory than the cwd, so discovery is re-run
 * against it; otherwise the caller-supplied (or freshly run) discovery
 * for the cwd is used. Returns the discovery plus the effective
 * project base, or an UNKNOWN resolution when `--project` is unusable.
 */
function resolveProjectDiscovery(
  ast: UvAst,
  input: UvResolverInput,
): { discovery: PythonProjectDiscovery } | { unknown: UvResolution } {
  if (ast.project === undefined) {
    const discovery =
      input.discovery ??
      discoverPythonProject(input.cwd, {
        platform: input.platform,
        environment: input.environment,
      });
    return { discovery };
  }
  // `--project` may name a directory or a pyproject.toml file.
  const raw = ast.project;
  const resolved = path.isAbsolute(raw)
    ? path.normalize(raw)
    : path.resolve(input.cwd, raw);
  const base = resolved.endsWith(`${path.sep}pyproject.toml`) ||
    resolved === "pyproject.toml"
    ? path.dirname(resolved)
    : resolved;
  if (!isDirectory(base)) {
    return {
      unknown: unknownResolution(actionLabel(ast), [
        `--project "${raw}" does not resolve to an existing directory ("${base}"); the project cannot be located without it`,
      ]),
    };
  }
  const discovery = discoverPythonProject(base, {
    platform: input.platform,
    environment: input.environment,
  });
  return { discovery };
}

/** The nearest `.venv` directory at or above `start`, walking the
 *  ancestor chain (uv pip discovery, R9: ".venv in the current
 *  directory, or in the nearest parent directory"). */
function nearestVenv(start: string): string | undefined {
  let dir = path.resolve(start);
  for (;;) {
    const candidate = path.join(dir, ".venv");
    if (isDirectory(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * A `--python` / `UV_PYTHON` value resolves to a verifiable
 * environment directory only when it names a real virtual
 * environment, proven by the PEP 405 marker `pyvenv.cfg`:
 * either the venv root itself, or an interpreter inside a
 * `<venv>/bin/python` (POSIX) or `<venv>/Scripts/python.exe`
 * (Windows) layout. A bare version spec ("3.12", "cpython@3.12")
 * names no path and cannot be located without running uv, so it is
 * unresolvable — and a system interpreter path (no pyvenv.cfg at
 * its prefix) never yields a guessed environment path.
 */
function pythonSpecToVenvRoot(
  spec: string,
  cwd: string,
): string | undefined {
  const looksLikePath =
    spec.includes("/") || spec.includes("\\") || spec.includes(path.sep);
  if (!looksLikePath) return undefined;
  const given = path.isAbsolute(spec)
    ? path.normalize(spec)
    : path.resolve(cwd, spec);
  // The value may itself be the venv root (uv accepts that).
  if (isDirectory(given) && existsSync(path.join(given, "pyvenv.cfg"))) {
    return given;
  }
  const dir = path.dirname(given);
  const dirName = path.basename(dir).toLowerCase();
  if (dirName !== "bin" && dirName !== "scripts") return undefined;
  const venvRoot = path.dirname(dir);
  return isDirectory(venvRoot) &&
    existsSync(path.join(venvRoot, "pyvenv.cfg"))
    ? venvRoot
    : undefined;
}

function actionLabel(ast: UvAst): string {
  switch (ast.action) {
    case "add":
      return "add dependency";
    case "sync":
      return "sync project environment";
    case "lock":
      return "update lockfile";
    case "pip-install":
      return "pip install";
    case "pip-sync":
      return "pip sync";
    case "tool-install":
      return "install tool";
    case "tool-upgrade":
      return "upgrade tool";
  }
}

/** Manifest/lockfile effects shared by the project operations. */
function projectFileEffects(options: {
  manifestPath?: string;
  lockPath?: string;
  manifestEffect: "WILL_WRITE" | "READ_ONLY";
  lockEffect: "WILL_WRITE" | "MAY_WRITE" | "READ_ONLY";
  manifestReason: string;
  lockReason: string;
}): FileEffectEntry[] {
  const effects: FileEffectEntry[] = [];
  if (options.manifestPath !== undefined) {
    effects.push({
      path: options.manifestPath,
      effect: options.manifestEffect,
      reason: options.manifestReason,
    });
  }
  if (options.lockPath !== undefined) {
    effects.push({
      path: options.lockPath,
      effect: options.lockEffect,
      reason: options.lockReason,
    });
  }
  return effects;
}

// ---------------------------------------------------------------------------
// (a) Project operations: add / sync / lock
// ---------------------------------------------------------------------------

function resolveProjectOperation(
  ast: UvAst,
  input: UvResolverInput,
): UvResolution {
  const action = actionLabel(ast);
  const discovered = resolveProjectDiscovery(ast, input);
  if ("unknown" in discovered) return discovered.unknown;
  const discovery = discovered.discovery;

  // Fail closed on any discovery unknown that can change the project
  // conclusion (missing project, unreadable/unparseable manifest,
  // unprovable workspace membership, ...).
  const blocking = projectBlockingUnknowns(discovery);
  if (blocking.length > 0) {
    // R03 (T012 review P3-1): the no-project UNKNOWN used to return
    // `reasons: []` while `unknownReasons` held the explanation, so
    // the UI's explanation chain rendered empty. Mirror the
    // no-project unknown as a derivation reason (`uv.no-project`) so
    // the reason chain is never empty for this path.
    const noProjectUnknown = discovery.unknown.find(
      (u) => u.ruleId === "discovery.no-python-project",
    );
    return unknownResolution(action, blocking, {
      reasons: [
        ...(noProjectUnknown !== undefined
          ? [reason("uv.no-project", noProjectUnknown.reason, [])]
          : []),
        ...discovery.reasons,
      ],
      assumptions: [...discovery.assumptions],
      paths: discovery.evidencePaths.map((p) => ({
        kind: "evidence",
        path: p,
        status: "DETERMINATE" as const,
      })),
    });
  }
  if (discovery.projectRoot === undefined && discovery.workspaceRoot === undefined) {
    // R03 (T012 review P3-1): the no-project UNKNOWN path used to
    // return `reasons: []` while `unknownReasons` carried the
    // explanation, so the UI's explanation chain rendered empty. The
    // derivation chain must contain at least the rule that produced
    // the UNKNOWN, mirroring the unknown reason.
    const noProjectReason =
      "no uv project or workspace root found at or above the current directory, so no project environment can be derived";
    return unknownResolution(action, [noProjectReason], {
      reasons: [
        reason("uv.no-project", noProjectReason, []),
        ...discovery.reasons,
      ],
      assumptions: [...discovery.assumptions],
    });
  }

  // `--package <name>` selects one workspace member (or the project
  // itself). An unlisted name cannot be proven to exist.
  let memberRoot = discovery.projectRoot;
  let manifestPath = discovery.projectManifestPath;
  if (ast.package !== undefined) {
    const named = discovery.members.find((m) => m.name === ast.package);
    if (named !== undefined) {
      memberRoot = named.dir;
      manifestPath = path.join(named.dir, "pyproject.toml");
    } else if (
      discovery.projectName === ast.package &&
      discovery.projectRoot !== undefined
    ) {
      memberRoot = discovery.projectRoot;
      manifestPath = discovery.projectManifestPath;
    } else {
      return unknownResolution(action, [
        `--package "${ast.package}" does not match any workspace member or the project itself, so the target package cannot be located`,
      ], {
        reasons: discovery.reasons,
        assumptions: [...discovery.assumptions],
      });
    }
  }

  const lockPath =
    discovery.uvLockPath ??
    (discovery.workspaceRoot !== undefined || discovery.projectRoot !== undefined
      ? path.join(
          discovery.workspaceRoot ?? (discovery.projectRoot as string),
          "uv.lock",
        )
      : undefined);

  const paths: ReportPath[] = [];
  if (memberRoot !== undefined) {
    paths.push({ kind: "project-root", path: memberRoot, status: "DETERMINATE" });
  }
  if (discovery.workspaceRoot !== undefined) {
    paths.push({
      kind: "workspace-root",
      path: discovery.workspaceRoot,
      status: "DETERMINATE",
    });
  }

  // `uv lock` touches no environment at all: it only writes uv.lock.
  if (ast.action === "lock") {
    if (lockPath === undefined) {
      return unknownResolution(action, [
        "no project or workspace root found, so the uv.lock location cannot be derived",
      ]);
    }
    const checkOnly = ast.check;
    return {
      verdict: "DETERMINATE",
      action,
      // R03 amendment (T012 review P2-1): the lockfile is the target,
      // not an environment — `uv lock` never installs into one
      // (PROJECT_BOOK.md §6.3: "不把它误报成环境安装").
      targetKind: "LOCKFILE",
      // The lockfile is the target of the operation; no environment
      // is installed into, so the target path is the lockfile itself.
      targetPath: lockPath,
      ...(discovery.workspaceRoot !== undefined
        ? { workspaceRoot: discovery.workspaceRoot }
        : {}),
      ...(memberRoot !== undefined ? { projectRoot: memberRoot } : {}),
      paths: [
        ...paths,
        { kind: "lockfile", path: lockPath, status: "DETERMINATE" },
      ],
      fileEffects: projectFileEffects({
        manifestPath,
        lockPath,
        manifestEffect: "READ_ONLY",
        lockEffect: checkOnly ? "READ_ONLY" : "WILL_WRITE",
        manifestReason: "uv lock does not modify pyproject.toml",
        lockReason: checkOnly
          ? "uv lock --check only verifies the lockfile without writing it"
          : "uv lock writes uv.lock",
      }),
      reasons: [
        reason(
          "uv.project-lock",
          checkOnly
            ? `uv lock --check verifies "${lockPath}" without writing it and installs into no environment`
            : `uv lock writes "${lockPath}" only; it does not install into any environment`,
          lockPath !== undefined ? [lockPath] : [],
        ),
      ],
      unknownReasons: [],
      assumptions: [...discovery.assumptions],
    };
  }

  // add / sync: `--system` selects the system environment, whose path
  // is never inferred — UNKNOWN (hard rule).
  if (ast.system) {
    return unknownResolution(action, [
      "--system selects the system Python environment, whose path cannot be derived from the environment snapshot; no system Python path is ever inferred",
    ], {
      reasons: [
        reason(
          "uv.project-system",
          "--system was given, so the project environment is not the target",
          [],
        ),
        ...discovery.reasons,
      ],
      assumptions: [...discovery.assumptions],
      paths,
    });
  }

  // Target environment: `--active` selects VIRTUAL_ENV; otherwise the
  // project environment (UV_PROJECT_ENVIRONMENT or the default .venv).
  // P044-FIX-T012-R02 (P1-2): when discovery proves the project is a
  // workspace member (`isWorkspaceMember`, reported by discovery —
  // never re-derived here), the default environment is the shared
  // `<workspaceRoot>/.venv`, not `<member>/.venv` (uv docs,
  // Workspaces: "All members install into the workspace root's
  // `.venv`"). An explicit UV_PROJECT_ENVIRONMENT override still
  // wins, and a member's own `.venv` applies only when the member is
  // itself a standalone project (no workspace root above it).
  // P044-FIX-R1 (P1-R1-01): a relative UV_PROJECT_ENVIRONMENT
  // override was already resolved by discovery against the workspace
  // root (uv docs, Projects / Configuration), so the value used
  // here is correct for member and root cwds alike.
  let targetEnv: string | undefined;
  let envSource: string;
  const envReasons: ReasonEntry[] = [];
  if (ast.active) {
    const activeEnv = discovery.activeVirtualEnv;
    if (activeEnv === undefined || activeEnv === "") {
      return unknownResolution(action, [
        "--active selects the active environment, but VIRTUAL_ENV is not set in the environment snapshot, so the active environment cannot be located",
      ], {
        reasons: [
          reason(
            "uv.project-active",
            "--active was given, so the target is the VIRTUAL_ENV environment, not the project environment",
            [],
          ),
          ...discovery.reasons,
        ],
        assumptions: [...discovery.assumptions],
        paths,
      });
    }
    if (!isDirectory(activeEnv)) {
      return unknownResolution(action, [
        `VIRTUAL_ENV "${activeEnv}" (selected by --active) does not point to an existing directory, so the active environment cannot be verified`,
      ], {
        reasons: [
          reason(
            "uv.project-active",
            "--active was given, so the target is the VIRTUAL_ENV environment, not the project environment",
            [],
          ),
          ...discovery.reasons,
        ],
        assumptions: [...discovery.assumptions],
        paths,
      });
    }
    targetEnv = activeEnv;
    envSource = "active-virtual-env";
    envReasons.push(
      reason(
        "uv.project-active",
        `--active selects the active environment "${activeEnv}" (VIRTUAL_ENV); the project environment is not used`,
        [],
      ),
    );
  } else {
    const memberDefaultEnv =
      discovery.projectEnvironmentSource === "default-dot-venv" &&
      discovery.isWorkspaceMember === true &&
      discovery.workspaceRoot !== undefined &&
      discovery.projectRoot !== undefined &&
      discovery.workspaceRoot !== discovery.projectRoot;
    targetEnv = memberDefaultEnv
      ? path.join(discovery.workspaceRoot as string, ".venv")
      : discovery.projectEnvironment;
    envSource =
      discovery.projectEnvironmentSource === "uv-project-environment"
        ? "UV_PROJECT_ENVIRONMENT"
        : "default .venv";
    if (targetEnv === undefined) {
      return unknownResolution(action, [
        "no project environment could be derived: no project root and no UV_PROJECT_ENVIRONMENT override",
      ], {
        reasons: [...discovery.reasons],
        assumptions: [...discovery.assumptions],
        paths,
      });
    }
    envReasons.push(
      reason(
        "uv.project-environment",
        envSource === "UV_PROJECT_ENVIRONMENT"
          ? `project environment is "${targetEnv}" (UV_PROJECT_ENVIRONMENT override)`
          : memberDefaultEnv
            ? `project environment is "${targetEnv}" (default .venv under the workspace root — uv workspaces share one environment at the root, so a member has no environment of its own)`
            : `project environment is "${targetEnv}" (default .venv under the project root)`,
        discovery.projectManifestPath !== undefined
          ? [discovery.projectManifestPath]
          : [],
      ),
    );
  }

  // The project environment is the target of `uv add` (unless
  // --no-sync, which touches no environment — R04, P2-R1-01) and
  // `uv sync`; a --no-sync add lists only the manifest and lockfile
  // below. (`uv lock` already returned above, before this push.)
  if (!(ast.action === "add" && ast.noSync)) {
    paths.push({
      kind: "project-environment",
      path: targetEnv,
      status: "DETERMINATE",
    });
  }
  if (manifestPath !== undefined) {
    paths.push({ kind: "manifest", path: manifestPath, status: "DETERMINATE" });
  }
  if (lockPath !== undefined) {
    paths.push({ kind: "lockfile", path: lockPath, status: "DETERMINATE" });
  }

  if (ast.action === "add") {
    const noSync = ast.noSync;
    const lockFrozen = ast.frozen || ast.locked;
    const effects = projectFileEffects({
      manifestPath,
      lockPath,
      manifestEffect: "WILL_WRITE",
      lockEffect: lockFrozen ? "READ_ONLY" : "MAY_WRITE",
      manifestReason: "uv add records the dependency in pyproject.toml",
      lockReason: lockFrozen
        ? "--frozen/--locked was given, so uv add does not update uv.lock"
        : "uv add updates uv.lock to record the resolved dependency",
    });
    if (noSync) {
      // R04 amendment (P044-FIX-R1, GPT final review R1, P2-R1-01):
      // `uv add --no-sync` writes only the manifest and lockfile
      // and never syncs the project environment, so the target is
      // the project metadata, not the environment. Reporting
      // PYTHON_PROJECT_ENV here mislabelled a metadata-only
      // operation as an environment install (PROJECT_BOOK.md §6.3).
      if (manifestPath === undefined) {
        return unknownResolution(action, [
          "uv add --no-sync writes the project manifest, but no pyproject.toml could be located",
        ]);
      }
      return {
        verdict: "DETERMINATE",
        action,
        targetKind: "PROJECT_METADATA",
        targetPath: manifestPath,
        ...(discovery.workspaceRoot !== undefined
          ? { workspaceRoot: discovery.workspaceRoot }
          : {}),
        ...(memberRoot !== undefined ? { projectRoot: memberRoot } : {}),
        paths,
        fileEffects: effects,
        reasons: [
          reason(
            "uv.project-add-no-sync",
            `uv add --no-sync writes the manifest and lockfile for "${ast.packages.join(" ")}" but does not sync the project environment; no environment is the target`,
            [manifestPath],
          ),
        ],
        unknownReasons: [],
        assumptions: [...discovery.assumptions],
      };
    }
    return {
      verdict: "DETERMINATE",
      action,
      targetKind: "PYTHON_PROJECT_ENV",
      targetPath: targetEnv,
      ...(discovery.workspaceRoot !== undefined
        ? { workspaceRoot: discovery.workspaceRoot }
        : {}),
      ...(memberRoot !== undefined ? { projectRoot: memberRoot } : {}),
      paths,
      fileEffects: effects,
      reasons: [
        reason(
          "uv.project-add",
          `uv add writes the manifest and lockfile for "${ast.packages.join(" ")}" and syncs the project environment`,
          manifestPath !== undefined ? [manifestPath] : [],
        ),
        ...envReasons,
      ],
      unknownReasons: [],
      assumptions: [...discovery.assumptions],
    };
  }

  // sync
  const syncCheckOnly = ast.check;
  const syncLockFrozen = ast.frozen || ast.locked || ast.check;
  return {
    verdict: "DETERMINATE",
    action,
    targetKind: "PYTHON_PROJECT_ENV",
    targetPath: targetEnv,
    ...(discovery.workspaceRoot !== undefined
      ? { workspaceRoot: discovery.workspaceRoot }
      : {}),
    ...(memberRoot !== undefined ? { projectRoot: memberRoot } : {}),
    paths,
    fileEffects: projectFileEffects({
      manifestPath,
      lockPath,
      manifestEffect: "READ_ONLY",
      lockEffect: syncLockFrozen ? "READ_ONLY" : "MAY_WRITE",
      manifestReason: "uv sync does not modify pyproject.toml",
      lockReason: syncLockFrozen
        ? "--frozen/--locked/--check was given, so uv sync does not update uv.lock"
        : "uv sync updates uv.lock when the lock is out of date",
    }),
    reasons: [
      reason(
        "uv.project-sync",
        syncCheckOnly
          ? "uv sync --check only verifies the project environment is in sync; it writes nothing"
          : ast.allPackages
            ? "uv sync --all-packages syncs every workspace package into the project environment"
            : "uv sync brings the project environment in line with the lockfile",
        manifestPath !== undefined ? [manifestPath] : [],
      ),
      ...envReasons,
    ],
    unknownReasons: [],
    assumptions: [...discovery.assumptions],
  };
}

// ---------------------------------------------------------------------------
// (b) pip operations: pip install / pip sync
// ---------------------------------------------------------------------------

function resolvePipOperation(
  ast: UvAst,
  input: UvResolverInput,
): UvResolution {
  const action = actionLabel(ast);
  const cwd = path.resolve(input.cwd);
  const env = input.environment;

  const basePaths: ReportPath[] = [];
  const baseReasons: ReasonEntry[] = [];
  const assumptions: string[] = [];

  // `--target <path>` installs into that directory directly, ahead of
  // any environment discovery.
  if (ast.target !== undefined) {
    const targetDir = path.isAbsolute(ast.target)
      ? path.normalize(ast.target)
      : path.resolve(cwd, ast.target);
    return {
      verdict: "DETERMINATE",
      action,
      // R04 amendment (P044-FIX-R1, GPT final review R1, P2-R1-01):
      // a `--target` directory is a plain install directory, not a
      // virtual environment — reporting PYTHON_PIP_ENV mislabelled
      // it as one. PIP_TARGET_DIR names the directory itself.
      targetKind: "PIP_TARGET_DIR",
      targetPath: targetDir,
      paths: [
        { kind: "pip-target", path: targetDir, status: "DETERMINATE" },
      ],
      fileEffects: [
        {
          path: targetDir,
          effect: "WILL_WRITE",
          reason:
            "uv pip install --target writes the package files directly into the target directory",
        },
      ],
      reasons: [
        reason(
          "uv.pip-target",
          `--target selects "${targetDir}" directly; no virtual environment is used`,
          [],
        ),
      ],
      unknownReasons: [],
      assumptions,
    };
  }

  // `--prefix <path>` installs into <prefix>/lib/pythonX.Y/...
  // whose layout depends on the interpreter version, which is not in
  // the snapshot — the exact target path cannot be derived.
  if (ast.prefix !== undefined) {
    return unknownResolution(action, [
      `--prefix "${ast.prefix}" installs into a version-dependent site-packages path under the prefix, which cannot be derived without knowing the interpreter version`,
    ], {
      reasons: [
        reason(
          "uv.pip-prefix",
          "--prefix was given, so the install target is a version-dependent path under the prefix",
          [],
        ),
      ],
    });
  }

  // `--system` skips virtual environments and installs into the
  // system Python — whose path is never inferred.
  if (ast.system) {
    return unknownResolution(action, [
      "--system selects the system Python environment, whose path cannot be derived from the environment snapshot; no system Python path is ever inferred",
    ], {
      reasons: [
        reason(
          "uv.pip-system",
          "--system was given, so virtual environments are skipped and the system Python is the target",
          [],
        ),
      ],
      paths: [{ kind: "system-python", status: "UNKNOWN" }],
    });
  }

  // `--python` / `UV_PYTHON`: only a verifiable interpreter path
  // inside a venv layout resolves to an environment directory. A
  // version spec cannot be located without running uv.
  const pythonSpec = ast.python ?? env.UV_PYTHON;
  if (pythonSpec !== undefined && pythonSpec !== "") {
    const venvRoot = pythonSpecToVenvRoot(pythonSpec, cwd);
    if (venvRoot === undefined) {
      const looksLikePath =
        pythonSpec.includes("/") || pythonSpec.includes("\\");
      return unknownResolution(action, [
        looksLikePath
          ? `--python "${pythonSpec}" does not resolve to a verifiable virtual environment directory, so the target environment cannot be located without running uv`
          : `--python "${pythonSpec}" names a Python version, not a path; the interpreter matching it cannot be located without running uv`,
      ], {
        reasons: [
          reason(
            "uv.pip-python",
            `--python "${pythonSpec}" was given, so the target is the environment of that interpreter`,
            [],
          ),
        ],
        paths: [{ kind: "pip-environment", status: "UNKNOWN" }],
      });
    }
    return {
      verdict: "DETERMINATE",
      action,
      targetKind: "PYTHON_PIP_ENV",
      targetPath: venvRoot,
      paths: [
        { kind: "pip-environment", path: venvRoot, status: "DETERMINATE" },
      ],
      fileEffects: [],
      reasons: [
        reason(
          "uv.pip-python",
          `--python "${pythonSpec}" selects the interpreter in "${venvRoot}"`,
          [],
        ),
      ],
      unknownReasons: [],
      assumptions,
    };
  }

  // uv pip environment discovery order (R9): VIRTUAL_ENV, then
  // CONDA_PREFIX, then the nearest .venv. UV_PROJECT_ENVIRONMENT is
  // deliberately NOT consulted: it configures project operations,
  // not pip operations.
  const uvEnv = resolveUvEnvironment(env, input.platform, {
    cwd,
    includeToolDirs: false,
  });
  assumptions.push(...uvEnv.assumptions);
  if (uvEnv.virtualEnv !== undefined) {
    if (!isDirectory(uvEnv.virtualEnv)) {
      return unknownResolution(action, [
        `VIRTUAL_ENV "${uvEnv.virtualEnv}" does not point to an existing directory, so the pip target environment cannot be verified`,
      ], {
        reasons: [
          reason(
            "uv.pip-virtual-env",
            `VIRTUAL_ENV "${uvEnv.virtualEnv}" is the first pip environment candidate`,
            [],
          ),
        ],
        paths: [{ kind: "pip-environment", status: "UNKNOWN" }],
        assumptions,
      });
    }
    return {
      verdict: "DETERMINATE",
      action,
      targetKind: "PYTHON_PIP_ENV",
      targetPath: uvEnv.virtualEnv,
      paths: [
        { kind: "pip-environment", path: uvEnv.virtualEnv, status: "DETERMINATE" },
      ],
      fileEffects: [],
      reasons: [
        reason(
          "uv.pip-virtual-env",
          `VIRTUAL_ENV "${uvEnv.virtualEnv}" is the active environment, so uv pip installs into it`,
          [],
        ),
      ],
      unknownReasons: [],
      assumptions,
    };
  }
  if (uvEnv.condaPrefix !== undefined) {
    if (!isDirectory(uvEnv.condaPrefix)) {
      return unknownResolution(action, [
        `CONDA_PREFIX "${uvEnv.condaPrefix}" does not point to an existing directory, so the pip target environment cannot be verified`,
      ], {
        reasons: [
          reason(
            "uv.pip-conda-prefix",
            `CONDA_PREFIX "${uvEnv.condaPrefix}" is the active Conda environment`,
            [],
          ),
        ],
        paths: [{ kind: "pip-environment", status: "UNKNOWN" }],
        assumptions,
      });
    }
    return {
      verdict: "DETERMINATE",
      action,
      targetKind: "PYTHON_PIP_ENV",
      targetPath: uvEnv.condaPrefix,
      paths: [
        { kind: "pip-environment", path: uvEnv.condaPrefix, status: "DETERMINATE" },
      ],
      fileEffects: [],
      reasons: [
        reason(
          "uv.pip-conda-prefix",
          `CONDA_PREFIX "${uvEnv.condaPrefix}" is the active Conda environment, so uv pip installs into it`,
          [],
        ),
      ],
      unknownReasons: [],
      assumptions,
    };
  }

  const venv = nearestVenv(cwd);
  if (venv !== undefined) {
    return {
      verdict: "DETERMINATE",
      action,
      targetKind: "PYTHON_PIP_ENV",
      targetPath: venv,
      paths: [
        { kind: "pip-environment", path: venv, status: "DETERMINATE" },
      ],
      fileEffects: [],
      reasons: [
        reason(
          "uv.pip-nearest-venv",
          `no VIRTUAL_ENV or CONDA_PREFIX is set, so uv pip uses the nearest .venv at "${venv}"`,
          [],
        ),
      ],
      unknownReasons: [],
      assumptions,
    };
  }

  // No environment found: uv would interactively prompt to create
  // .venv in the current directory, which is not a determinate target.
  return unknownResolution(action, [
    "no VIRTUAL_ENV, CONDA_PREFIX, .venv, --python or --system target could be found, so uv pip would prompt to create a .venv in the current directory; the target is not determinate",
  ], {
    reasons: [
      reason(
        "uv.pip-no-environment",
        "no pip environment candidate was found at or above the current directory",
        [],
      ),
      ...baseReasons,
    ],
    paths: basePaths,
    assumptions,
  });
}

// ---------------------------------------------------------------------------
// (c) Tool operations: tool install / tool upgrade
// ---------------------------------------------------------------------------

function resolveToolOperation(
  ast: UvAst,
  input: UvResolverInput,
): UvResolution {
  const action = actionLabel(ast);
  const cwd = path.resolve(input.cwd);

  // Tool names become directory names: reject path separators and
  // parent traversal outright rather than deriving an unsafe path.
  for (const name of ast.packages) {
    if (
      name.includes("/") ||
      name.includes("\\") ||
      name === "." ||
      name === ".." ||
      name.includes("..")
    ) {
      return unknownResolution(action, [
        `tool name "${name}" cannot be used as an isolated tool environment directory name`,
      ]);
    }
  }

  const uvEnv = resolveUvEnvironment(input.environment, input.platform, {
    cwd,
    includeToolDirs: true,
  });
  const toolDir = uvEnv.toolDir;
  const toolBinDir = uvEnv.toolBinDir;
  if (toolDir === undefined || toolBinDir === undefined) {
    const missing: string[] = [];
    if (toolDir === undefined) missing.push("UV_TOOL_DIR");
    if (toolBinDir === undefined) missing.push("UV_TOOL_BIN_DIR");
    return unknownResolution(action, [
      ...uvEnv.unknown.map((u) => u.reason),
      `uv tool directories cannot be derived on this platform without ${missing.join(" and ")} in the environment snapshot`,
    ], {
      reasons: [
        reason(
          "uv.tool-dir",
          "the uv tool environment directory could not be derived",
          [],
        ),
      ],
      assumptions: [...uvEnv.assumptions],
    });
  }

  const paths: ReportPath[] = [
    { kind: "tool-dir", path: toolDir, status: "DETERMINATE" },
    { kind: "tool-bin-dir", path: toolBinDir, status: "DETERMINATE" },
  ];
  const toolDirReason = reason(
    "uv.tool-dir",
    `uv tool environments live under "${toolDir}" and executables are linked into "${toolBinDir}"`,
    [],
  );

  if (ast.action === "tool-upgrade" && ast.all) {
    return {
      verdict: "DETERMINATE",
      action,
      targetKind: "UV_TOOL_ENV",
      targetPath: toolDir,
      paths,
      fileEffects: [],
      reasons: [
        reason(
          "uv.tool-upgrade",
          "uv tool upgrade --all upgrades every tool environment under the tool directory",
          [],
        ),
        toolDirReason,
      ],
      unknownReasons: [],
      assumptions: [...uvEnv.assumptions],
    };
  }

  // Single tool: <tool-dir>/<tool>. Several tools at once target the
  // tool directory as a whole; each tool environment is listed.
  const toolNames = ast.packages;
  const toolEnvDirs = toolNames.map((name) => path.join(toolDir, name));
  for (const dir of toolEnvDirs) {
    paths.push({ kind: "tool-environment", path: dir, status: "DETERMINATE" });
  }
  const targetPath =
    toolEnvDirs.length === 1 ? (toolEnvDirs[0] as string) : toolDir;
  const actionRule =
    ast.action === "tool-install" ? "uv.tool-install" : "uv.tool-upgrade";
  const actionMessage =
    ast.action === "tool-install"
      ? toolNames.length === 1
        ? `uv tool install creates the isolated environment "${toolEnvDirs[0]}" for "${toolNames[0]}" and links its executables into "${toolBinDir}"`
        : `uv tool install creates one isolated environment per tool under "${toolDir}" and links executables into "${toolBinDir}"`
      : toolNames.length === 1
        ? `uv tool upgrade upgrades the isolated environment "${toolEnvDirs[0]}" for "${toolNames[0]}"`
        : `uv tool upgrade upgrades the isolated environments for ${toolNames.map((n) => `"${n}"`).join(", ")} under "${toolDir}"`;
  return {
    verdict: "DETERMINATE",
    action,
    targetKind: "UV_TOOL_ENV",
    targetPath,
    paths,
    fileEffects: [],
    reasons: [reason(actionRule, actionMessage, []), toolDirReason],
    unknownReasons: [],
    assumptions: [
      ...uvEnv.assumptions,
      ...(ast.fromPackage !== undefined
        ? [`tool installed --from "${ast.fromPackage}"; the isolated environment is named after the tool, not the source package`]
        : []),
    ],
  };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Resolve one parsed uv command to its install target.
 *
 * Pure except for read-only filesystem existence checks (environment
 * directories, nearest `.venv`, `--project` resolution) and the
 * discovery it runs when no discovery result is supplied. Never
 * spawns a subprocess, never writes, never guesses a path.
 */
export function resolveUv(ast: UvAst, input: UvResolverInput): UvResolution {
  // P044-FIX-R1 (P1-R1-02): an unsupported uv version is unmodeled,
  // so no uv target can be proven for it — every operation fails
  // closed to UNKNOWN instead of assuming the current layout. A
  // missing version keeps the current rules (stable across the
  // modeled uv 0.5.0–0.9.x range) and is recorded as an assumption
  // on the resolution below.
  const versionProfile = resolveVersionProfile("uv", input.managerVersion);
  if (versionProfile.status === "unsupported") {
    return unknownResolution(
      actionLabel(ast),
      [versionProfile.reason],
      {
        reasons: [
          reason("uv.version-unsupported", versionProfile.reason, []),
        ],
        paths: [],
      },
    );
  }
  let resolution: UvResolution;
  switch (ast.action) {
    case "add":
    case "sync":
    case "lock":
      resolution = resolveProjectOperation(ast, input);
      break;
    case "pip-install":
    case "pip-sync":
      resolution = resolvePipOperation(ast, input);
      break;
    case "tool-install":
    case "tool-upgrade":
      resolution = resolveToolOperation(ast, input);
      break;
  }
  if (versionProfile.status === "missing") {
    resolution.assumptions = [
      ...resolution.assumptions,
      "no --manager-version was given; the uv layout is stable across the modeled range (uv 0.5.0–0.9.x), so the current layout is assumed",
    ];
  }
  return resolution;
}

/**
 * Build a full `InstallScopeReportV1` from a uv resolution. Provided
 * for T008/report callers that want the report shape directly; the
 * resolver itself returns the lighter `UvResolution`.
 */
export function uvResolutionToReport(
  resolution: UvResolution,
  input: UvResolverInput,
): InstallScopeReportV1 {
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    verdict: resolution.verdict,
    manager: "uv",
    action: resolution.action,
    cwd: path.resolve(input.cwd),
    ...(resolution.workspaceRoot !== undefined
      ? { workspaceRoot: resolution.workspaceRoot }
      : {}),
    ...(resolution.projectRoot !== undefined
      ? { packageRoot: resolution.projectRoot }
      : {}),
    targetKind: resolution.targetKind,
    ...(resolution.targetPath !== undefined
      ? { targetPath: resolution.targetPath }
      : {}),
    paths: resolution.paths,
    fileEffects: resolution.fileEffects,
    reasons: resolution.reasons,
    unknownReasons: resolution.unknownReasons,
    assumptions: resolution.assumptions,
    analyzerVersion: ANALYZER_VERSION,
  };
}
