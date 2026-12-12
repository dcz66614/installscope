// P044-T004: Node workspace discovery.
//
// Walks ONLY the cwd ancestor chain (PROJECT_BOOK.md §10.2) looking for
// `package.json` and `pnpm-workspace.yaml` markers.
//
// Manager rules that shape this module (PROJECT_BOOK.md §6.1–6.2,
// §10.2; pnpm docs):
// - npm reads workspaces from the root `package.json#workspaces`
//   (an array of globs, or `{ "packages": [...] }`). npm ignores
//   `pnpm-workspace.yaml` entirely.
// - pnpm reads its workspace from `pnpm-workspace.yaml#packages` and
//   IGNORES `package.json#workspaces`. So when both declarations exist
//   at the same root with different globs, that is NOT an error: it is
//   a per-manager fact, reported as `workspaceDeclarationConflict`
//   while membership is resolved separately per manager
//   (`npmMember` / `pnpmMember`). Membership is UNKNOWN only when a
//   manager's own patterns cannot be evaluated (unsupported glob,
//   unparseable declaration, competing roots).
// - `sharedWorkspaceLockfile: false` in `pnpm-workspace.yaml` is out of
//   MVP scope (§6.2) and yields UNKNOWN.
// - Install-layout keys in `pnpm-workspace.yaml` (`virtual-store-dir`,
//   `node-linker`, `modules-dir`, and the other keys in
//   PNPM_LAYOUT_KEY_DEFAULTS) are surfaced with a default flag; a
//   non-default value, or any unrecognized key that could affect the
//   install layout, yields UNKNOWN (§6.2/§6.4). A key present with
//   exactly its pnpm documented default stays determinate.
// - pnpm Python integration (`python.enabled: true` in the yaml, a
//   `pyproject.toml` / `pylock.toml` / `[tool.pnpm.python]` in the
//   workspace — see pythonProject.ts `scanPnpmPythonIntegration`) is
//   out of MVP scope (§5.2) and yields UNKNOWN.
// - A cwd inside a workspace but outside any member package cannot be
//   attributed to a package: UNKNOWN.
// - Workspace globs use the supported subset in common.ts only.
// - No recursion, no source files, no symlink following out of the
//   repository; an unparseable or symlinked marker is UNKNOWN.

import path from "node:path";
import { parse as parseYaml } from "yaml";
import type { Platform } from "../domain/types.js";
import { scanPnpmPythonIntegration } from "./pythonProject.js";
import {
  ancestorChain,
  canonicalizeCwd,
  discoveryUnknown,
  listWorkspaceMembers,
  markerKind,
  matchWorkspacePattern,
  readRegularFile,
  relativePosix,
  unsupportedGlobReason,
  type DiscoveryReason,
  type DiscoveryUnknown,
} from "./common.js";

export interface NodePackageMember {
  dir: string;
  name?: string;
}

export interface NodeWorkspaceDiscovery {
  cwd: string;
  /** Nearest package.json on the ancestor chain. */
  packageRoot?: string;
  packageName?: string;
  packageManifestPath?: string;
  /** Nearest workspace declaration (npm and/or pnpm) at or above the
   *  package root. */
  workspaceRoot?: string;
  /** Root `package.json#workspaces` globs (npm's view), if declared. */
  npmWorkspacePatterns?: string[];
  /** `pnpm-workspace.yaml#packages` globs (pnpm's view), if declared. */
  pnpmWorkspacePatterns?: string[];
  pnpmWorkspaceYamlPath?: string;
  /** True when both declarations exist at the workspace root with
   *  different glob sets. Informational: membership is still resolved
   *  per manager. */
  workspaceDeclarationConflict: boolean;
  /** Membership of the cwd package per manager; undefined when that
   *  manager declares no workspace, or when membership is unprovable. */
  npmMember?: boolean;
  pnpmMember?: boolean;
  /** True when the package is a member under either manager's rules. */
  isWorkspaceMember?: boolean;
  /** Member package directories of the workspace root (root package
   *  included when it has a package.json), bounded listing only. */
  members: NodePackageMember[];
  /** pnpm `sharedWorkspaceLockfile` (default true when undeclared). */
  sharedWorkspaceLockfile?: boolean;
  pnpmLockfilePath?: string;
  npmLockfilePath?: string;
  /** pnpm Python integration detected (out of MVP scope → UNKNOWN). */
  pnpmPythonIntegration: boolean;
  pythonIntegrationEvidence: string[];
  /** Layout-affecting keys from the primary `pnpm-workspace.yaml`
   *  (see PnpmLayoutKey). Empty when no pnpm workspace is declared. */
  pnpmLayoutKeys: PnpmLayoutKey[];
  /** Unrecognized keys in the primary `pnpm-workspace.yaml`: the
   *  analyzer cannot prove they do not affect the install layout, so
   *  they fail closed (§6.4). */
  pnpmUnknownWorkspaceKeys: string[];
  unknown: DiscoveryUnknown[];
  reasons: DiscoveryReason[];
  evidencePaths: string[];
  assumptions: string[];
}

/**
 * One install-layout-affecting key found in `pnpm-workspace.yaml`.
 * `isDefault` is true only when the value equals the pnpm documented
 * default for that key (see PNPM_LAYOUT_KEY_DEFAULTS); anything else
 * changes the install tree and must fail closed (§6.2/§6.4).
 */
export interface PnpmLayoutKey {
  /** Kebab-case key (camelCase input is normalized, e.g.
   *  `nodeLinker` → `node-linker`). */
  key: string;
  /** Raw YAML value (string | boolean | string[] | other). */
  value: unknown;
  /** True when the value equals the pnpm documented default. */
  isDefault: boolean;
}

type LayoutKeyKind = "string" | "boolean" | "string-array";

// pnpm install-layout keys in `pnpm-workspace.yaml` and their
// pnpm-documented defaults, verified against the pnpm settings pages
// (https://pnpm.io/settings and https://pnpm.io/settings/node-modules)
// on 2026-12-09. A key present with exactly its default value keeps
// the MVP's default layout (`<root>/node_modules/.pnpm`, isolated
// linker, `node_modules` modules dir) and stays DETERMINATE; any
// other value changes where pnpm writes and must fail closed
// (PROJECT_BOOK.md §6.2/§6.4).
//
// Keys NOT in this table and not in the structural set {packages,
// sharedWorkspaceLockfile, python} are recorded as unknown workspace
// keys (see `unknownKeys` on PnpmWorkspaceEntry): the analyzer cannot
// prove they do not affect the install layout, so they fail closed
// too. That is deliberately conservative — a future task may add a
// vetted non-layout allowlist (e.g. `catalog`, `overrides`) once
// pnpm's semantics for each key are pinned — but silently dropping an
// unrecognized key is never allowed.
const PNPM_LAYOUT_KEY_DEFAULTS: Readonly<
  Record<string, { kind: LayoutKeyKind; default: string | boolean | string[] }>
> = {
  // Default: `node_modules/.pnpm` (pnpm.io settings/node-modules).
  "virtual-store-dir": { kind: "string", default: "node_modules/.pnpm" },
  // Default: `isolated` (pnpm.io settings/node-modules). The object
  // form (`{ type: isolated, hoist: ... }`) is never treated as the
  // default: its equivalence cannot be proven by a scalar comparison,
  // so it fails closed.
  "node-linker": { kind: "string", default: "isolated" },
  // Default: `node_modules` (pnpm.io settings/node-modules).
  "modules-dir": { kind: "string", default: "node_modules" },
  // Default: `true` (pnpm.io settings/node-modules).
  symlink: { kind: "boolean", default: true },
  // Default: `true` (pnpm.io settings/node-modules).
  "enable-modules-dir": { kind: "boolean", default: true },
  // Default: `['*']` (pnpm.io settings/node-modules).
  "hoist-pattern": { kind: "string-array", default: ["*"] },
  // Default: `[]` (pnpm.io settings/node-modules, current page).
  "public-hoist-pattern": { kind: "string-array", default: [] },
  // Default: `false` (pnpm.io settings).
  "shamefully-hoist": { kind: "boolean", default: false },
  // Default: `true` (pnpm.io settings/node-modules).
  "hoist-workspace-packages": { kind: "boolean", default: true },
  // Default: `auto` (pnpm.io settings/node-modules).
  "package-import-method": { kind: "string", default: "auto" },
  // Default: `project` (pnpm.io settings/node-modules); `global`
  // moves the virtual store to a central location.
  "virtual-store-type": { kind: "string", default: "project" },
  // Default: `false` (pnpm.io settings/node-modules; always false in
  // CI). Alias of `virtual-store-type: global`.
  "enable-global-virtual-store": { kind: "boolean", default: false },
};

/** Normalize a pnpm-workspace.yaml key to kebab-case: pnpm accepts
 *  both `virtual-store-dir` and `virtualStoreDir` spellings. */
function toKebabCase(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

/**
 * True when a YAML value equals the pnpm documented default for its
 * key. Comparison is exact: a path spelled differently (e.g.
 * `./node_modules/.pnpm`) is not proven equal to the default and
 * fails closed. String arrays compare as sets (order does not change
 * hoisting); a wrong-typed value is never the default.
 */
function isDefaultLayoutValue(
  spec: { kind: LayoutKeyKind; default: string | boolean | string[] },
  value: unknown,
): boolean {
  if (spec.kind === "string") {
    return typeof value === "string" && value === spec.default;
  }
  if (spec.kind === "boolean") {
    return typeof value === "boolean" && value === spec.default;
  }
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
    return false;
  }
  const expected = [...(spec.default as string[])].sort();
  const actual = [...(value as string[])].sort();
  return (
    expected.length === actual.length &&
    expected.every((v, i) => v === actual[i])
  );
}

export interface DiscoverNodeWorkspaceOptions {
  platform?: Platform;
}

interface PackageJsonEntry {
  dir: string;
  manifestPath: string;
  name?: string;
  /** npm workspaces globs, when the field is present and well-formed. */
  workspaces?: string[];
}

interface PnpmWorkspaceEntry {
  dir: string;
  yamlPath: string;
  /** `packages` globs; [] when the key is absent (root-only workspace). */
  packages: string[];
  sharedWorkspaceLockfile?: boolean;
  pythonEnabled: boolean;
  /** Layout-affecting keys found in the yaml (kebab-case key, raw
   *  value, default flag). Unknowns for these are surfaced only for
   *  the primary workspace root (see discoverNodeWorkspace). */
  layoutKeys: PnpmLayoutKey[];
  /** Keys in the yaml that are neither structural (packages /
   *  sharedWorkspaceLockfile / python) nor known layout keys. */
  unknownKeys: string[];
}

function parsePackageJson(
  text: string,
  manifestPath: string,
  unknown: DiscoveryUnknown[],
): PackageJsonEntry | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    unknown.push(
      discoveryUnknown(
        "discovery.unparseable-package-json",
        `package.json "${manifestPath}" is not valid JSON`,
      ),
    );
    return undefined;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    unknown.push(
      discoveryUnknown(
        "discovery.unparseable-package-json",
        `package.json "${manifestPath}" does not contain a JSON object`,
      ),
    );
    return undefined;
  }
  const record = data as Record<string, unknown>;
  const entry: PackageJsonEntry = {
    dir: path.dirname(manifestPath),
    manifestPath,
  };
  if (typeof record.name === "string" && record.name !== "") {
    entry.name = record.name;
  }
  if (record.workspaces !== undefined) {
    const raw = record.workspaces;
    let patterns: unknown;
    if (Array.isArray(raw)) {
      patterns = raw;
    } else if (
      typeof raw === "object" &&
      raw !== null &&
      !Array.isArray(raw)
    ) {
      patterns = (raw as Record<string, unknown>).packages;
    } else {
      patterns = undefined;
    }
    if (
      !Array.isArray(patterns) ||
      !patterns.every((p) => typeof p === "string")
    ) {
      unknown.push(
        discoveryUnknown(
          "discovery.unparseable-workspaces",
          `package.json "${manifestPath}" has a "workspaces" field that is neither a string array nor { "packages": string[] }`,
        ),
      );
    } else {
      entry.workspaces = [...(patterns as string[])];
      for (const pattern of entry.workspaces) {
        const unsupported = unsupportedGlobReason(pattern);
        if (unsupported !== undefined) {
          unknown.push(
            discoveryUnknown(
              "discovery.unsupported-workspace-glob",
              unsupported,
            ),
          );
        }
      }
    }
  }
  return entry;
}

function parsePnpmWorkspaceYaml(
  text: string,
  yamlPath: string,
  unknown: DiscoveryUnknown[],
): PnpmWorkspaceEntry | undefined {
  let data: unknown;
  try {
    data = parseYaml(text);
  } catch {
    unknown.push(
      discoveryUnknown(
        "discovery.unparseable-pnpm-workspace-yaml",
        `pnpm-workspace.yaml "${yamlPath}" is not valid YAML`,
      ),
    );
    return undefined;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    unknown.push(
      discoveryUnknown(
        "discovery.unparseable-pnpm-workspace-yaml",
        `pnpm-workspace.yaml "${yamlPath}" does not contain a YAML mapping`,
      ),
    );
    return undefined;
  }
  const record = data as Record<string, unknown>;
  const entry: PnpmWorkspaceEntry = {
    dir: path.dirname(yamlPath),
    yamlPath,
    packages: [],
    pythonEnabled: false,
    layoutKeys: [],
    unknownKeys: [],
  };
  if (record.packages !== undefined) {
    if (
      !Array.isArray(record.packages) ||
      !record.packages.every((p) => typeof p === "string")
    ) {
      unknown.push(
        discoveryUnknown(
          "discovery.unparseable-pnpm-workspace-yaml",
          `pnpm-workspace.yaml "${yamlPath}" has a "packages" field that is not a string array`,
        ),
      );
      return undefined;
    }
    entry.packages = [...(record.packages as string[])];
    for (const pattern of entry.packages) {
      const unsupported = unsupportedGlobReason(pattern);
      if (unsupported !== undefined) {
        unknown.push(
          discoveryUnknown(
            "discovery.unsupported-workspace-glob",
            unsupported,
          ),
        );
      }
    }
  }
  if (record.sharedWorkspaceLockfile !== undefined) {
    if (typeof record.sharedWorkspaceLockfile !== "boolean") {
      unknown.push(
        discoveryUnknown(
          "discovery.unparseable-pnpm-workspace-yaml",
          `pnpm-workspace.yaml "${yamlPath}" has a non-boolean "sharedWorkspaceLockfile"`,
        ),
      );
      return undefined;
    }
    entry.sharedWorkspaceLockfile = record.sharedWorkspaceLockfile;
  }
  if (record.python !== undefined) {
    if (
      typeof record.python === "object" &&
      record.python !== null &&
      !Array.isArray(record.python)
    ) {
      const enabled = (record.python as Record<string, unknown>).enabled;
      if (enabled === true) entry.pythonEnabled = true;
      else if (enabled !== undefined && typeof enabled !== "boolean") {
        unknown.push(
          discoveryUnknown(
            "discovery.unparseable-pnpm-workspace-yaml",
            `pnpm-workspace.yaml "${yamlPath}" has a non-boolean "python.enabled"`,
          ),
        );
      }
    } else {
      unknown.push(
        discoveryUnknown(
          "discovery.unparseable-pnpm-workspace-yaml",
          `pnpm-workspace.yaml "${yamlPath}" has a "python" field that is not a mapping`,
        ),
      );
    }
  }
  // Install-layout keys (P1-1): every other key in the yaml is either
  // a known layout key (recorded with its default flag) or an
  // unrecognized key (recorded for fail-closed handling). Nothing is
  // silently dropped. Unknowns for these are surfaced by
  // discoverNodeWorkspace only for the primary workspace root, so a
  // farther yaml cannot poison an unrelated workspace.
  const structuralKeys = new Set([
    "packages",
    "sharedWorkspaceLockfile",
    "python",
  ]);
  for (const [rawKey, value] of Object.entries(record)) {
    if (structuralKeys.has(rawKey)) continue;
    const key = toKebabCase(rawKey);
    const spec = PNPM_LAYOUT_KEY_DEFAULTS[key];
    if (spec === undefined) {
      entry.unknownKeys.push(rawKey);
      continue;
    }
    entry.layoutKeys.push({
      key,
      value,
      isDefault: isDefaultLayoutValue(spec, value),
    });
  }
  return entry;
}

function sameGlobSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((pattern, i) => pattern === sortedB[i]);
}

function matchMember(
  relPosixDir: string,
  patterns: string[],
): boolean | undefined {
  // Any unsupported pattern makes the whole declaration's membership
  // unprovable: an unevaluated pattern may exclude (negation) or
  // include the package, so a match on a supported pattern alone does
  // not prove membership. Unsupported patterns were already reported
  // at parse time.
  let matched = false;
  for (const pattern of patterns) {
    if (unsupportedGlobReason(pattern) !== undefined) {
      return undefined;
    }
    if (matchWorkspacePattern(relPosixDir, pattern)) matched = true;
  }
  return matched;
}

export function discoverNodeWorkspace(
  cwd: string,
  options?: DiscoverNodeWorkspaceOptions,
): NodeWorkspaceDiscovery {
  const platform = options?.platform ?? (process.platform as Platform);
  const unknown: DiscoveryUnknown[] = [];
  const reasons: DiscoveryReason[] = [];
  const evidencePaths: string[] = [];
  const assumptions: string[] = [];
  const result: NodeWorkspaceDiscovery = {
    cwd,
    workspaceDeclarationConflict: false,
    members: [],
    pnpmPythonIntegration: false,
    pythonIntegrationEvidence: [],
    pnpmLayoutKeys: [],
    pnpmUnknownWorkspaceKeys: [],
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

    // --- Walk the ancestor chain collecting markers. ---
    const packageEntries: PackageJsonEntry[] = [];
    const pnpmEntries: PnpmWorkspaceEntry[] = [];
    for (const dir of chain) {
      const manifestPath = path.join(dir, "package.json");
      const manifestKind = markerKind(manifestPath);
      if (manifestKind === "symlink") {
        unknown.push(
          discoveryUnknown(
            "discovery.symlink-marker",
            `package.json "${manifestPath}" is a symlink and is not followed`,
          ),
        );
      } else if (manifestKind === "file") {
        const text = readRegularFile(manifestPath);
        if (text === undefined) {
          unknown.push(
            discoveryUnknown(
              "discovery.unreadable-package-json",
              `package.json "${manifestPath}" cannot be read`,
            ),
          );
        } else {
          const entry = parsePackageJson(text, manifestPath, unknown);
          if (entry !== undefined) {
            packageEntries.push(entry);
            evidencePaths.push(manifestPath);
          }
        }
      }
      const yamlPath = path.join(dir, "pnpm-workspace.yaml");
      const yamlKind = markerKind(yamlPath);
      if (yamlKind === "symlink") {
        unknown.push(
          discoveryUnknown(
            "discovery.symlink-marker",
            `pnpm-workspace.yaml "${yamlPath}" is a symlink and is not followed`,
          ),
        );
      } else if (yamlKind === "file") {
        const text = readRegularFile(yamlPath);
        if (text === undefined) {
          unknown.push(
            discoveryUnknown(
              "discovery.unreadable-pnpm-workspace-yaml",
              `pnpm-workspace.yaml "${yamlPath}" cannot be read`,
            ),
          );
        } else {
          const entry = parsePnpmWorkspaceYaml(text, yamlPath, unknown);
          if (entry !== undefined) {
            pnpmEntries.push(entry);
            evidencePaths.push(yamlPath);
          }
        }
      }
    }

    const packageEntry = packageEntries[0];
    if (packageEntry !== undefined) {
      result.packageRoot = packageEntry.dir;
      result.packageManifestPath = packageEntry.manifestPath;
      if (packageEntry.name !== undefined) {
        result.packageName = packageEntry.name;
      }
      reasons.push({
        ruleId: "discovery.node-package-found",
        message: `nearest package.json is "${packageEntry.dir}"`,
        evidencePaths: [packageEntry.manifestPath],
      });
    }

    // Workspace declarations at or above the package root (or the whole
    // chain when there is no package.json). Declarations deeper than the
    // package root cannot be the package's workspace and are ignored.
    const packageDepth =
      packageEntry !== undefined ? chain.indexOf(packageEntry.dir) : 0;
    const npmDeclarations = packageEntries.filter(
      (e) => e.workspaces !== undefined && chain.indexOf(e.dir) >= packageDepth,
    );
    const pnpmDeclarations = pnpmEntries.filter(
      (e) => chain.indexOf(e.dir) >= packageDepth,
    );
    const declarationDirs = [
      ...new Set([
        ...npmDeclarations.map((e) => e.dir),
        ...pnpmDeclarations.map((e) => e.dir),
      ]),
    ].sort((a, b) => chain.indexOf(a) - chain.indexOf(b));
    const primaryRoot = declarationDirs[0];

    if (primaryRoot !== undefined) {
      result.workspaceRoot = primaryRoot;
      const npmAtRoot = npmDeclarations.find((e) => e.dir === primaryRoot);
      const pnpmAtRoot = pnpmDeclarations.find((e) => e.dir === primaryRoot);
      if (npmAtRoot?.workspaces !== undefined) {
        result.npmWorkspacePatterns = [...npmAtRoot.workspaces];
      }
      if (pnpmAtRoot !== undefined) {
        result.pnpmWorkspacePatterns = [...pnpmAtRoot.packages];
        result.pnpmWorkspaceYamlPath = pnpmAtRoot.yamlPath;
        result.sharedWorkspaceLockfile =
          pnpmAtRoot.sharedWorkspaceLockfile ?? true;
        if (pnpmAtRoot.sharedWorkspaceLockfile === false) {
          unknown.push(
            discoveryUnknown(
              "discovery.pnpm-shared-lockfile-disabled",
              `pnpm-workspace.yaml "${pnpmAtRoot.yamlPath}" sets sharedWorkspaceLockfile: false, which is outside the MVP scope`,
            ),
          );
        }
        // Install-layout keys (P1-1, PROJECT_BOOK.md §6.2/§6.4): a
        // non-default layout value, or an unrecognized key that could
        // affect the install layout, fails closed — exactly like
        // sharedWorkspaceLockfile: false. The values are also exposed
        // on the result so the resolver can name the offending key.
        result.pnpmLayoutKeys = [...pnpmAtRoot.layoutKeys];
        result.pnpmUnknownWorkspaceKeys = [...pnpmAtRoot.unknownKeys];
        for (const layoutKey of pnpmAtRoot.layoutKeys) {
          if (layoutKey.isDefault) continue;
          unknown.push(
            discoveryUnknown(
              "discovery.pnpm-non-default-install-layout",
              `pnpm-workspace.yaml "${pnpmAtRoot.yamlPath}" sets "${layoutKey.key}" to a non-default value (${JSON.stringify(layoutKey.value)}), which changes the install layout (PROJECT_BOOK.md §6.2: unknown install layout configuration → UNKNOWN)`,
            ),
          );
        }
        for (const key of pnpmAtRoot.unknownKeys) {
          unknown.push(
            discoveryUnknown(
              "discovery.pnpm-unknown-workspace-key",
              `pnpm-workspace.yaml "${pnpmAtRoot.yamlPath}" sets unrecognized key "${key}", which could affect the install layout (PROJECT_BOOK.md §6.4: unknown configuration key affecting install layout → UNKNOWN)`,
            ),
          );
        }
      }
      if (
        result.npmWorkspacePatterns !== undefined &&
        result.pnpmWorkspacePatterns !== undefined &&
        !sameGlobSet(result.npmWorkspacePatterns, result.pnpmWorkspacePatterns)
      ) {
        result.workspaceDeclarationConflict = true;
        reasons.push({
          ruleId: "discovery.workspace-declaration-conflict",
          message:
            `workspace root "${primaryRoot}" declares different member globs in ` +
            `package.json#workspaces and pnpm-workspace.yaml; npm uses the former, pnpm the latter`,
          evidencePaths: [
            ...(npmAtRoot !== undefined ? [npmAtRoot.manifestPath] : []),
            ...(pnpmAtRoot !== undefined ? [pnpmAtRoot.yamlPath] : []),
          ],
        });
      }
      reasons.push({
        ruleId: "discovery.node-workspace-found",
        message: `nearest workspace root is "${primaryRoot}"`,
        evidencePaths: [
          ...(npmAtRoot !== undefined ? [npmAtRoot.manifestPath] : []),
          ...(pnpmAtRoot !== undefined ? [pnpmAtRoot.yamlPath] : []),
        ],
      });

      // Per-manager membership of the cwd package.
      if (packageEntry !== undefined) {
        const rel = relativePosix(primaryRoot, packageEntry.dir);
        if (packageEntry.dir === primaryRoot) {
          if (result.npmWorkspacePatterns !== undefined) {
            result.npmMember = true;
          }
          if (result.pnpmWorkspacePatterns !== undefined) {
            result.pnpmMember = true;
          }
        } else {
          if (result.npmWorkspacePatterns !== undefined) {
            result.npmMember = matchMember(
              rel,
              result.npmWorkspacePatterns,
            );
          }
          if (result.pnpmWorkspacePatterns !== undefined) {
            result.pnpmMember = matchMember(
              rel,
              result.pnpmWorkspacePatterns,
            );
          }
        }
        const decided = [result.npmMember, result.pnpmMember].filter(
          (m): m is boolean => m !== undefined,
        );
        if (decided.includes(true)) {
          result.isWorkspaceMember = true;
        } else if (decided.length > 0 && decided.every((m) => m === false)) {
          result.isWorkspaceMember = false;
        }
        // Competing farther workspace roots that also claim the package.
        for (const fartherDir of declarationDirs.slice(1)) {
          const fartherNpm = npmDeclarations.find(
            (e) => e.dir === fartherDir,
          );
          const fartherPnpm = pnpmDeclarations.find(
            (e) => e.dir === fartherDir,
          );
          const fartherPatterns = [
            ...(fartherNpm?.workspaces ?? []),
            ...(fartherPnpm?.packages ?? []),
          ];
          const fartherRel = relativePosix(fartherDir, packageEntry.dir);
          for (const pattern of fartherPatterns) {
            if (unsupportedGlobReason(pattern) !== undefined) continue;
            if (matchWorkspacePattern(fartherRel, pattern)) {
              unknown.push(
                discoveryUnknown(
                  "discovery.competing-workspace-roots",
                  `package "${packageEntry.dir}" matches workspace members of both "${primaryRoot}" and "${fartherDir}"`,
                ),
              );
              break;
            }
          }
        }
      } else {
        // Inside a workspace but not inside any package: the install
        // cannot be attributed to a package.
        unknown.push(
          discoveryUnknown(
            "discovery.cwd-inside-workspace-no-package",
            `cwd "${canonical.path}" is inside workspace "${primaryRoot}" but no package.json was found on the ancestor chain`,
          ),
        );
      }

      // Bounded member listing (one level per glob, no recursion).
      const allPatterns = [
        ...new Set([
          ...(result.npmWorkspacePatterns ?? []),
          ...(result.pnpmWorkspacePatterns ?? []),
        ]),
      ];
      const listing = listWorkspaceMembers({
        workspaceRoot: primaryRoot,
        patterns: allPatterns,
        markerPath: (dir) => path.join(dir, "package.json"),
      });
      unknown.push(...listing.unknown);
      const memberNames = new Map<string, string | undefined>();
      for (const dir of listing.members) {
        const manifestPath = path.join(dir, "package.json");
        const text = readRegularFile(manifestPath);
        let name: string | undefined;
        if (text !== undefined) {
          try {
            const data = JSON.parse(text) as unknown;
            if (
              typeof data === "object" &&
              data !== null &&
              !Array.isArray(data) &&
              typeof (data as Record<string, unknown>).name === "string"
            ) {
              name = (data as Record<string, unknown>).name as string;
            }
          } catch {
            name = undefined;
          }
        }
        memberNames.set(dir, name);
      }
      // The root package itself is addressable as a workspace member
      // (e.g. `pnpm --filter <root-name>`), so include it whenever the
      // workspace root has a package.json — regardless of which member
      // the cwd is in.
      const rootPackage = packageEntries.find(
        (e) => e.dir === primaryRoot,
      );
      if (rootPackage !== undefined) {
        memberNames.set(primaryRoot, rootPackage.name);
      }
      result.members = [...memberNames.entries()]
        .map(([dir, name]) =>
          name === undefined ? { dir } : { dir, name },
        )
        .sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0));

      // pnpm Python integration: out of MVP scope, must be UNKNOWN.
      // The scan covers every glob-matched directory, not just the
      // package.json members — a Python member carries pyproject.toml
      // instead of package.json.
      if (pnpmAtRoot !== undefined) {
        const integration = scanPnpmPythonIntegration({
          workspaceRoot: primaryRoot,
          packageRoot: result.packageRoot,
          memberDirs: listing.candidateDirs,
        });
        const detected =
          integration.detected || pnpmAtRoot.pythonEnabled;
        if (detected) {
          result.pnpmPythonIntegration = true;
          result.pythonIntegrationEvidence = [
            ...integration.evidencePaths,
            ...(pnpmAtRoot.pythonEnabled ? [pnpmAtRoot.yamlPath] : []),
          ];
          unknown.push(
            discoveryUnknown(
              "discovery.pnpm-python-integration",
              `pnpm Python project integration detected in workspace "${primaryRoot}" (PROJECT_BOOK.md §5.2: out of MVP scope)`,
            ),
          );
        }
      }
    } else if (packageEntry !== undefined) {
      result.isWorkspaceMember = false;
    }

    // --- Lockfiles: workspace root wins, else the package root. ---
    const lockBase = result.workspaceRoot ?? result.packageRoot;
    if (lockBase !== undefined) {
      const pnpmLock = path.join(lockBase, "pnpm-lock.yaml");
      if (markerKind(pnpmLock) === "file") {
        result.pnpmLockfilePath = pnpmLock;
        evidencePaths.push(pnpmLock);
      }
      const shrinkwrap = path.join(lockBase, "npm-shrinkwrap.json");
      const packageLock = path.join(lockBase, "package-lock.json");
      if (markerKind(shrinkwrap) === "file") {
        result.npmLockfilePath = shrinkwrap;
        evidencePaths.push(shrinkwrap);
      } else if (markerKind(packageLock) === "file") {
        result.npmLockfilePath = packageLock;
        evidencePaths.push(packageLock);
      }
    }

    return result;
  } catch (error) {
    unknown.push(
      discoveryUnknown(
        "discovery.internal-error",
        `node workspace discovery failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
    return result;
  }
}
