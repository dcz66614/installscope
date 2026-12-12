// P044-T006: pnpm resolver (PROJECT_BOOK.md §6.2, §10.3–10.4).
//
// Pure, read-only derivation of a pnpm install target from a parsed pnpm
// AST (T003), a T004 node-workspace discovery result and a whitelisted
// environment snapshot. No subprocess, no network, no file writes, no
// `npm prefix` / `pnpm root` probing: every path comes from the discovery
// result, the AST flags, or the whitelisted snapshot.
//
// Supported subset (frozen spec §6.2):
//   pnpm install | i [--lockfile-only] [--ignore-workspace]
//   pnpm add <pkg>... [-g|--global] [-w|--workspace] [--lockfile-only]
//       [--ignore-workspace]
//   pnpm update | up [<pkg>...] [-g|--global] [--lockfile-only]
//       [--ignore-workspace]
//
// Target model:
// - Workspace member/root: target kind WORKSPACE, install tree
//   `<workspaceRoot>/node_modules/.pnpm`, shared lockfile
//   `<workspaceRoot>/pnpm-lock.yaml`. `pnpm add` writes the member
//   manifest (or the root manifest with `-w`); the lockfile is
//   MAY_WRITE (it changes only if the resolved set changes).
// - Standalone package (no pnpm-workspace.yaml above it; pnpm ignores
//   `package.json#workspaces`): target kind PROJECT_LOCAL, its own
//   `node_modules/.pnpm` and `pnpm-lock.yaml`. The lone package is its
//   own workspace root, so workspaceRoot is reported as the package root.
// - `--ignore-workspace`: the package is analysed as standalone
//   (PROJECT_LOCAL, own lockfile/tree); the workspace is not reported.
// - Global (`-g`): target kind PNPM_GLOBAL, target path is the global
//   package STORE ROOT from explicit config / PNPM_HOME / XDG_DATA_HOME /
//   home default (discovery `resolvePnpmGlobalDirs` precedence): the
//   global directory's `5` subdirectory for pnpm 9/10,
//   `globalDir/v11` for pnpm 11+ (each install in its own `{hash}`
//   subdirectory there — the instance is UNKNOWN, only the store
//   root is reported; FIX-R2; FIX-R3 corrects the ≤10 branch from
//   "the global directory itself" to `globalDir/5`).
// - `--lockfile-only`: no `node_modules` write is predicted (the tree
//   is READ_ONLY); the lockfile (and package.json for `add`) may change.
//
// Fail-closed (UNKNOWN, never a guessed path):
// - pnpm Python integration (`[tool.pnpm.python]` / `python.enabled` /
//   `pyproject.toml` / `pylock.toml`, flagged by discovery) — §5.2.
// - `sharedWorkspaceLockfile: false` — §6.2.
// - A non-default install-layout key in `pnpm-workspace.yaml`
//   (`virtual-store-dir`, `node-linker`, `modules-dir`, or any other
//   key in discovery's PNPM_LAYOUT_KEY_DEFAULTS table), or any
//   unrecognized key in that file that could affect the install
//   layout — §6.2/§6.4. A key present with exactly its pnpm
//   documented default keeps the default layout (DETERMINATE).
// - Any other discovery unknown (unsupported glob, unparseable marker,
//   competing workspace roots, cwd inside a workspace but outside any
//   package, symlinked marker, ...).
// - No package.json on the ancestor chain.
// - Cwd package is not a pnpm workspace member, or membership cannot be
//   proven.
// - `-w` combined with `--ignore-workspace`, or `-w` on install/update
//   (the flag is only meaningful for `add`).
// - Global directories cannot be derived (no explicit config, PNPM_HOME,
//   XDG_DATA_HOME or home directory in the snapshot).
//
// Layout keys do not gate global installs: a global install writes to
// the pnpm global directories, never to the workspace install tree,
// so a non-default `virtual-store-dir` (etc.) in `pnpm-workspace.yaml`
// cannot change a global target. The layout gate below therefore
// runs only on the local path, after the global branch returns.

import path from "node:path";
import { parseCommand, type PnpmAst } from "../command/index.js";
import {
  discoverNodeWorkspace,
  resolvePnpmGlobalDirs,
  type EnvironmentSnapshot,
  type NodeWorkspaceDiscovery,
} from "../discovery/index.js";
import {
  ANALYZER_VERSION,
  REPORT_SCHEMA_VERSION,
  type FileEffectEntry,
  type InstallScopeInputV1,
  type InstallScopeReportV1,
  type Manager,
  type Platform,
  type ReasonEntry,
  type ReportPath,
  type TargetKind,
  type Verdict,
} from "../domain/types.js";
import { resolveVersionProfile } from "../domain/versionProfiles.js";

// ---------------------------------------------------------------------------
// Stable rule IDs emitted by this resolver (kept stable; discovery and
// parser rule IDs are passed through unchanged when propagated).
// ---------------------------------------------------------------------------

const RULE = {
  workspaceMember: "pnpm.workspace-member",
  workspaceRootPackage: "pnpm.workspace-root-package",
  standalonePackage: "pnpm.standalone-package",
  sharedLockfile: "pnpm.shared-lockfile",
  sharedLockfileDisabled: "pnpm.shared-lockfile-disabled",
  nonDefaultInstallLayout: "pnpm.non-default-install-layout",
  unknownWorkspaceKey: "pnpm.unknown-workspace-key",
  pythonIntegration: "pnpm.python-integration",
  installTree: "pnpm.install-tree",
  lockfile: "pnpm.lockfile",
  addMemberManifest: "pnpm.add-member-manifest",
  addRootManifest: "pnpm.add-root-manifest",
  lockfileOnly: "pnpm.lockfile-only",
  ignoreWorkspace: "pnpm.ignore-workspace",
  globalDirs: "pnpm.global-dirs",
  globalDirsUnknown: "pnpm.global-dirs-unknown",
  noPackage: "pnpm.no-package",
  notAWorkspaceMember: "pnpm.not-a-workspace-member",
  membershipIndeterminate: "pnpm.membership-indeterminate",
  conflictingScope: "pnpm.conflicting-scope",
  workspaceFlagUnsupported: "pnpm.workspace-flag-unsupported",
  notAPnpmCommand: "pnpm.not-a-pnpm-command",
} as const;

export interface PnpmResolverOptions {
  /** Parsed pnpm AST (T003). */
  ast: PnpmAst;
  /** Node workspace discovery result (T004). */
  discovery: NodeWorkspaceDiscovery;
  /** Whitelisted environment snapshot (never process.env). */
  environment: EnvironmentSnapshot;
  platform: Platform;
  managerVersion?: string;
  explicitConfigFiles?: string[];
}

interface ReportParts {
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
}

function buildReport(parts: ReportParts): InstallScopeReportV1 {
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    verdict: parts.verdict,
    manager: parts.manager,
    action: parts.action,
    cwd: parts.cwd,
    ...(parts.workspaceRoot !== undefined
      ? { workspaceRoot: parts.workspaceRoot }
      : {}),
    ...(parts.packageRoot !== undefined
      ? { packageRoot: parts.packageRoot }
      : {}),
    targetKind: parts.targetKind,
    ...(parts.targetPath !== undefined
      ? { targetPath: parts.targetPath }
      : {}),
    paths: parts.paths,
    fileEffects: parts.fileEffects,
    reasons: parts.reasons,
    unknownReasons: parts.unknownReasons,
    assumptions: parts.assumptions,
    analyzerVersion: ANALYZER_VERSION,
  };
}

function actionLabel(ast: PnpmAst): string {
  if (ast.action === "install") return "install dependencies";
  if (ast.action === "update") {
    return ast.global ? "update global packages" : "update dependencies";
  }
  return ast.global ? "add global package" : "add dependency";
}

/**
 * Resolve one parsed pnpm command against a discovery result.
 *
 * Never throws for bad input: every unprovable case degrades to an
 * UNKNOWN report (no targetPath, non-empty unknownReasons).
 * P044-FIX-R1 (P1-R1-02): `managerVersion` DOES change a reported
 * path — the global bin directory branches on the pnpm major
 * version (pnpm 11+ → PNPM_HOME/bin, pnpm 10 and earlier →
 * PNPM_HOME itself; see `resolvePnpmGlobalDirs` and
 * src/domain/versionProfiles.ts). P044-FIX-R2 (P1-R2-01): the global
 * package STORE ROOT branches on the major version too — pnpm 11+
 * stores each global install in its own `{hash}` subdirectory under
 * `globalDir/v11`, pnpm 9/10 install under `globalDir/5` (FIX-R3:
 * FIX-R2 wrongly said pnpm ≤10 installs directly under the global
 * directory) — so a missing or unsupported version fails closed to
 * UNKNOWN for global installs (the store root cannot be derived
 * without the version, even when a config file set `globalBinDir`
 * explicitly). The per-install `{hash}` instance inside `v11` is
 * not computable by InstallScope (pnpm derives the hash from the
 * set of packages installed together), so for pnpm 11+ the store
 * root is the reported target and the instance is listed as an
 * UNKNOWN path. The workspace virtual-store path and the
 * shared-lockfile path are stable across the modeled pnpm versions,
 * so a missing version is not a reason to fail closed for local
 * installs.
 */
export function resolvePnpm(
  options: PnpmResolverOptions,
): InstallScopeReportV1 {
  const { ast, discovery, environment, platform } = options;
  const explicitConfigFiles = options.explicitConfigFiles ?? [];
  const cwd = discovery.cwd;
  const action = actionLabel(ast);

  const reasons: ReasonEntry[] = discovery.reasons.map((r) => ({ ...r }));
  const assumptions: string[] = [...discovery.assumptions];

  /** Paths that are proven facts regardless of the verdict. */
  const knownPaths = (): ReportPath[] => {
    const out: ReportPath[] = [];
    if (discovery.workspaceRoot !== undefined) {
      out.push({
        kind: "workspace-root",
        path: discovery.workspaceRoot,
        status: "DETERMINATE",
      });
    }
    if (discovery.packageRoot !== undefined) {
      out.push({
        kind: "package-root",
        path: discovery.packageRoot,
        status: "DETERMINATE",
      });
    }
    return out;
  };

  /** Build an UNKNOWN report. Known manifest/lockfile paths are listed
   *  with effect UNKNOWN (they exist, but their fate cannot be
   *  predicted); global installs touch no project files, so they list
   *  no file effects. */
  const unknown = (
    unknownReasons: string[],
    extraReasons: ReasonEntry[] = [],
  ): InstallScopeReportV1 => {
    const effects: FileEffectEntry[] = [];
    if (!ast.global) {
      if (discovery.packageManifestPath !== undefined) {
        effects.push({
          path: discovery.packageManifestPath,
          effect: "UNKNOWN",
          reason:
            "the install target cannot be determined, so the manifest effect cannot be predicted",
        });
      }
      if (discovery.pnpmLockfilePath !== undefined) {
        effects.push({
          path: discovery.pnpmLockfilePath,
          effect: "UNKNOWN",
          reason:
            "the install target cannot be determined, so the lockfile effect cannot be predicted",
        });
      }
    }
    return buildReport({
      verdict: "UNKNOWN",
      manager: "pnpm",
      action,
      cwd,
      workspaceRoot: discovery.workspaceRoot,
      packageRoot: discovery.packageRoot,
      targetKind: "UNKNOWN",
      paths: [...knownPaths(), { kind: "install-target", status: "UNKNOWN" }],
      fileEffects: effects,
      reasons: [...reasons, ...extraReasons],
      unknownReasons,
      assumptions,
    });
  };

  // ---- AST-only scope conflicts (independent of discovery). ----
  if (ast.workspaceRoot && ast.ignoreWorkspace) {
    return unknown(
      [
        "pnpm add -w and --ignore-workspace select contradictory scopes: -w targets the workspace root while --ignore-workspace ignores the workspace",
      ],
      [
        {
          ruleId: RULE.conflictingScope,
          message:
            "-w (workspace root) and --ignore-workspace cannot be combined; the target package cannot be determined",
          evidencePaths: [],
        },
      ],
    );
  }
  if (ast.workspaceRoot && ast.action !== "add") {
    return unknown(
      [
        `pnpm ${ast.action} does not support -w / --workspace; the flag is only meaningful for pnpm add`,
      ],
      [
        {
          ruleId: RULE.workspaceFlagUnsupported,
          message: `-w / --workspace is only meaningful for "pnpm add"; it cannot determine a target for "pnpm ${ast.action}"`,
          evidencePaths: [],
        },
      ],
    );
  }

  // ---- Global installs: the workspace is irrelevant, only the global
  // directories matter (plus a trustworthy cwd for relative values). ----
  if (ast.global) {
    const cwdBlocking = discovery.unknown.filter(
      (u) =>
        u.ruleId === "discovery.platform-mismatch" ||
        u.ruleId === "discovery.cwd-unreadable" ||
        u.ruleId === "discovery.internal-error",
    );
    if (cwdBlocking.length > 0) {
      return unknown(
        cwdBlocking.map((u) => u.reason),
        cwdBlocking.map((u) => ({
          ruleId: u.ruleId,
          message: u.reason,
          evidencePaths: [],
        })),
      );
    }
    const dirs = resolvePnpmGlobalDirs(environment, platform, {
      cwd,
      explicitConfigFiles,
      managerVersion: options.managerVersion,
    });
    assumptions.push(...dirs.assumptions);
    const dirReasons: ReasonEntry[] = dirs.unknown.map((u) => ({
      ruleId: u.ruleId,
      message: u.reason,
      evidencePaths: [],
    }));
    if (
      dirs.globalDir === undefined ||
      dirs.globalBinDir === undefined ||
      dirs.globalStoreRoot === undefined
    ) {
      return unknown(
        [
          ...dirs.unknown.map((u) => u.reason),
          "pnpm global directories cannot be determined: no global-dir / global-bin-dir in an explicitly provided config file, PNPM_HOME, XDG_DATA_HOME or a home-derived default, or no supported pnpm version to derive the version-dependent bin directory and package store root",
        ],
        [
          ...dirReasons,
          {
            ruleId: RULE.globalDirsUnknown,
            message:
              "pnpm global directories cannot be derived from the whitelisted environment snapshot, so the global target must not be guessed",
            evidencePaths: [...dirs.sources],
          },
        ],
      );
    }
    // FIX-R2 (P1-R2-01): the target is the versioned package store
    // root, not the parent global directory. For pnpm 11+ the store
    // root is `globalDir/v11` and each install lives in its own
    // `{hash}` subdirectory there; the hash is derived by pnpm from
    // the set of packages installed together and cannot be computed
    // here, so the instance is reported as an UNKNOWN path entry.
    // For pnpm 9/10 the store root is `globalDir/5` (FIX-R3,
    // P1-R3-01: FIX-R2 said "the global directory itself") and there
    // is no per-install instance directory to distinguish.
    const storeProfile = resolveVersionProfile("pnpm", options.managerVersion);
    const storeIsVersioned =
      storeProfile.status === "supported" && storeProfile.major >= 11;
    return buildReport({
      verdict: "DETERMINATE",
      manager: "pnpm",
      action,
      cwd,
      workspaceRoot: discovery.workspaceRoot,
      packageRoot: discovery.packageRoot,
      targetKind: "PNPM_GLOBAL",
      targetPath: dirs.globalStoreRoot,
      paths: [
        ...knownPaths(),
        {
          kind: "global-package-dir",
          path: dirs.globalStoreRoot,
          status: "DETERMINATE",
        },
        ...(storeIsVersioned
          ? [
              {
                kind: "global-package-instance",
                status: "UNKNOWN",
              } as ReportPath,
            ]
          : []),
        {
          kind: "global-bin-dir",
          path: dirs.globalBinDir,
          status: "DETERMINATE",
        },
      ],
      fileEffects: [
        {
          path: dirs.globalStoreRoot,
          effect: "WILL_WRITE",
          reason: storeIsVersioned
            ? "a global pnpm install writes the new install group into the v11 package store root"
            : "a global pnpm install writes the package into the global package directory",
        },
        {
          path: dirs.globalBinDir,
          effect: "MAY_WRITE",
          reason:
            "executables are linked into the global bin directory only if the installed package ships executables",
        },
      ],
      reasons: [
        ...reasons,
        ...dirReasons,
        {
          ruleId: RULE.globalDirs,
          message: storeIsVersioned
            ? `pnpm global packages install into per-install directories under the v11 store root "${dirs.globalStoreRoot}" with executables linked into "${dirs.globalBinDir}" (source: ${dirs.source}); the specific {hash} instance directory cannot be determined (pnpm derives the hash from the set of packages installed together), so the store root is the reported target`
            : `pnpm global packages install into "${dirs.globalStoreRoot}" with executables linked into "${dirs.globalBinDir}" (source: ${dirs.source})`,
          evidencePaths: [...dirs.sources],
        },
      ],
      unknownReasons: [],
      assumptions,
    });
  }

  // ---- Hard gates for local (non-global) installs. ----
  if (discovery.pnpmPythonIntegration) {
    return unknown(
      [
        `pnpm Python project integration detected in this workspace (${discovery.pythonIntegrationEvidence.join(", ")}); the MVP does not cover pnpm Python projects (PROJECT_BOOK.md §5.2), so the install target cannot be determined`,
      ],
      [
        {
          ruleId: RULE.pythonIntegration,
          message:
            "pnpm Python project integration is out of the MVP scope; the install target cannot be determined",
          evidencePaths: [...discovery.pythonIntegrationEvidence],
        },
      ],
    );
  }
  if (discovery.sharedWorkspaceLockfile === false) {
    return unknown(
      [
        "pnpm-workspace.yaml sets sharedWorkspaceLockfile: false, which is outside the MVP scope (PROJECT_BOOK.md §6.2)",
      ],
      [
        {
          ruleId: RULE.sharedLockfileDisabled,
          message:
            "sharedWorkspaceLockfile: false means each package has its own lockfile layout, which the MVP does not support",
          evidencePaths:
            discovery.pnpmWorkspaceYamlPath !== undefined
              ? [discovery.pnpmWorkspaceYamlPath]
              : [],
        },
      ],
    );
  }
  // Non-default / unrecognized install-layout keys in
  // pnpm-workspace.yaml (§6.2/§6.4): the default install tree
  // `<workspace-root>/node_modules/.pnpm` is wrong for these layouts,
  // so fail closed exactly like sharedWorkspaceLockfile: false. A key
  // present with exactly its pnpm documented default is determinate
  // and never reaches this gate (discovery marks it isDefault).
  const nonDefaultLayoutKeys = (discovery.pnpmLayoutKeys ?? []).filter(
    (k) => !k.isDefault,
  );
  const unknownLayoutKeys = discovery.pnpmUnknownWorkspaceKeys ?? [];
  if (nonDefaultLayoutKeys.length > 0 || unknownLayoutKeys.length > 0) {
    const layoutReasons: ReasonEntry[] = [];
    const layoutUnknown: string[] = [];
    const yamlEvidence =
      discovery.pnpmWorkspaceYamlPath !== undefined
        ? [discovery.pnpmWorkspaceYamlPath]
        : [];
    for (const layoutKey of nonDefaultLayoutKeys) {
      layoutUnknown.push(
        `pnpm-workspace.yaml sets "${layoutKey.key}" to a non-default value, which changes the install layout from the MVP's default (PROJECT_BOOK.md §6.2)`,
      );
      layoutReasons.push({
        ruleId: RULE.nonDefaultInstallLayout,
        message:
          `pnpm-workspace.yaml sets "${layoutKey.key}" to a non-default value, so the install tree is not the default "<workspace-root>/node_modules/.pnpm" and cannot be determined`,
        evidencePaths: yamlEvidence,
      });
    }
    for (const key of unknownLayoutKeys) {
      layoutUnknown.push(
        `pnpm-workspace.yaml sets unrecognized key "${key}", which could affect the install layout (PROJECT_BOOK.md §6.4)`,
      );
      layoutReasons.push({
        ruleId: RULE.unknownWorkspaceKey,
        message:
          `pnpm-workspace.yaml sets unrecognized key "${key}"; the analyzer cannot prove it does not affect the install layout, so the target cannot be determined`,
        evidencePaths: yamlEvidence,
      });
    }
    return unknown(layoutUnknown, layoutReasons);
  }
  if (discovery.unknown.length > 0) {
    return unknown(
      discovery.unknown.map((u) => u.reason),
      discovery.unknown.map((u) => ({
        ruleId: u.ruleId,
        message: u.reason,
        evidencePaths: [],
      })),
    );
  }
  const packageRoot = discovery.packageRoot;
  if (packageRoot === undefined) {
    return unknown(
      [
        "no package.json was found on the ancestor chain of the cwd, so there is no package for this pnpm command to target",
      ],
      [
        {
          ruleId: RULE.noPackage,
          message:
            "the cwd is not inside any Node package; a pnpm install target cannot be determined without a package",
          evidencePaths: [],
        },
      ],
    );
  }

  // ---- Scope determination (local). ----
  const memberManifest =
    discovery.packageManifestPath ?? path.join(packageRoot, "package.json");
  const hasPnpmWorkspace = discovery.pnpmWorkspacePatterns !== undefined;
  const workspaceRoot = discovery.workspaceRoot;

  let targetKind: TargetKind;
  let lockfilePath: string;
  let installTree: string;
  let manifestPath: string;
  let manifestIsRoot: boolean;
  let reportWorkspaceRoot: string | undefined;

  if (ast.ignoreWorkspace) {
    // The workspace declaration is ignored: the package is analysed as
    // a standalone package with its own lockfile and install tree.
    targetKind = "PROJECT_LOCAL";
    lockfilePath = path.join(packageRoot, "pnpm-lock.yaml");
    installTree = path.join(packageRoot, "node_modules", ".pnpm");
    manifestPath = memberManifest;
    manifestIsRoot = false;
    reportWorkspaceRoot = undefined;
    reasons.push({
      ruleId: RULE.ignoreWorkspace,
      message: `--ignore-workspace: the workspace declaration is ignored and "${packageRoot}" is analysed as a standalone package with its own lockfile and install tree`,
      evidencePaths: [memberManifest],
    });
    assumptions.push(
      "--ignore-workspace: pnpm treats the current package as a standalone project; the workspace lockfile and install tree are not used",
    );
  } else if (hasPnpmWorkspace) {
    if (workspaceRoot === undefined) {
      return unknown(
        [
          "a pnpm workspace is declared but its root directory could not be determined",
        ],
        [
          {
            ruleId: RULE.membershipIndeterminate,
            message:
              "pnpm workspace membership cannot be proven without a workspace root",
            evidencePaths: [],
          },
        ],
      );
    }
    if (discovery.pnpmMember === false) {
      return unknown(
        [
          `package "${packageRoot}" is not a member of the pnpm workspace rooted at "${workspaceRoot}" (it matches none of the pnpm-workspace.yaml packages patterns), so the install target cannot be determined`,
        ],
        [
          {
            ruleId: RULE.notAWorkspaceMember,
            message:
              "the cwd package is outside the declared pnpm workspace members",
            evidencePaths:
              discovery.pnpmWorkspaceYamlPath !== undefined
                ? [discovery.pnpmWorkspaceYamlPath, memberManifest]
                : [memberManifest],
          },
        ],
      );
    }
    if (discovery.pnpmMember === undefined) {
      return unknown(
        [
          `workspace membership of package "${packageRoot}" under the pnpm workspace rooted at "${workspaceRoot}" cannot be proven`,
        ],
        [
          {
            ruleId: RULE.membershipIndeterminate,
            message:
              "pnpm workspace membership is indeterminate for this package",
            evidencePaths:
              discovery.pnpmWorkspaceYamlPath !== undefined
                ? [discovery.pnpmWorkspaceYamlPath, memberManifest]
                : [memberManifest],
          },
        ],
      );
    }
    targetKind = "WORKSPACE";
    lockfilePath =
      discovery.pnpmLockfilePath ?? path.join(workspaceRoot, "pnpm-lock.yaml");
    installTree = path.join(workspaceRoot, "node_modules", ".pnpm");
    manifestIsRoot = ast.workspaceRoot;
    manifestPath = manifestIsRoot
      ? path.join(workspaceRoot, "package.json")
      : memberManifest;
    reportWorkspaceRoot = workspaceRoot;
    if (packageRoot === workspaceRoot) {
      reasons.push({
        ruleId: RULE.workspaceRootPackage,
        message: `the cwd is the workspace root package of the pnpm workspace rooted at "${workspaceRoot}"`,
        evidencePaths:
          discovery.pnpmWorkspaceYamlPath !== undefined
            ? [discovery.pnpmWorkspaceYamlPath, memberManifest]
            : [memberManifest],
      });
    } else {
      reasons.push({
        ruleId: RULE.workspaceMember,
        message: `package "${packageRoot}" is a member of the pnpm workspace rooted at "${workspaceRoot}"`,
        evidencePaths:
          discovery.pnpmWorkspaceYamlPath !== undefined
            ? [discovery.pnpmWorkspaceYamlPath, memberManifest]
            : [memberManifest],
      });
    }
    reasons.push({
      ruleId: RULE.sharedLockfile,
      message: `sharedWorkspaceLockfile is enabled, so the workspace shares one lockfile at "${lockfilePath}"`,
      evidencePaths:
        discovery.pnpmWorkspaceYamlPath !== undefined
          ? [discovery.pnpmWorkspaceYamlPath]
          : [],
    });
  } else {
    // No pnpm-workspace.yaml above the package. pnpm ignores
    // package.json#workspaces, so the package is its own workspace
    // root: own lockfile, own install tree.
    targetKind = "PROJECT_LOCAL";
    lockfilePath =
      discovery.pnpmLockfilePath ?? path.join(packageRoot, "pnpm-lock.yaml");
    installTree = path.join(packageRoot, "node_modules", ".pnpm");
    manifestPath = memberManifest;
    manifestIsRoot = false;
    reportWorkspaceRoot = packageRoot;
    reasons.push({
      ruleId: RULE.standalonePackage,
      message: `no pnpm-workspace.yaml declares a workspace above "${packageRoot}" (pnpm ignores package.json#workspaces); the package is its own workspace root`,
      evidencePaths: [memberManifest],
    });
  }

  // ---- Reasons: install tree, lockfile, manifest write, lockfile-only.
  reasons.push({
    ruleId: RULE.installTree,
    message: `dependencies install into the virtual store at "${installTree}"`,
    evidencePaths: [],
  });
  reasons.push({
    ruleId: RULE.lockfile,
    message: `the lockfile for this install is "${lockfilePath}"`,
    evidencePaths:
      discovery.pnpmLockfilePath !== undefined &&
      discovery.pnpmLockfilePath === lockfilePath
        ? [lockfilePath]
        : [],
  });
  if (ast.action === "add") {
    reasons.push({
      ruleId: manifestIsRoot ? RULE.addRootManifest : RULE.addMemberManifest,
      message: manifestIsRoot
        ? `pnpm add -w writes the dependency into the workspace root package.json at "${manifestPath}"`
        : `pnpm add writes the dependency into the current package's package.json at "${manifestPath}"`,
      evidencePaths: [manifestPath],
    });
  }
  if (ast.lockfileOnly) {
    reasons.push({
      ruleId: RULE.lockfileOnly,
      message:
        "--lockfile-only: only the lockfile (and package.json for add) may change; node_modules is not written",
      evidencePaths: [],
    });
  }

  // ---- File effects. ----
  const effects: FileEffectEntry[] = [];
  if (ast.action === "add") {
    effects.push({
      path: manifestPath,
      effect: "WILL_WRITE",
      reason: manifestIsRoot
        ? "pnpm add -w writes the dependency into the workspace root package.json"
        : "pnpm add writes the dependency into the current package's package.json",
    });
  } else {
    effects.push({
      path: memberManifest,
      effect: "READ_ONLY",
      reason:
        ast.action === "install"
          ? "pnpm install does not modify package.json"
          : "pnpm update does not change package.json version ranges",
    });
    if (
      hasPnpmWorkspace &&
      !ast.ignoreWorkspace &&
      workspaceRoot !== undefined &&
      packageRoot !== workspaceRoot
    ) {
      effects.push({
        path: path.join(workspaceRoot, "package.json"),
        effect: "READ_ONLY",
        reason:
          "the workspace root package.json is read as part of the workspace definition",
      });
    }
  }
  effects.push({
    path: lockfilePath,
    effect: "MAY_WRITE",
    reason:
      "the lockfile is updated only if the resolved dependency set changes",
  });
  effects.push({
    path: installTree,
    effect: ast.lockfileOnly ? "READ_ONLY" : "WILL_WRITE",
    reason: ast.lockfileOnly
      ? "--lockfile-only: pnpm does not write node_modules"
      : "the install tree is written by this command",
  });

  // ---- Paths. ----
  const paths: ReportPath[] = [];
  if (reportWorkspaceRoot !== undefined) {
    paths.push({
      kind: "workspace-root",
      path: reportWorkspaceRoot,
      status: "DETERMINATE",
    });
  }
  paths.push({
    kind: "package-root",
    path: packageRoot,
    status: "DETERMINATE",
  });
  paths.push({
    kind: "install-tree",
    path: installTree,
    status: "DETERMINATE",
  });
  paths.push({
    kind: "lockfile",
    path: lockfilePath,
    status: "DETERMINATE",
  });
  paths.push({
    kind: "manifest",
    path: manifestPath,
    status: "DETERMINATE",
  });

  return buildReport({
    verdict: "DETERMINATE",
    manager: "pnpm",
    action,
    cwd,
    workspaceRoot: reportWorkspaceRoot,
    packageRoot,
    targetKind,
    targetPath: installTree,
    paths,
    fileEffects: effects,
    reasons,
    unknownReasons: [],
    assumptions,
  });
}

/**
 * Convenience composition for callers holding a full
 * InstallScopeInputV1: parse the command, run node-workspace discovery,
 * then resolve. Parse failures and non-pnpm commands degrade to UNKNOWN
 * reports (never a throw, never a guessed target).
 */
export function resolvePnpmInput(
  input: InstallScopeInputV1,
): InstallScopeReportV1 {
  const parsed = parseCommand(input);
  if (!parsed.ok) {
    return buildReport({
      verdict: "UNKNOWN",
      manager: parsed.manager ?? "unknown",
      action: "parse",
      cwd: input.cwd,
      targetKind: "UNKNOWN",
      paths: [{ kind: "install-target", status: "UNKNOWN" }],
      fileEffects: [],
      reasons: [
        {
          ruleId: parsed.ruleId,
          message: parsed.reason,
          evidencePaths: [],
        },
      ],
      unknownReasons: [parsed.reason],
      assumptions: [],
    });
  }
  if (parsed.ast.manager !== "pnpm") {
    const reason =
      `expected a pnpm command but got a ${parsed.ast.manager} command ` +
      `("${parsed.ast.manager} ${parsed.ast.action}"); only pnpm commands are resolved here`;
    return buildReport({
      verdict: "UNKNOWN",
      manager: parsed.ast.manager,
      action: parsed.ast.action,
      cwd: input.cwd,
      targetKind: "UNKNOWN",
      paths: [{ kind: "install-target", status: "UNKNOWN" }],
      fileEffects: [],
      reasons: [
        {
          ruleId: RULE.notAPnpmCommand,
          message: reason,
          evidencePaths: [],
        },
      ],
      unknownReasons: [reason],
      assumptions: [],
    });
  }
  const discovery = discoverNodeWorkspace(input.cwd, {
    platform: input.platform,
  });
  return resolvePnpm({
    ast: parsed.ast,
    discovery,
    environment: input.environment ?? {},
    platform: input.platform,
    managerVersion: input.managerVersion,
    explicitConfigFiles: input.explicitConfigFiles,
  });
}
