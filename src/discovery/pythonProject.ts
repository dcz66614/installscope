// P044-T004: uv Python project / workspace discovery.
//
// Walks ONLY the cwd ancestor chain (PROJECT_BOOK.md §10.2) looking for
// `pyproject.toml` markers. A pyproject counts as a uv project when it
// declares `[project]`, and as a uv workspace root when it declares
// `[tool.uv.workspace]` (a root without `[project]` is a virtual
// workspace root). A pyproject with neither is not a uv marker — the
// walk continues upward past it.
//
// Rules (PROJECT_BOOK.md §5.2, §6.3, §6.4, §10.2):
// - `uv add` / `uv sync` target the project environment, normally
//   `<project>/.venv`, overridable by `UV_PROJECT_ENVIRONMENT`. A
//   relative `UV_PROJECT_ENVIRONMENT` is resolved against the
//   workspace root (uv docs, Projects / Configuration: "If a
//   relative path is provided, it will be resolved relative to the
//   workspace root"); a standalone project with no workspace root
//   above it falls back to the project root. `VIRTUAL_ENV` is
//   reported as a known fact for the `uv pip` resolver but is NEVER
//   used for project operations.
// - `[tool.uv.workspace]` member globs use the same supported subset
//   as Node workspaces (see common.ts). A missing `members` list, a
//   non-empty `exclude` list, or an unsupported glob makes membership
//   UNKNOWN. Multiple competing workspace roots that both claim the
//   project are UNKNOWN.
// - In a uv workspace the lockfile lives at the workspace root
//   (`uv.lock`); for a standalone project it lives at the project root.
// - No recursion, no source files, no symlink following out of the
//   repository; an unparseable or symlinked marker is UNKNOWN.

import { statSync } from "node:fs";
import path from "node:path";
import { parse as parseToml } from "smol-toml";
import type { Platform } from "../domain/types.js";
import { resolveUvEnvironment, type EnvironmentSnapshot } from "./config.js";
import {
  ancestorChain,
  canonicalizeCwd,
  discoveryUnknown,
  isInsideRoot,
  listWorkspaceMembers,
  markerKind,
  matchWorkspacePattern,
  readRegularFile,
  relativePosix,
  unsupportedGlobReason,
  type DiscoveryReason,
  type DiscoveryUnknown,
} from "./common.js";

export interface PythonProjectMember {
  dir: string;
  name?: string;
}

export interface PythonProjectDiscovery {
  cwd: string;
  /** Nearest pyproject.toml that declares `[project]`. */
  projectRoot?: string;
  projectName?: string;
  projectManifestPath?: string;
  /** Nearest `[tool.uv.workspace]` root at or above the project root. */
  workspaceRoot?: string;
  workspaceMemberPatterns?: string[];
  /** True when the project is a member of (or is) its workspace root;
   *  undefined when membership could not be proven. */
  isWorkspaceMember?: boolean;
  /** True when the workspace root has no `[project]` of its own. */
  isVirtualWorkspaceRoot: boolean;
  members: PythonProjectMember[];
  /** `uv.lock`: workspace root when in a workspace, else project root. */
  uvLockPath?: string;
  /** Resolved project environment directory. */
  projectEnvironment?: string;
  projectEnvironmentExists: boolean;
  projectEnvironmentSource:
    | "uv-project-environment"
    | "default-dot-venv"
    | "none";
  /** An existing `.venv` directory found at the project (else workspace)
   *  root, if any. */
  discoveredVenvPath?: string;
  /** Active virtual environment from the snapshot (`VIRTUAL_ENV`).
   *  Reported for the `uv pip` resolver; project operations ignore it. */
  activeVirtualEnv?: string;
  /** Active Conda prefix from the snapshot (`CONDA_PREFIX`). */
  condaPrefix?: string;
  unknown: DiscoveryUnknown[];
  reasons: DiscoveryReason[];
  evidencePaths: string[];
  assumptions: string[];
}

export interface DiscoverPythonProjectOptions {
  platform?: Platform;
  environment?: EnvironmentSnapshot;
}

interface PyprojectEntry {
  dir: string;
  manifestPath: string;
  hasProject: boolean;
  projectName?: string;
  hasUvWorkspace: boolean;
  members?: string[];
  exclude?: string[];
}

/** Parse one pyproject.toml text. Returns undefined when the TOML is
 *  invalid (the caller records UNKNOWN). */
export function parsePyprojectToml(
  text: string,
): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = parseToml(text);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function readPyprojectEntry(dir: string): {
  entry?: PyprojectEntry;
  unknown?: DiscoveryUnknown;
} {
  const manifestPath = path.join(dir, "pyproject.toml");
  const kind = markerKind(manifestPath);
  if (kind === "missing" || kind === "other") return {};
  if (kind === "symlink") {
    return {
      unknown: discoveryUnknown(
        "discovery.symlink-marker",
        `pyproject.toml "${manifestPath}" is a symlink and is not followed`,
      ),
    };
  }
  const text = readRegularFile(manifestPath);
  if (text === undefined) {
    return {
      unknown: discoveryUnknown(
        "discovery.unreadable-pyproject-toml",
        `pyproject.toml "${manifestPath}" cannot be read`,
      ),
    };
  }
  const data = parsePyprojectToml(text);
  if (data === undefined) {
    return {
      unknown: discoveryUnknown(
        "discovery.unparseable-pyproject-toml",
        `pyproject.toml "${manifestPath}" is not valid TOML`,
      ),
    };
  }
  const project = data.project;
  const hasProject =
    typeof project === "object" && project !== null && !Array.isArray(project);
  const projectName =
    hasProject &&
    typeof (project as Record<string, unknown>).name === "string"
      ? ((project as Record<string, unknown>).name as string)
      : undefined;
  const tool = data.tool;
  const uvTool =
    typeof tool === "object" && tool !== null && !Array.isArray(tool)
      ? (tool as Record<string, unknown>).uv
      : undefined;
  const uvWorkspace =
    typeof uvTool === "object" && uvTool !== null && !Array.isArray(uvTool)
      ? (uvTool as Record<string, unknown>).workspace
      : undefined;
  const hasUvWorkspace =
    typeof uvWorkspace === "object" &&
    uvWorkspace !== null &&
    !Array.isArray(uvWorkspace);
  const entry: PyprojectEntry = { dir, manifestPath, hasProject, hasUvWorkspace };
  if (projectName !== undefined) entry.projectName = projectName;
  if (hasUvWorkspace) {
    const ws = uvWorkspace as Record<string, unknown>;
    if (Array.isArray(ws.members)) {
      entry.members = ws.members.filter(
        (m): m is string => typeof m === "string",
      );
      if (entry.members.length !== ws.members.length) {
        entry.members = undefined;
      }
    }
    if (Array.isArray(ws.exclude)) {
      entry.exclude = ws.exclude.filter(
        (m): m is string => typeof m === "string",
      );
      if (entry.exclude.length !== ws.exclude.length) {
        entry.exclude = undefined;
      }
    }
  }
  return { entry };
}

/** Resolve the project environment directory: `UV_PROJECT_ENVIRONMENT`
 *  wins when set. P044-FIX-R1 (P1-R1-01): a relative override resolves
 *  against the workspace root when there is one (uv docs, Projects /
 *  Configuration: "If a relative path is provided, it will be
 *  resolved relative to the workspace root"), falling back to the
 *  project root for a standalone project and to cwd when there is no
 *  project at all. An absolute override is used as-is. Otherwise the
 *  default `<project>/.venv` (or `<workspace>/.venv` for a virtual
 *  root). */
function resolveProjectEnvironment(
  environment: EnvironmentSnapshot,
  projectRoot: string | undefined,
  workspaceRoot: string | undefined,
  cwd: string,
  assumptions: string[],
  unknown: DiscoveryUnknown[],
): {
  projectEnvironment?: string;
  source: PythonProjectDiscovery["projectEnvironmentSource"];
} {
  const override = environment.UV_PROJECT_ENVIRONMENT;
  if (override !== undefined && override !== "") {
    const base = workspaceRoot ?? projectRoot ?? cwd;
    if (path.isAbsolute(override)) {
      return {
        projectEnvironment: path.normalize(override),
        source: "uv-project-environment",
      };
    }
    assumptions.push(
      `relative UV_PROJECT_ENVIRONMENT "${override}" resolved against "${base}"`,
    );
    return {
      projectEnvironment: path.resolve(base, override),
      source: "uv-project-environment",
    };
  }
  const base = projectRoot ?? workspaceRoot;
  if (base === undefined) {
    unknown.push(
      discoveryUnknown(
        "discovery.no-python-project",
        "no uv project or workspace root found, so no project environment can be derived",
      ),
    );
    return { source: "none" };
  }
  return {
    projectEnvironment: path.join(base, ".venv"),
    source: "default-dot-venv",
  };
}

function directoryExists(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

export function discoverPythonProject(
  cwd: string,
  options?: DiscoverPythonProjectOptions,
): PythonProjectDiscovery {
  const platform = options?.platform ?? (process.platform as Platform);
  const environment = options?.environment ?? {};
  const unknown: DiscoveryUnknown[] = [];
  const reasons: DiscoveryReason[] = [];
  const evidencePaths: string[] = [];
  const assumptions: string[] = [];
  const result: PythonProjectDiscovery = {
    cwd,
    isVirtualWorkspaceRoot: false,
    members: [],
    projectEnvironmentExists: false,
    projectEnvironmentSource: "none",
    unknown,
    reasons,
    evidencePaths,
    assumptions,
  };

  try {
    if (platform !== process.platform) {
      unknown.push(
        discoveryUnknown(
          "discovery.platform-mismatch",
          `discovery runs on "${process.platform}" and cannot read ${platform} paths`,
        ),
      );
      return result;
    }
    const canonical = canonicalizeCwd(cwd);
    if (!canonical.ok) {
      unknown.push(canonical.unknown);
      return result;
    }
    result.cwd = canonical.path;
    const chain = ancestorChain(canonical.path);

    // --- Walk the ancestor chain collecting pyproject markers. ---
    const entries: PyprojectEntry[] = [];
    for (const dir of chain) {
      const read = readPyprojectEntry(dir);
      if (read.unknown !== undefined) unknown.push(read.unknown);
      if (read.entry !== undefined) {
        entries.push(read.entry);
        evidencePaths.push(read.entry.manifestPath);
      }
    }

    const projectEntry = entries.find((e) => e.hasProject);
    if (projectEntry !== undefined) {
      result.projectRoot = projectEntry.dir;
      result.projectManifestPath = projectEntry.manifestPath;
      if (projectEntry.projectName !== undefined) {
        result.projectName = projectEntry.projectName;
      }
      reasons.push({
        ruleId: "discovery.python-project-found",
        message: `nearest pyproject.toml declaring [project] is "${projectEntry.dir}"`,
        evidencePaths: [projectEntry.manifestPath],
      });
    }

    // Workspace declarations at or above the project root (or the cwd
    // when there is no project). Declarations deeper than the project
    // root cannot be the project's workspace and are ignored.
    const projectDepth =
      projectEntry !== undefined ? chain.indexOf(projectEntry.dir) : 0;
    const workspaceEntries = entries.filter(
      (e) => e.hasUvWorkspace && chain.indexOf(e.dir) >= projectDepth,
    );
    const primaryWorkspace = workspaceEntries[0];
    if (primaryWorkspace !== undefined) {
      result.workspaceRoot = primaryWorkspace.dir;
      result.isVirtualWorkspaceRoot = !entries.some(
        (e) => e.dir === primaryWorkspace.dir && e.hasProject,
      );
      reasons.push({
        ruleId: "discovery.uv-workspace-found",
        message: `nearest [tool.uv.workspace] root is "${primaryWorkspace.dir}"`,
        evidencePaths: [primaryWorkspace.manifestPath],
      });

      // Member globs: a missing / non-string list is unparseable.
      const members = primaryWorkspace.members;
      if (members === undefined) {
        unknown.push(
          discoveryUnknown(
            "discovery.uv-workspace-members-missing",
            `[tool.uv.workspace] in "${primaryWorkspace.manifestPath}" has no usable "members" list`,
          ),
        );
      } else {
        result.workspaceMemberPatterns = [...members];
        const exclude = primaryWorkspace.exclude;
        if (exclude !== undefined && exclude.length > 0) {
          unknown.push(
            discoveryUnknown(
              "discovery.uv-workspace-exclude-unsupported",
              `[tool.uv.workspace] in "${primaryWorkspace.manifestPath}" uses "exclude", which is not in the supported glob subset`,
            ),
          );
        }
        // Membership of the project in its workspace. Any unsupported
        // pattern makes membership unprovable: an unevaluated pattern
        // may exclude or include the project, so a match on a
        // supported pattern alone does not prove membership.
        if (projectEntry !== undefined) {
          if (projectEntry.dir === primaryWorkspace.dir) {
            result.isWorkspaceMember = true;
          } else {
            const rel = relativePosix(primaryWorkspace.dir, projectEntry.dir);
            let indeterminate = false;
            let matched = false;
            for (const pattern of members) {
              const unsupported = unsupportedGlobReason(pattern);
              if (unsupported !== undefined) {
                unknown.push(
                  discoveryUnknown(
                    "discovery.unsupported-workspace-glob",
                    unsupported,
                  ),
                );
                indeterminate = true;
                continue;
              }
              if (matchWorkspacePattern(rel, pattern)) matched = true;
            }
            if (!indeterminate) {
              result.isWorkspaceMember = matched;
            }
          }
        }
        // Competing farther workspace roots that also claim the project.
        if (projectEntry !== undefined) {
          for (const farther of workspaceEntries.slice(1)) {
            const fartherMembers = farther.members;
            if (fartherMembers === undefined) continue;
            const rel = relativePosix(farther.dir, projectEntry.dir);
            if (isInsideRoot(farther.dir, projectEntry.dir)) {
              for (const pattern of fartherMembers) {
                if (unsupportedGlobReason(pattern) !== undefined) continue;
                if (matchWorkspacePattern(rel, pattern)) {
                  unknown.push(
                    discoveryUnknown(
                      "discovery.competing-workspace-roots",
                      `project "${projectEntry.dir}" matches workspace members of both "${primaryWorkspace.dir}" and "${farther.dir}"`,
                    ),
                  );
                }
              }
            }
          }
        }
        // Bounded member listing (one level per glob, no recursion).
        const listing = listWorkspaceMembers({
          workspaceRoot: primaryWorkspace.dir,
          patterns: members,
          markerPath: (dir) => path.join(dir, "pyproject.toml"),
        });
        unknown.push(...listing.unknown);
        for (const dir of listing.members) {
          const memberEntry = readPyprojectEntry(dir);
          if (memberEntry.unknown !== undefined) {
            unknown.push(memberEntry.unknown);
          }
          const member: PythonProjectMember = { dir };
          if (memberEntry.entry?.projectName !== undefined) {
            member.name = memberEntry.entry.projectName;
          }
          result.members.push(member);
        }
      }
    }

    // --- Lockfile: workspace root wins, else project root. ---
    const lockBase = result.workspaceRoot ?? result.projectRoot;
    if (lockBase !== undefined) {
      const lockPath = path.join(lockBase, "uv.lock");
      if (markerKind(lockPath) === "file") {
        result.uvLockPath = lockPath;
        evidencePaths.push(lockPath);
      }
    }

    // --- Environment (snapshot only; never process.env). Tool
    // directories belong to the `uv tool` resolver (T007), not to
    // project discovery, so they are not derived here: a missing
    // UV_TOOL_DIR must not fail a `uv add` discovery.
    const uvEnv = resolveUvEnvironment(environment, platform, {
      cwd: canonical.path,
      includeToolDirs: false,
    });
    unknown.push(...uvEnv.unknown);
    assumptions.push(...uvEnv.assumptions);
    if (uvEnv.virtualEnv !== undefined) {
      result.activeVirtualEnv = uvEnv.virtualEnv;
    }
    if (uvEnv.condaPrefix !== undefined) {
      result.condaPrefix = uvEnv.condaPrefix;
    }

    const envResolved = resolveProjectEnvironment(
      environment,
      result.projectRoot,
      result.workspaceRoot,
      canonical.path,
      assumptions,
      unknown,
    );
    result.projectEnvironment = envResolved.projectEnvironment;
    result.projectEnvironmentSource = envResolved.source;
    if (result.projectEnvironment !== undefined) {
      result.projectEnvironmentExists = directoryExists(
        result.projectEnvironment,
      );
    }

    // Existing `.venv` at the project root, else the workspace root.
    for (const base of [result.projectRoot, result.workspaceRoot]) {
      if (base === undefined) continue;
      const venv = path.join(base, ".venv");
      if (directoryExists(venv)) {
        result.discoveredVenvPath = venv;
        break;
      }
    }

    return result;
  } catch (error) {
    unknown.push(
      discoveryUnknown(
        "discovery.internal-error",
        `python project discovery failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
    return result;
  }
}

// ---------------------------------------------------------------------------
// pnpm Python integration markers (PROJECT_BOOK.md §5.2, §6.2; pnpm
// docs "Python dependencies": integration is enabled in
// `pnpm-workspace.yaml` via `python.enabled: true`, per-project via
// `[tool.pnpm.python]` in pyproject.toml, and produces `pylock.toml`).
//
// This scan is used by nodeWorkspace.ts: a pnpm workspace is out of MVP
// scope as soon as ANY of these markers is present. A bare
// `pyproject.toml` at the pnpm workspace root itself (or at the member
// package root) also counts: the root / member is itself a Python
// project inside a pnpm workspace, which is exactly the frozen L37
// fixture. Note the scan only reads the two directories it is given —
// it never walks a tree.
// ---------------------------------------------------------------------------

export interface PnpmPythonIntegration {
  detected: boolean;
  evidencePaths: string[];
}

export function scanPnpmPythonIntegration(options: {
  workspaceRoot?: string;
  packageRoot?: string;
  /** Member directories already listed by the caller (bounded: only
   *  these are checked, never a tree walk). */
  memberDirs?: string[];
}): PnpmPythonIntegration {
  const evidencePaths: string[] = [];
  const checkPyproject = (dir: string): boolean => {
    const manifestPath = path.join(dir, "pyproject.toml");
    if (markerKind(manifestPath) !== "file") return false;
    // Any pyproject.toml at the workspace root or the member root marks
    // that directory as a Python project inside the pnpm workspace.
    // (A [tool.pnpm] / [tool.pnpm.python] table inside it is a further
    // marker, but mere presence is already sufficient.)
    evidencePaths.push(manifestPath);
    return true;
  };

  let detected = false;
  for (const dir of [
    options.workspaceRoot,
    options.packageRoot,
    ...(options.memberDirs ?? []),
  ]) {
    if (dir === undefined) continue;
    if (checkPyproject(dir)) detected = true;
    const pylock = path.join(dir, "pylock.toml");
    if (markerKind(pylock) === "file") {
      detected = true;
      evidencePaths.push(pylock);
    }
    // A symlinked pyproject.toml / pylock.toml is NOT followed here;
    // the ancestor walk in the callers already reports it as UNKNOWN.
  }
  return { detected, evidencePaths };
}
