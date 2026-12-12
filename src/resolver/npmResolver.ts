// P044-T005: npm resolver (PROJECT_BOOK.md §6.1, §10.3, §10.4).
//
// Pure derivation from a parsed npm AST (T003), a Node workspace
// discovery result (T004) and a whitelisted environment snapshot —
// plus the `.npmrc` chain read through the frozen discovery config
// API. It NEVER spawns a subprocess, NEVER runs `npm prefix` (or any
// npm command) to learn a path, and NEVER reads a file outside the
// discovery snapshot: workspace membership is decided by the
// discovery result alone, and a `--prefix` target is only accepted
// when the discovery snapshot already proves that directory holds a
// package.json.
//
// npm semantics applied here (docs R2–R4):
// - Local install targets the nearest package (`packageRoot`); in an
//   npm workspace the install tree is hoisted to the workspace root
//   (`<workspaceRoot>/node_modules`), while the manifest written is
//   the target member's own `package.json` and the lockfile is the
//   workspace-root lockfile. P044-FIX-R2 (P1-R2-02): workspace
//   hoisting requires npm 7+ — Workspaces arrived in npm 7.0.0, and
//   npm 6 ignores the `workspaces` field entirely, so an npm 6
//   install in a workspace member is STANDALONE (own tree +
//   lockfile), not hoisted. A missing or unsupported version with a
//   workspace declaration is UNKNOWN (the two behaviours cannot be
//   told apart). An explicit `--workspace` flag likewise requires
//   npm 7+ and is UNKNOWN below that.
// - `--prefix` given on the command line forces a non-global command
//   to run in the named directory (npm `prefix` docs). Env / `.npmrc`
//   `prefix` does NOT redirect a local install — it is the global
//   prefix — so only the CLI flag is honoured for local targets.
// - Global install targets `<prefix>/lib/node_modules` (POSIX) with
//   executables in `<prefix>/bin` (`<prefix>/node_modules` and the
//   prefix itself as the bin dir on win32). The prefix resolves CLI
//   flag > `NPM_CONFIG_PREFIX` env > `.npmrc` `prefix`; when none of
//   them states one there is NO provable default (T004 note) and a
//   global target is UNKNOWN, never guessed.
// - `npm ci` deletes and recreates the install tree and treats the
//   manifest and lockfile as read-only inputs; without a provable
//   lockfile it is UNKNOWN (npm ci requires one).
// - `npm update` rewrites the lockfile and the tree but does not
//   rewrite `package.json` range constraints (READ_ONLY manifest).
// - `--workspace` / `-w` takes a value (T003 note) and is repeatable
//   in the parser; the resolver maps each value to a member by exact
//   name or by path. Several values are DETERMINATE only when they all
//   resolve to the SAME member; distinct members (or an ambiguous /
//   unmatched value) are UNKNOWN, because this report carries a single
//   target path. A bare `npm install -g` (no package) names no package
//   and is UNKNOWN; `npm ci --workspace` is UNKNOWN because the tree
//   / lockfile scope of a workspace-scoped ci is not provable from
//   the frozen contract.
//
// Every UNKNOWN carries at least one human-readable unknownReason and
// no targetPath (enforced by the frozen report schema in
// src/domain/schema.ts). Rule IDs are stable `npm.*` strings.

import path from "node:path";
import type { NpmAst } from "../command/npm.js";
import {
  matchWorkspacePattern,
  readNpmrcChain,
  unsupportedGlobReason,
  type NodeWorkspaceDiscovery,
  type NpmrcReadResult,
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
} from "../domain/types.js";
import { resolveVersionProfile } from "../domain/versionProfiles.js";

export interface ResolveNpmOptions {
  /** Parsed npm AST from T003 (`parseNpmTokens`). */
  ast: NpmAst;
  /** Node workspace discovery result from T004. */
  discovery: NodeWorkspaceDiscovery;
  /** Whitelisted environment snapshot (only `NPM_CONFIG_PREFIX` is
   *  read here; anything else is ignored, never echoed). */
  environment: Record<string, string>;
  platform: Platform;
  /** Working directory the command was typed in. Defaults to
   *  `discovery.cwd`. Relative `--prefix` / workspace paths resolve
   *  against it. */
  cwd?: string;
  /** Pre-read `.npmrc` chain. When omitted the resolver reads it
   *  itself through the frozen discovery config API. */
  npmrc?: NpmrcReadResult;
  /** Explicitly provided config files, passed through to the
   *  `.npmrc` read when `npmrc` is not supplied. */
  explicitConfigFiles?: string[];
  /** Manager version from `--manager-version` (validated semver
   *  string, or absent when not given). P044-FIX-R1 (P1-R1-02):
   *  an unsupported version fails closed to UNKNOWN for global
   *  installs, whose layout is the version-sensitive branch; a
   *  missing version is recorded as an assumption there instead of
   *  failing closed, because the global layout is stable across the
   *  modeled npm range. P044-FIX-R2 (P1-R2-02): the same
   *  fail-closed rule now applies to WORKSPACE-DEPENDENT local
   *  installs — workspace hoisting requires npm 7+ (Workspaces
   *  arrived in npm 7.0.0), so a missing or unsupported version
   *  with a workspace declaration is UNKNOWN, and npm 6 treats the
   *  package as standalone. A missing version is still only an
   *  assumption for standalone local installs, whose layout does
   *  not depend on the version. See src/domain/versionProfiles.ts. */
  managerVersion?: string;
}

export type ResolveNpmResult = InstallScopeReportV1;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function reason(
  ruleId: string,
  message: string,
  evidencePaths: string[],
): ReasonEntry {
  return { ruleId, message, evidencePaths };
}

function normalize(p: string): string {
  return path.normalize(p);
}

/** Is `dir` the workspace root, or a member of the npm workspace? */
function npmMemberStatus(
  discovery: NodeWorkspaceDiscovery,
  dir: string,
): boolean | undefined {
  const patterns = discovery.npmWorkspacePatterns;
  const root = discovery.workspaceRoot;
  if (patterns === undefined || root === undefined) return false;
  if (normalize(dir) === normalize(root)) return true;
  const rel = path.relative(root, dir);
  if (rel === "" || rel.startsWith("..")) return false;
  const relPosix = rel.split(path.sep).join("/");
  let matched = false;
  for (const pattern of patterns) {
    if (unsupportedGlobReason(pattern) !== undefined) return undefined;
    if (matchWorkspacePattern(relPosix, pattern)) matched = true;
  }
  return matched;
}

/** npm workspace root as seen by npm, or undefined when npm declares
 *  no workspace here (npm ignores `pnpm-workspace.yaml`). */
function npmWorkspaceRoot(
  discovery: NodeWorkspaceDiscovery,
): string | undefined {
  return discovery.npmWorkspacePatterns !== undefined
    ? discovery.workspaceRoot
    : undefined;
}

/**
 * Does npm workspace resolution apply for this manager version?
 * npm Workspaces arrived in npm 7.0.0 (npm 7.0.0 release
 * announcement, 2020-10-13); npm 6 and earlier have no workspace
 * behaviour and ignore the `workspaces` field entirely. FIX-R2
 * (GPT R2 P1-R2-02): the FIX-R1 version profiles listed npm 6–11
 * as supported but the local-install branch called
 * `npmWorkspaceRoot()` unconditionally, so an npm 6 install in a
 * workspace member was wrongly hoisted to the workspace root.
 *
 * - `applies`: supported npm 7+ — workspace hoisting as before.
 * - `ignored`: supported npm ≤6 — the declaration is ignored and
 *   the package is treated as standalone (its own tree + lockfile).
 * - `unknown`: missing or unsupported version — the two behaviours
 *   cannot be told apart, so a workspace-dependent command is
 *   UNKNOWN (spec §6.4). The message is the unknownReason and the
 *   ruleId names the failure; callers that wrap the unknown in a
 *   branch rule ID use the message only.
 */
function npmWorkspaceVersionGate(
  managerVersion: string | undefined,
):
  | { applies: true }
  | { ignored: string }
  | { unknown: { message: string; ruleId: string } } {
  const profile = resolveVersionProfile("npm", managerVersion);
  if (profile.status === "missing") {
    return {
      unknown: {
        message:
          "no --manager-version was given, so npm 6 (no Workspaces support, package treated as standalone) cannot be told apart from npm 7+ (workspace hoisting); a workspace-dependent install target must not be guessed",
        ruleId: "npm.workspace-version-missing",
      },
    };
  }
  if (profile.status === "unsupported") {
    return { unknown: { message: profile.reason, ruleId: "npm.version-unsupported" } };
  }
  if (profile.major < 7) {
    return {
      ignored: `npm ${managerVersion} has no Workspaces support (introduced in npm 7.0.0), so the package.json#workspaces declaration is ignored and the package is treated as standalone`,
    };
  }
  return { applies: true };
}

interface LocalTarget {
  kind: TargetKind;
  /** Package whose manifest is written (or read). */
  packageRoot: string;
  /** Install-tree root (`node_modules` directory). */
  treePath: string;
  /** Manifest path of the target package. */
  manifestPath: string;
  /** Lockfile path for this target's scope (may not exist yet for
   *  install/update — npm creates it there). */
  lockfilePath: string;
  /** Lockfile already proven to exist (required for `npm ci`). */
  lockfileExists: boolean;
  workspaceRoot?: string;
}

function buildUnknown(
  opts: ResolveNpmOptions,
  action: string,
  unknownReasons: string[],
  reasons: ReasonEntry[],
  knownPaths: ReportPath[],
  workspaceRoot?: string,
  packageRoot?: string,
  // FIX-R4 (GPT R4 P1-R4-01, refining FIX-R3 P2-R3-01): the manifest
  // of a proven target package whose effect does not depend on the
  // undetermined fact. A plain install always writes the addressed
  // package's package.json — the missing npm version only gates
  // where the TREE is hoisted, not whether the manifest is written —
  // so an UNKNOWN report must retain that determined effect instead
  // of dropping it (the old code hard-returned fileEffects: []).
  // Callers pass the DETERMINED EFFECT (manifestEffect()), not just
  // the path: FIX-R3 passed only the path and buildUnknown stamped
  // WILL_WRITE unconditionally, which is wrong for `npm ci`,
  // `npm update`, and a bare `npm install` (all READ_ONLY). Callers
  // pass this only when the target package is proven (workspace
  // member / --prefix member / plain local package); --workspace-flag
  // and global UNKNOWNs do not have a determined manifest effect and
  // pass nothing.
  manifestEffect?: FileEffectEntry,
): InstallScopeReportV1 {
  const report: InstallScopeReportV1 = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    verdict: "UNKNOWN",
    manager: "npm",
    action,
    cwd: opts.discovery.cwd,
    targetKind: "UNKNOWN",
    paths: [
      ...knownPaths,
      { kind: "target", status: "UNKNOWN" },
    ],
    fileEffects:
      manifestEffect === undefined
        ? []
        : [manifestEffect],
    reasons,
    unknownReasons,
    assumptions: [...opts.discovery.assumptions],
    analyzerVersion: ANALYZER_VERSION,
  };
  if (workspaceRoot !== undefined) report.workspaceRoot = workspaceRoot;
  if (packageRoot !== undefined) report.packageRoot = packageRoot;
  return report;
}

function buildDeterminate(
  opts: ResolveNpmOptions,
  action: string,
  targetKind: TargetKind,
  targetPath: string,
  workspaceRoot: string | undefined,
  packageRoot: string | undefined,
  paths: ReportPath[],
  fileEffects: FileEffectEntry[],
  reasons: ReasonEntry[],
  assumptions: string[],
): InstallScopeReportV1 {
  const report: InstallScopeReportV1 = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    verdict: "DETERMINATE",
    manager: "npm",
    action,
    cwd: opts.discovery.cwd,
    targetKind,
    targetPath,
    paths,
    fileEffects,
    reasons,
    unknownReasons: [],
    assumptions: [...opts.discovery.assumptions, ...assumptions],
    analyzerVersion: ANALYZER_VERSION,
  };
  if (workspaceRoot !== undefined) report.workspaceRoot = workspaceRoot;
  if (packageRoot !== undefined) report.packageRoot = packageRoot;
  return report;
}

/** Known facts the report may carry even under UNKNOWN. The optional
 *  manifestPath is the package.json of a proven target package whose
 *  write is determined even though the verdict is UNKNOWN (FIX-R3,
 *  GPT R3 P2-R3-01); it is carried as a DETERMINATE manifest path
 *  alongside the workspace-root and package-root facts. */
function knownFacts(
  discovery: NodeWorkspaceDiscovery,
  manifestPath?: string,
): { paths: ReportPath[]; workspaceRoot?: string; packageRoot?: string } {
  const paths: ReportPath[] = [];
  const workspaceRoot = npmWorkspaceRoot(discovery);
  if (workspaceRoot !== undefined) {
    paths.push({
      kind: "workspace-root",
      path: workspaceRoot,
      status: "DETERMINATE",
    });
  }
  if (discovery.packageRoot !== undefined) {
    paths.push({
      kind: "package-root",
      path: discovery.packageRoot,
      status: "DETERMINATE",
    });
  }
  if (manifestPath !== undefined) {
    paths.push({
      kind: "manifest",
      path: manifestPath,
      status: "DETERMINATE",
    });
  }
  return {
    paths,
    workspaceRoot,
    packageRoot: discovery.packageRoot,
  };
}

/** Discovery reasons worth carrying into the report (stable T004
 *  rule IDs, package / workspace facts only). */
function discoveryReasons(
  discovery: NodeWorkspaceDiscovery,
): ReasonEntry[] {
  return discovery.reasons
    .filter((r) =>
      [
        "discovery.node-package-found",
        "discovery.node-workspace-found",
        "discovery.workspace-declaration-conflict",
      ].includes(r.ruleId),
    )
    .map((r) => ({
      ruleId: r.ruleId,
      message: r.message,
      evidencePaths: [...r.evidencePaths],
    }));
}

/** The manifest file effect determined by the npm command itself,
 *  independent of any undetermined target/version facts. This is the
 *  single source of truth for the manifest entry: localEffects()
 *  uses it for DETERMINATE reports and buildUnknown() uses it for
 *  UNKNOWN reports, so the two cannot drift apart again.
 *  FIX-R4 (GPT R4 P1-R4-01): FIX-R3 passed only the manifest PATH
 *  into buildUnknown(), which then stamped WILL_WRITE
 *  unconditionally — but only a package-naming install writes the
 *  manifest; `npm ci`, `npm update`, and a bare `npm install` only
 *  read it. The effect must therefore be decided by the command
 *  (action + whether it names packages), never defaulted from the
 *  path alone. */
function manifestEffect(
  action: NpmAst["action"],
  hasPackages: boolean,
  manifestPath: string,
): FileEffectEntry {
  if (action === "install" && hasPackages) {
    return {
      path: manifestPath,
      effect: "WILL_WRITE",
      reason: "npm install adds the named package(s) to the target package.json",
    };
  }
  if (action === "ci") {
    return {
      path: manifestPath,
      effect: "READ_ONLY",
      reason: "npm ci reads the manifest as an input; it never rewrites it",
    };
  }
  if (action === "update") {
    return {
      path: manifestPath,
      effect: "READ_ONLY",
      reason: "npm update respects the package.json range constraints and does not rewrite them",
    };
  }
  return {
    path: manifestPath,
    effect: "READ_ONLY",
    reason: "a bare npm install adds no dependency, so the manifest is only read",
  };
}

/** File effects for a local (non-global) install / ci / update. */
function localEffects(
  action: NpmAst["action"],
  hasPackages: boolean,
  target: LocalTarget,
): FileEffectEntry[] {
  const { manifestPath, lockfilePath, treePath } = target;
  if (action === "ci") {
    return [
      manifestEffect(action, hasPackages, manifestPath),
      {
        path: lockfilePath,
        effect: "READ_ONLY",
        reason: "npm ci installs exactly what the lockfile pins; it never rewrites it",
      },
      {
        path: treePath,
        effect: "DELETE_RECREATE",
        reason: "npm ci deletes the install tree and rebuilds it from the lockfile",
      },
    ];
  }
  if (action === "update") {
    return [
      manifestEffect(action, hasPackages, manifestPath),
      {
        path: lockfilePath,
        effect: "WILL_WRITE",
        reason: "npm update records the updated resolutions in the lockfile",
      },
      {
        path: treePath,
        effect: "WILL_WRITE",
        reason: "npm update installs the updated dependency tree",
      },
    ];
  }
  // install
  if (hasPackages) {
    return [
      manifestEffect(action, hasPackages, manifestPath),
      {
        path: lockfilePath,
        effect: "WILL_WRITE",
        reason: "npm install records the added package(s) in the lockfile",
      },
      {
        path: treePath,
        effect: "WILL_WRITE",
        reason: "npm install writes the named package(s) into the install tree",
      },
    ];
  }
  return [
    manifestEffect(action, hasPackages, manifestPath),
    {
      path: lockfilePath,
      effect: "MAY_WRITE",
      reason: "a bare npm install may update the lockfile if the tree is out of sync with it",
    },
    {
      path: treePath,
      effect: "MAY_WRITE",
      reason: "a bare npm install writes the install tree only if it is missing or out of sync",
    },
  ];
}

/** Resolve a `--prefix` / env value: absolute passes through,
 *  relative resolves against the cwd. */
function resolveAgainstCwd(value: string, cwd: string): string {
  return path.isAbsolute(value)
    ? normalize(value)
    : path.resolve(cwd, value);
}

// ---------------------------------------------------------------------------
// Local target construction (shared by the local / --workspace /
// --prefix branches)
// ---------------------------------------------------------------------------

/**
 * Build the local target for a package directory that is already
 * proven to hold a package.json. Returns undefined (with reasons)
 * when the scope cannot be proven.
 *
 * P044-FIX-R2 (P1-R2-02): when an npm workspace IS declared, the
 * version gate decides whether workspace semantics apply at all —
 * npm 6 ignores the declaration (standalone + `workspaceIgnored`
 * note), a missing/unsupported version is UNKNOWN, npm 7+ hoists.
 * `managerVersion` is only consulted when a workspace is declared;
 * standalone packages never need it.
 */
function localTargetForPackage(
  discovery: NodeWorkspaceDiscovery,
  packageRoot: string,
  manifestPath: string,
  managerVersion?: string,
): { target: LocalTarget; workspaceIgnored?: string } | { unknown: string[] } {
  /** The package as standalone: its own tree and lockfile. Used
   *  both when no workspace is declared and when npm 6 ignores the
   *  declaration (FIX-R2). */
  const standaloneTarget = (): LocalTarget => {
    const lockfilePath =
      discovery.npmLockfilePath !== undefined &&
      path.dirname(discovery.npmLockfilePath) === normalize(packageRoot)
        ? discovery.npmLockfilePath
        : path.join(packageRoot, "package-lock.json");
    const lockfileExists =
      discovery.npmLockfilePath !== undefined &&
      path.dirname(discovery.npmLockfilePath) === normalize(packageRoot);
    return {
      kind: "PROJECT_LOCAL",
      packageRoot,
      treePath: path.join(packageRoot, "node_modules"),
      manifestPath,
      lockfilePath,
      lockfileExists,
    };
  };

  const wsRoot = npmWorkspaceRoot(discovery);
  if (wsRoot === undefined) {
    // No npm workspace: standalone package.
    return { target: standaloneTarget() };
  }

  const member = npmMemberStatus(discovery, packageRoot);
  if (member === undefined) {
    return {
      unknown: [
        `cannot prove whether "${packageRoot}" is a member of the npm workspace at "${wsRoot}": a workspace glob cannot be evaluated (unsupported pattern)`,
      ],
    };
  }
  if (!member) {
    // A package inside the repo but outside the workspace globs: it
    // is independent of the workspace, with its own tree and
    // lockfile. The version is irrelevant here — standalone either
    // way — so the gate below is not consulted. (Kept verbatim from
    // the pre-FIX-R2 branch: its own lockfile path, lockfileExists
    // false — the workspace root lockfile is NOT this package's.)
    return {
      target: {
        kind: "PROJECT_LOCAL",
        packageRoot,
        treePath: path.join(packageRoot, "node_modules"),
        manifestPath,
        lockfilePath: path.join(packageRoot, "package-lock.json"),
        lockfileExists: false,
      },
    };
  }

  // Workspace member (or the root itself): whether the install is
  // hoisted depends on the npm version (FIX-R2 gate above).
  const gate = npmWorkspaceVersionGate(managerVersion);
  if ("unknown" in gate) {
    return { unknown: [gate.unknown.message] };
  }
  if ("ignored" in gate) {
    // npm 6 has no Workspaces support: the declaration is ignored
    // and the package is standalone — NOT hoisted, NOT unknown.
    return { target: standaloneTarget(), workspaceIgnored: gate.ignored };
  }

  // Workspace member (or the root itself): the tree is hoisted to
  // the workspace root; the lockfile lives at the workspace root.
  const lockfilePath =
    discovery.npmLockfilePath ?? path.join(wsRoot, "package-lock.json");
  return {
    target: {
      kind: "WORKSPACE",
      packageRoot,
      treePath: path.join(wsRoot, "node_modules"),
      manifestPath,
      lockfilePath,
      lockfileExists: discovery.npmLockfilePath !== undefined,
      workspaceRoot: wsRoot,
    },
  };
}

// ---------------------------------------------------------------------------
// --workspace resolution
// ---------------------------------------------------------------------------

function resolveWorkspaceValue(
  discovery: NodeWorkspaceDiscovery,
  value: string,
  cwd: string,
): { dirs: string[] } | { unknown: string } {
  const wsRoot = npmWorkspaceRoot(discovery);
  if (wsRoot === undefined) {
    return {
      unknown: `--workspace "${value}" names a workspace member, but no npm workspace is declared here (npm ignores pnpm-workspace.yaml)`,
    };
  }
  // An unsupported npm glob makes the member listing unprovable: an
  // unlisted member could share the requested name.
  for (const pattern of discovery.npmWorkspacePatterns ?? []) {
    if (unsupportedGlobReason(pattern) !== undefined) {
      return {
        unknown: `cannot resolve --workspace "${value}": an npm workspace glob cannot be evaluated (unsupported pattern), so the member list may be incomplete`,
      };
    }
  }
  const matched = new Set<string>();
  // Exact name match.
  for (const member of discovery.members) {
    if (member.name !== undefined && member.name === value) {
      matched.add(normalize(member.dir));
    }
  }
  // Path match: relative values resolve against the cwd first, then
  // against the workspace root (npm accepts either spelling); an
  // absolute value is used as-is.
  const candidates: string[] = [];
  if (path.isAbsolute(value)) {
    candidates.push(normalize(value));
  } else {
    candidates.push(normalize(path.resolve(cwd, value)));
    candidates.push(normalize(path.resolve(wsRoot, value)));
  }
  const memberDirs = new Set(discovery.members.map((m) => normalize(m.dir)));
  for (const candidate of candidates) {
    if (memberDirs.has(candidate)) matched.add(candidate);
  }
  // The workspace root itself is addressable when it has a package.json.
  if (candidates.includes(normalize(wsRoot)) && memberDirs.has(normalize(wsRoot))) {
    matched.add(normalize(wsRoot));
  }
  if (matched.size === 0) {
    return {
      unknown: `no workspace member matches --workspace "${value}" (no member with that name or path under "${wsRoot}")`,
    };
  }
  if (matched.size > 1) {
    return {
      unknown: `--workspace "${value}" matches more than one workspace member (${[...matched].sort().join(", ")}); the target is ambiguous`,
    };
  }
  return { dirs: [...matched] };
}

// ---------------------------------------------------------------------------
// Global prefix resolution
// ---------------------------------------------------------------------------

interface GlobalPrefix {
  prefix: string;
  ruleId: string;
  message: string;
  evidencePaths: string[];
  assumptions: string[];
}

function resolveGlobalPrefix(
  opts: ResolveNpmOptions,
  npmrc: NpmrcReadResult,
): { prefix: GlobalPrefix } | { unknown: string } {
  const { ast, environment } = opts;
  const cwd = opts.cwd ?? opts.discovery.cwd;
  if (ast.prefix !== undefined) {
    return {
      prefix: {
        prefix: resolveAgainstCwd(ast.prefix, cwd),
        ruleId: "npm.global-prefix-flag",
        message: `--prefix "${ast.prefix}" overrides the global prefix on the command line`,
        evidencePaths: [],
        assumptions:
          path.isAbsolute(ast.prefix)
            ? []
            : [`relative --prefix "${ast.prefix}" resolved against the cwd "${cwd}"`],
      },
    };
  }
  const envPrefix = environment.NPM_CONFIG_PREFIX;
  if (envPrefix !== undefined && envPrefix !== "") {
    return {
      prefix: {
        prefix: resolveAgainstCwd(envPrefix, cwd),
        ruleId: "npm.global-prefix-env",
        message: "NPM_CONFIG_PREFIX from the environment snapshot sets the global prefix",
        evidencePaths: [],
        assumptions:
          path.isAbsolute(envPrefix)
            ? []
            : [`relative NPM_CONFIG_PREFIX "${envPrefix}" resolved against the cwd "${cwd}"`],
      },
    };
  }
  if (npmrc.unknown.some((u) => u.ruleId === "discovery.npmrc-unresolved-env-var")) {
    return {
      unknown:
        "a .npmrc prefix references an environment variable that is not in the whitelisted snapshot, so the global prefix cannot be proven",
    };
  }
  if (npmrc.prefix !== undefined) {
    return {
      prefix: {
        prefix: npmrc.prefix,
        ruleId: "npm.global-prefix-npmrc",
        message: `.npmrc states the global prefix (from "${npmrc.prefixSource ?? "an .npmrc file"}")`,
        evidencePaths:
          npmrc.prefixSource !== undefined ? [npmrc.prefixSource] : [],
        assumptions: [...npmrc.assumptions],
      },
    };
  }
  return {
    unknown:
      "no global prefix can be proven: no --prefix flag, no NPM_CONFIG_PREFIX in the environment snapshot, and no .npmrc states a prefix (npm has no provable default prefix from this snapshot)",
  };
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

export function resolveNpm(options: ResolveNpmOptions): ResolveNpmResult {
  const { ast, discovery } = options;
  const platform = options.platform;
  const cwd = options.cwd ?? discovery.cwd;
  const action = ast.action;
  const npmrc =
    options.npmrc ??
    readNpmrcChain({
      cwd,
      platform,
      environment: options.environment,
      explicitConfigFiles: options.explicitConfigFiles,
    });
  const facts = knownFacts(discovery);
  const baseReasons = discoveryReasons(discovery);

  // --- Global branch (ignores the local package / workspace). ---
  if (ast.global) {
    if (action === "install" && ast.packages.length === 0) {
      return buildUnknown(
        options,
        action,
        [
          "a bare `npm install -g` names no package, so no global install target can be proven",
        ],
        [
          ...baseReasons,
          reason(
            "npm.global-bare-install-unknown",
            "npm install -g with no package argument does not name a package to install globally",
            [],
          ),
        ],
        facts.paths,
        facts.workspaceRoot,
        facts.packageRoot,
      );
    }
    // P044-FIX-R1 (P1-R1-02): an unsupported npm version is
    // unmodeled, so a global install — whose layout is the
    // version-sensitive branch — fails closed instead of assuming
    // the current layout. A missing version keeps the current
    // layout (stable across the modeled npm 6–11 range) and is
    // recorded as an assumption on the report below.
    const versionProfile = resolveVersionProfile(
      "npm",
      options.managerVersion,
    );
    if (versionProfile.status === "unsupported") {
      return buildUnknown(
        options,
        action,
        [versionProfile.reason],
        [
          ...baseReasons,
          reason("npm.version-unsupported", versionProfile.reason, []),
        ],
        facts.paths,
        facts.workspaceRoot,
        facts.packageRoot,
      );
    }
    const resolved = resolveGlobalPrefix(options, npmrc);
    if ("unknown" in resolved) {
      return buildUnknown(
        options,
        action,
        [resolved.unknown],
        [
          ...baseReasons,
          reason("npm.global-prefix-missing", resolved.unknown, [
            ...(npmrc.sources ?? []),
          ]),
        ],
        facts.paths,
        facts.workspaceRoot,
        facts.packageRoot,
      );
    }
    const { prefix } = resolved;
    // npm global layout (docs R2): POSIX `<prefix>/lib/node_modules`
    // + `<prefix>/bin`; win32 `<prefix>/node_modules` + `<prefix>`.
    const treePath =
      platform === "win32"
        ? path.join(prefix.prefix, "node_modules")
        : path.join(prefix.prefix, "lib", "node_modules");
    const binDir =
      platform === "win32" ? prefix.prefix : path.join(prefix.prefix, "bin");
    const effects: FileEffectEntry[] = [
      {
        path: treePath,
        effect: "WILL_WRITE",
        reason: `npm ${action} -g installs the global package tree under the global prefix`,
      },
      {
        path: binDir,
        effect: "MAY_WRITE",
        reason: "a globally installed package writes executables here only if it declares bin entries",
      },
    ];
    return buildDeterminate(
      options,
      action,
      "NPM_GLOBAL",
      treePath,
      undefined,
      undefined,
      [
        { kind: "target", path: treePath, status: "DETERMINATE" },
        { kind: "install-tree", path: treePath, status: "DETERMINATE" },
        { kind: "bin-dir", path: binDir, status: "DETERMINATE" },
        { kind: "global-prefix", path: prefix.prefix, status: "DETERMINATE" },
      ],
      effects,
      [
        ...baseReasons,
        reason(prefix.ruleId, prefix.message, prefix.evidencePaths),
        reason(
          "npm.global-target",
          `global ${action} target is the node_modules directory under the global prefix`,
          [],
        ),
      ],
      [
        ...prefix.assumptions,
        ...(versionProfile.status === "missing"
          ? [
              "no --manager-version was given; the npm global layout is stable across the modeled range (npm 6–11), so the current layout is assumed",
            ]
          : []),
      ],
    );
  }

  // --- Explicit --workspace branch (parser already rejects -g / --prefix
  //    combined with --workspace, so this branch is exclusive). ---
  if (ast.workspaces.length > 0) {
    if (action === "ci") {
      return buildUnknown(
        options,
        action,
        [
          "npm ci --workspace is outside the provable scope: the frozen contract does not define whether the tree is rebuilt at the workspace root or the member",
        ],
        [
          ...baseReasons,
          reason(
            "npm.ci-workspace-unknown",
            "npm ci with --workspace has no provable install-tree / lockfile scope in the frozen contract",
            [],
          ),
        ],
        facts.paths,
        facts.workspaceRoot,
        facts.packageRoot,
      );
    }
    if (npmWorkspaceRoot(discovery) === undefined) {
      return buildUnknown(
        options,
        action,
        [
          `--workspace was given, but no npm workspace is declared here (npm ignores pnpm-workspace.yaml)`,
        ],
        [
          ...baseReasons,
          reason(
            "npm.workspace-missing",
            "--workspace requires an npm workspace declaration (package.json#workspaces)",
            [],
          ),
        ],
        facts.paths,
        facts.workspaceRoot,
        facts.packageRoot,
      );
    }
    const resolvedDirs = new Set<string>();
    for (const value of ast.workspaces) {
      const resolved = resolveWorkspaceValue(discovery, value, cwd);
      if ("unknown" in resolved) {
        return buildUnknown(
          options,
          action,
          [resolved.unknown],
          [
            ...baseReasons,
            reason("npm.workspace-unresolved", resolved.unknown, []),
          ],
          facts.paths,
          facts.workspaceRoot,
          facts.packageRoot,
        );
      }
      for (const dir of resolved.dirs) resolvedDirs.add(dir);
    }
    if (resolvedDirs.size > 1) {
      const message = `--workspace values select different members (${[...resolvedDirs].sort().join(", ")}); a single install target cannot be proven`;
      return buildUnknown(
        options,
        action,
        [message],
        [
          ...baseReasons,
          reason("npm.workspace-multiple-members", message, []),
        ],
        facts.paths,
        facts.workspaceRoot,
        facts.packageRoot,
      );
    }
    const memberDir = [...resolvedDirs][0];
    const member = discovery.members.find(
      (m) => normalize(m.dir) === memberDir,
    );
    // FIX-R2 (P1-R2-02): the --workspace flag itself requires npm
    // 7+ (Workspaces arrived in npm 7.0.0). npm 6 has no --workspace
    // flag and no workspace behaviour, so an explicit --workspace
    // command under npm 6 is UNKNOWN — it cannot be reinterpreted
    // as a standalone install, because the flag changes which
    // package the command addresses. A missing or unsupported
    // version likewise cannot prove what the flag would do.
    const wsGate = npmWorkspaceVersionGate(options.managerVersion);
    if ("unknown" in wsGate) {
      return buildUnknown(
        options,
        action,
        [wsGate.unknown.message],
        [
          ...baseReasons,
          reason(wsGate.unknown.ruleId, wsGate.unknown.message, []),
        ],
        facts.paths,
        facts.workspaceRoot,
        memberDir,
      );
    }
    if ("ignored" in wsGate) {
      return buildUnknown(
        options,
        action,
        [wsGate.ignored],
        [
          ...baseReasons,
          reason("npm.workspace-version-too-old", wsGate.ignored, []),
        ],
        facts.paths,
        facts.workspaceRoot,
        memberDir,
      );
    }
    const manifestPath = path.join(memberDir, "package.json");
    const built = localTargetForPackage(
      discovery,
      memberDir,
      manifestPath,
      options.managerVersion,
    );
    if ("unknown" in built) {
      return buildUnknown(
        options,
        action,
        built.unknown,
        [
          ...baseReasons,
          reason("npm.workspace-member-unknown", built.unknown[0], []),
        ],
        knownFacts(discovery, manifestPath).paths,
        facts.workspaceRoot,
        memberDir,
        // FIX-R4 (P1-R4-01): pass the DETERMINED manifest effect, not
        // just the path — ci / update / bare install only READ the
        // member manifest (only a package-naming install writes it).
        manifestEffect(action, ast.packages.length > 0, manifestPath),
      );
    }
    const target = built.target;
    return buildDeterminate(
      options,
      action,
      target.kind,
      target.treePath,
      target.workspaceRoot,
      target.packageRoot,
      [
        { kind: "target", path: target.treePath, status: "DETERMINATE" },
        { kind: "install-tree", path: target.treePath, status: "DETERMINATE" },
        { kind: "manifest", path: target.manifestPath, status: "DETERMINATE" },
        { kind: "lockfile", path: target.lockfilePath, status: "DETERMINATE" },
        { kind: "package-root", path: target.packageRoot, status: "DETERMINATE" },
      ],
      localEffects(action, ast.packages.length > 0, target),
      [
        ...baseReasons,
        reason(
          "npm.explicit-workspace",
          `--workspace ${ast.workspaces.map((w) => `"${w}"`).join(", ")} maps uniquely to workspace member "${memberDir}"${member?.name !== undefined ? ` (${member.name})` : ""}`,
          [manifestPath],
        ),
        reason(
          "npm.install-tree-hoisted",
          "in an npm workspace the install tree lives at the workspace root, not in the member directory",
          [],
        ),
      ],
      [],
    );
  }

  // --- --prefix branch (local, non-global). Only the CLI flag
  //    redirects a local install; env / .npmrc prefix is global-only. ---
  if (ast.prefix !== undefined) {
    const prefixDir = resolveAgainstCwd(ast.prefix, cwd);
    const provenDirs = new Set<string>([
      ...discovery.members.map((m) => normalize(m.dir)),
      ...(discovery.packageRoot !== undefined
        ? [normalize(discovery.packageRoot)]
        : []),
    ]);
    if (!provenDirs.has(normalize(prefixDir))) {
      return buildUnknown(
        options,
        action,
        [
          `--prefix "${ast.prefix}" resolves to "${prefixDir}", which the discovery snapshot does not prove to hold a package.json; an unverified prefix target is not guessed`,
        ],
        [
          ...baseReasons,
          reason(
            "npm.prefix-unproven",
            `--prefix target "${prefixDir}" is not a package directory proven by discovery`,
            [],
          ),
        ],
        facts.paths,
        facts.workspaceRoot,
        facts.packageRoot,
      );
    }
    const manifestPath = path.join(prefixDir, "package.json");
    const built = localTargetForPackage(
      discovery,
      prefixDir,
      manifestPath,
      options.managerVersion,
    );
    if ("unknown" in built) {
      return buildUnknown(
        options,
        action,
        built.unknown,
        [
          ...baseReasons,
          reason("npm.prefix-member-unknown", built.unknown[0], []),
        ],
        knownFacts(discovery, manifestPath).paths,
        facts.workspaceRoot,
        prefixDir,
        // FIX-R4 (P1-R4-01): the --prefix member manifest effect is
        // determined even though the tree target is UNKNOWN — pass the
        // effect decided by the command, not an unconditional write.
        manifestEffect(action, ast.packages.length > 0, manifestPath),
      );
    }
    const target = built.target;
    if (action === "ci" && !target.lockfileExists) {
      return buildUnknown(
        options,
        action,
        [
          `npm ci requires a lockfile, but no lockfile was found for the --prefix target "${prefixDir}"`,
        ],
        [
          ...baseReasons,
          reason(
            "npm.ci-lockfile-missing",
            "npm ci cannot run without a lockfile at the target scope",
            [],
          ),
        ],
        facts.paths,
        target.workspaceRoot,
        prefixDir,
      );
    }
    return buildDeterminate(
      options,
      action,
      target.kind,
      target.treePath,
      target.workspaceRoot,
      target.packageRoot,
      [
        { kind: "target", path: target.treePath, status: "DETERMINATE" },
        { kind: "install-tree", path: target.treePath, status: "DETERMINATE" },
        { kind: "manifest", path: target.manifestPath, status: "DETERMINATE" },
        { kind: "lockfile", path: target.lockfilePath, status: "DETERMINATE" },
        { kind: "package-root", path: target.packageRoot, status: "DETERMINATE" },
      ],
      localEffects(action, ast.packages.length > 0, target),
      [
        ...baseReasons,
        reason(
          "npm.prefix-flag-local",
          `--prefix "${ast.prefix}" sets the local install root to "${prefixDir}"`,
          [manifestPath],
        ),
        ...(target.kind === "WORKSPACE"
          ? [
              reason(
                "npm.install-tree-hoisted",
                "in an npm workspace the install tree lives at the workspace root, not in the member directory",
                [],
              ),
            ]
          : []),
        // FIX-R2 (P1-R2-02): npm 6 ignores the workspace
        // declaration, so a --prefix install into a member is
        // standalone — record why the workspace was not used.
        ...(built.workspaceIgnored !== undefined
          ? [
              reason(
                "npm.workspace-ignored-npm6",
                built.workspaceIgnored,
                [manifestPath],
              ),
            ]
          : []),
      ],
      path.isAbsolute(ast.prefix)
        ? []
        : [`relative --prefix "${ast.prefix}" resolved against the cwd "${cwd}"`],
    );
  }

  // --- Plain local branch: the cwd package. ---
  if (discovery.packageRoot === undefined) {
    const unparseable = discovery.unknown.some((u) =>
      u.ruleId.startsWith("discovery.unparseable-package-json"),
    );
    return buildUnknown(
      options,
      action,
      [
        unparseable
          ? "the nearest package.json cannot be parsed, so no local install target can be proven"
          : "no package.json was found on the ancestor chain of the cwd, so a local install has no target package",
      ],
      [
        ...baseReasons,
        reason(
          "npm.local-package-missing",
          "a local npm install requires a package.json on the cwd ancestor chain",
          [],
        ),
      ],
      facts.paths,
      facts.workspaceRoot,
      undefined,
    );
  }
  const packageRoot = discovery.packageRoot;
  const manifestPath =
    discovery.packageManifestPath ?? path.join(packageRoot, "package.json");
  const built = localTargetForPackage(
    discovery,
    packageRoot,
    manifestPath,
    options.managerVersion,
  );
  if ("unknown" in built) {
    return buildUnknown(
      options,
      action,
      built.unknown,
      [
        ...baseReasons,
        reason("npm.local-member-unknown", built.unknown[0], []),
      ],
      knownFacts(discovery, manifestPath).paths,
      facts.workspaceRoot,
      packageRoot,
      // FIX-R4 (P1-R4-01): same defect class as the workspace-member
      // branch — the local package manifest effect is determined even
      // though the tree target is UNKNOWN; pass the effect decided by
      // the command (ci / update / bare install read it, they do not
      // write it).
      manifestEffect(action, ast.packages.length > 0, manifestPath),
    );
  }
  const target = built.target;
  if (action === "ci" && !target.lockfileExists) {
    return buildUnknown(
      options,
      action,
      [
        `npm ci requires a lockfile, but no lockfile was found at the ${target.kind === "WORKSPACE" ? "workspace root" : "package root"} for "${packageRoot}"`,
      ],
      [
        ...baseReasons,
        reason(
          "npm.ci-lockfile-missing",
          "npm ci cannot run without a lockfile at the target scope",
          [],
        ),
      ],
      facts.paths,
      target.workspaceRoot,
      packageRoot,
    );
  }
  return buildDeterminate(
    options,
    action,
    target.kind,
    target.treePath,
    target.workspaceRoot,
    target.packageRoot,
    [
      { kind: "target", path: target.treePath, status: "DETERMINATE" },
      { kind: "install-tree", path: target.treePath, status: "DETERMINATE" },
      { kind: "manifest", path: target.manifestPath, status: "DETERMINATE" },
      { kind: "lockfile", path: target.lockfilePath, status: "DETERMINATE" },
      { kind: "package-root", path: target.packageRoot, status: "DETERMINATE" },
    ],
    localEffects(action, ast.packages.length > 0, target),
    [
      ...baseReasons,
      ...(target.kind === "WORKSPACE"
        ? [
            reason(
              "npm.workspace-member",
              `cwd package "${packageRoot}" is a member of the npm workspace at "${target.workspaceRoot}"`,
              [manifestPath],
            ),
            reason(
              "npm.install-tree-hoisted",
              "in an npm workspace the install tree lives at the workspace root, not in the member directory",
              [],
            ),
          ]
        : [
            reason(
              "npm.standalone-package",
              `cwd package "${packageRoot}" is not in an npm workspace; the install tree lives in the package itself`,
              [manifestPath],
            ),
          ]),
      ...(action === "ci"
        ? [
            reason(
              "npm.ci-rebuild",
              "npm ci deletes and recreates the install tree from the lockfile; manifest and lockfile are read-only inputs",
              [target.lockfilePath],
            ),
          ]
        : []),
      // FIX-R2 (P1-R2-02): npm 6 ignores the workspace declaration,
      // so a member install is standalone — record why the workspace
      // was not used.
      ...(built.workspaceIgnored !== undefined
        ? [
            reason(
              "npm.workspace-ignored-npm6",
              built.workspaceIgnored,
              [manifestPath],
            ),
          ]
        : []),
    ],
    [],
  );
}
