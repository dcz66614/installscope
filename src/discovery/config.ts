// P044-T004: whitelisted path-related configuration reading.
//
// PROJECT_BOOK.md §10.3 / §14: only path-related configuration keys are
// ever read. Auth tokens, passwords, registry credentials, `.env` files,
// SSH keys and the full PATH are NEVER read, retained or returned.
//
// - `.npmrc`: only `prefix` and `globalconfig` are kept. Every other
//   key — including `//registry/:_authToken`, `password`, `certfile`
//   and friends — has its value discarded during parsing, before it can
//   be stored anywhere. Values may expand `${VAR}` references, but only
//   against variables from the caller's (already whitelisted) environment
//   snapshot; an unresolvable reference makes the key UNKNOWN, never a
//   guessed value.
// - pnpm global dirs: `PNPM_HOME` / `XDG_DATA_HOME` / home-derived
//   defaults (pnpm docs: `globalDir` / `globalBinDir`), plus an
//   explicitly provided global `config.yaml` (keys `global-dir` /
//   `global-bin-dir`, kebab or camelCase). pnpm reads no path settings
//   from `.npmrc`, so none are taken from there. P044-FIX-R1: the
//   derived bin directory branches on the pnpm major version —
//   pnpm 11+ appends `bin`, pnpm 10 and earlier do not (pnpm 11.0
//   release notes) — so a missing or unsupported `--manager-version`
//   makes a derived bin directory UNKNOWN; an explicit config-file
//   `globalBinDir` wins regardless of version.
// - uv: only the whitelisted environment snapshot is consulted
//   (`UV_PROJECT_ENVIRONMENT` is resolved by pythonProject.ts, which
//   knows the project root; everything else is resolved here).
//   Platform defaults for the tool dirs are only claimed where they can
//   be derived from whitelisted variables: Linux/macOS fall back to
//   `$XDG_DATA_HOME/uv/tools` or `$HOME/.local/share/uv/tools` and
//   `$HOME/.local/bin`; on Windows the defaults need `%LOCALAPPDATA%`,
//   which is NOT whitelisted, so an explicit `UV_TOOL_DIR` /
//   `UV_TOOL_BIN_DIR` is required there and anything else is UNKNOWN.
//
// No function here reads `process.env`, the real home directory, or any
// file the caller did not point at (explicit config files, the cwd
// ancestor chain, or the home directory named in the snapshot).

import { existsSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import {
  isWhitelistedEnvironmentKey,
  type Platform,
} from "../domain/types.js";
import {
  pnpmGlobalBinDirLeaf,
  pnpmGlobalStoreRootLeaf,
  resolveVersionProfile,
} from "../domain/versionProfiles.js";
import {
  ancestorChain,
  discoveryUnknown,
  readRegularFile,
  type DiscoveryUnknown,
} from "./common.js";

export type EnvironmentSnapshot = Record<string, string>;

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Resolve a path value: absolute values pass through; relative values
 *  resolve against `base` and record the assumption. Without a base a
 *  relative value is unprovable and yields UNKNOWN. */
function resolvePathValue(
  value: string,
  base: string | undefined,
  what: string,
  unknown: DiscoveryUnknown[],
  assumptions: string[],
): string | undefined {
  if (value === "") return undefined;
  if (path.isAbsolute(value)) return path.normalize(value);
  if (base === undefined) {
    unknown.push(
      discoveryUnknown(
        "discovery.relative-path-unresolvable",
        `relative ${what} "${value}" cannot be resolved without a base directory`,
      ),
    );
    return undefined;
  }
  assumptions.push(
    `relative ${what} "${value}" resolved against "${base}"`,
  );
  return path.resolve(base, value);
}

/** Home directory from the snapshot: `USERPROFILE` on Windows,
 *  `HOME` elsewhere. Undefined when the snapshot carries neither. */
export function homeFromSnapshot(
  environment: EnvironmentSnapshot,
  platform: Platform,
): string | undefined {
  const key = platform === "win32" ? "USERPROFILE" : "HOME";
  const value = environment[key];
  return value !== undefined && value !== "" ? value : undefined;
}

// ---------------------------------------------------------------------------
// .npmrc
// ---------------------------------------------------------------------------

/** The only `.npmrc` keys InstallScope ever reads. Everything else —
 *  registry URLs, auth tokens, passwords, certificates — is discarded
 *  during parsing and never retained. */
export const NPMRC_WHITELISTED_KEYS = ["prefix", "globalconfig"] as const;

export interface NpmrcReadResult {
  /** npm global prefix, when a readable `.npmrc` states one. */
  prefix?: string;
  /** Path of the global npmrc file, when a readable `.npmrc` states one. */
  globalconfig?: string;
  prefixSource?: string;
  globalconfigSource?: string;
  /** `.npmrc` files actually read, nearest first. */
  sources: string[];
  unknown: DiscoveryUnknown[];
  assumptions: string[];
}

interface ParsedNpmrc {
  values: Partial<Record<(typeof NPMRC_WHITELISTED_KEYS)[number], string>>;
  unresolved: DiscoveryUnknown[];
}

/**
 * Parse one `.npmrc` text. Only whitelisted keys are retained; all other
 * values are dropped on the spot. `${VAR}` references expand only
 * against whitelisted snapshot variables; any other reference makes that
 * key unresolved (UNKNOWN), never a partially-expanded guess.
 */
export function parseNpmrcText(
  text: string,
  sourcePath: string,
  environment: EnvironmentSnapshot,
): ParsedNpmrc {
  const values: ParsedNpmrc["values"] = {};
  const unresolved: DiscoveryUnknown[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) {
      continue;
    }
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    if (
      !(NPMRC_WHITELISTED_KEYS as readonly string[]).includes(key)
    ) {
      continue; // Not whitelisted: value discarded, never retained.
    }
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    let unresolvable: string | undefined;
    const expanded = value.replace(
      /\$\{([A-Za-z0-9_]+)\}/g,
      (_match, name: string) => {
        if (
          isWhitelistedEnvironmentKey(name) &&
          environment[name] !== undefined
        ) {
          return environment[name];
        }
        unresolvable = name;
        return "";
      },
    );
    if (unresolvable !== undefined) {
      unresolved.push(
        discoveryUnknown(
          "discovery.npmrc-unresolved-env-var",
          `.npmrc "${sourcePath}" key "${key}" references environment variable "${unresolvable}", which is not in the whitelisted environment snapshot`,
        ),
      );
      continue;
    }
    values[key as (typeof NPMRC_WHITELISTED_KEYS)[number]] = expanded;
  }
  return { values, unresolved };
}

/**
 * Read the `.npmrc` chain for a cwd, npm-style precedence (nearest
 * wins): explicitly provided config files first, then one `.npmrc` per
 * ancestor directory from the cwd upward, then the user `~/.npmrc`
 * (home taken from the snapshot, never probed from the real
 * environment). A `globalconfig` value that names an existing file is
 * read once more at the lowest precedence (one level, no chaining).
 *
 * Only `prefix` / `globalconfig` are ever returned; the function never
 * reads `.env` files, SSH keys, credentials or the full PATH.
 */
export function readNpmrcChain(options: {
  cwd: string;
  platform: Platform;
  environment?: EnvironmentSnapshot;
  explicitConfigFiles?: string[];
}): NpmrcReadResult {
  const environment = options.environment ?? {};
  const unknown: DiscoveryUnknown[] = [];
  const assumptions: string[] = [];
  const sources: string[] = [];
  const result: NpmrcReadResult = {
    sources,
    unknown,
    assumptions,
  };

  const candidates: string[] = [];
  for (const file of options.explicitConfigFiles ?? []) {
    candidates.push(file);
  }
  for (const dir of ancestorChain(options.cwd)) {
    candidates.push(path.join(dir, ".npmrc"));
  }
  const home = homeFromSnapshot(environment, options.platform);
  if (home !== undefined) {
    candidates.push(path.join(home, ".npmrc"));
  }

  // First value per key wins (candidates are in precedence order).
  const seen = new Set<string>();
  const found: Array<{
    values: ParsedNpmrc["values"];
    source: string;
  }> = [];
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    const text = readRegularFile(candidate);
    if (text === undefined) continue;
    sources.push(candidate);
    const parsed = parseNpmrcText(text, candidate, environment);
    unknown.push(...parsed.unresolved);
    found.push({ values: parsed.values, source: candidate });
  }

  const take = (
    key: (typeof NPMRC_WHITELISTED_KEYS)[number],
  ): { value: string; source: string } | undefined => {
    for (const entry of found) {
      const value = entry.values[key];
      if (value !== undefined && value !== "") {
        return { value, source: entry.source };
      }
    }
    return undefined;
  };

  const prefix = take("prefix");
  if (prefix !== undefined) {
    const resolved = resolvePathValue(
      prefix.value,
      path.dirname(prefix.source),
      "npm prefix",
      unknown,
      assumptions,
    );
    if (resolved !== undefined) {
      result.prefix = resolved;
      result.prefixSource = prefix.source;
    }
  }
  const globalconfig = take("globalconfig");
  if (globalconfig !== undefined) {
    const resolved = resolvePathValue(
      globalconfig.value,
      path.dirname(globalconfig.source),
      "npm globalconfig",
      unknown,
      assumptions,
    );
    if (resolved !== undefined) {
      result.globalconfig = resolved;
      result.globalconfigSource = globalconfig.source;
      // One extra level: read the global npmrc itself, lowest
      // precedence, only to fill keys still missing.
      if (!sources.includes(resolved) && existsSync(resolved)) {
        const text = readRegularFile(resolved);
        if (text !== undefined) {
          sources.push(resolved);
          const parsed = parseNpmrcText(text, resolved, environment);
          unknown.push(...parsed.unresolved);
          if (result.prefix === undefined) {
            const fallback = parsed.values.prefix;
            if (fallback !== undefined && fallback !== "") {
              const fallbackResolved = resolvePathValue(
                fallback,
                path.dirname(resolved),
                "npm prefix",
                unknown,
                assumptions,
              );
              if (fallbackResolved !== undefined) {
                result.prefix = fallbackResolved;
                result.prefixSource = resolved;
              }
            }
          }
        }
      }
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// pnpm global directories
// ---------------------------------------------------------------------------

export interface PnpmGlobalDirs {
  /** Directory holding globally installed pnpm packages. */
  globalDir?: string;
  /** Directory holding globally installed executables. */
  globalBinDir?: string;
  /** Directory holding the globally installed packages (the package
   *  store root): `globalDir/5` for pnpm 9/10, and `globalDir/v11`
   *  for pnpm 11+, which stores each global install in its own
   *  `{hash}` subdirectory under `v11` (pnpm docs, "Global packages"
   *  and the `globalDir` setting). FIX-R2 (GPT R2 P1-R2-01): the
   *  FIX-R1 bin-dir rule modelled only where the executables live,
   *  not where the packages live. FIX-R3 (GPT R3 P1-R3-01): the ≤10
   *  branch was wrong — pnpm 9/10 use `globalDir/5`, not the global
   *  directory itself (pnpm 12.8 release notes). Undefined when
   *  the version cannot be determined (missing or unsupported) —
   *  the store root is version-dependent, so it is withheld exactly
   *  like the bin dir, and the resolver returns UNKNOWN. */
  globalStoreRoot?: string;
  source:
    | "config-file"
    | "pnpm-home"
    | "xdg-data-home"
    | "home-default"
    | "unknown";
  /** Config files actually read. */
  sources: string[];
  unknown: DiscoveryUnknown[];
  assumptions: string[];
}

type PnpmConfigFileRead =
  | { status: "missing" }
  | { status: "unparseable" }
  | {
      status: "ok";
      values: Partial<Record<"globalDir" | "globalBinDir", string>>;
    };

function readPnpmConfigFile(filePath: string): PnpmConfigFileRead {
  const text = readRegularFile(filePath);
  if (text === undefined) return { status: "missing" };
  let parsed: unknown;
  try {
    parsed = parseYaml(text);
  } catch {
    return { status: "unparseable" };
  }
  if (typeof parsed !== "object" || parsed === null) {
    return { status: "ok", values: {} };
  }
  const record = parsed as Record<string, unknown>;
  const values: Partial<Record<"globalDir" | "globalBinDir", string>> = {};
  const pick = (
    target: "globalDir" | "globalBinDir",
    keys: string[],
  ): void => {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "string" && value !== "") {
        values[target] = value;
        return;
      }
    }
  };
  pick("globalDir", ["global-dir", "globalDir"]);
  pick("globalBinDir", ["global-bin-dir", "globalBinDir"]);
  return { status: "ok", values };
}

/**
 * Resolve pnpm's global package / bin directories, in pnpm's own
 * precedence (pnpm settings docs for `globalDir` / `globalBinDir`):
 * an explicitly provided global `config.yaml` wins, then
 * `$PNPM_HOME/global` + the version-dependent bin directory, then
 * `$XDG_DATA_HOME/pnpm/global` + the version-dependent bin
 * directory, then the home-derived platform default
 * (`~/.local/share/pnpm/global` and `~/.local/share/pnpm[/bin]` on
 * Linux, `~/Library/pnpm/global` and `~/Library/pnpm[/bin]` on
 * macOS, `%USERPROFILE%\\AppData\\Local\\pnpm` on Windows). Without
 * a home directory in the snapshot the default cannot be derived
 * and the result is UNKNOWN.
 *
 * P044-FIX-R1 (P1-R1-02): the derived bin directory branches on the
 * pnpm major version (pnpm 11.0 release notes): pnpm 11+ puts
 * globally installed binaries in a `bin` subdirectory of PNPM_HOME,
 * pnpm 10 and earlier keep them directly under PNPM_HOME. So the
 * bin directory is only derived when `managerVersion` resolves to
 * a supported profile; a missing or unsupported version leaves
 * `globalBinDir` undefined (and records the unknown) unless a
 * config file set it explicitly, in which case the explicit value
 * wins regardless of version.
 *
 * P044-FIX-R2 (P1-R2-01): the global package STORE ROOT branches on
 * the pnpm major version too, and the FIX-R1 docstring above was
 * wrong to say the package directory "does not branch on version":
 * pnpm 11+ stores each global install in its own isolated directory
 * under a `v11` subdirectory of the global directory
 * (`{pnpmHomeDir}/global/v11/{hash}/`, pnpm docs "Global packages"
 * and the `globalDir` setting), while pnpm 9/10 install global
 * packages under a `5` subdirectory of the global directory
 * (`{pnpmHomeDir}/global/5/`, pnpm 12.8 release notes — FIX-R3,
 * GPT R3 P1-R3-01, correcting FIX-R2's "directly under the global
 * directory" claim). The store
 * root is therefore derived from the resolved global directory plus
 * the version (see `pnpmGlobalStoreRootLeaf`), and is withheld —
 * like the bin directory — when no supported version is given. The
 * per-install `{hash}` instance directory inside `v11` is NOT
 * modelled here (the hash is derived by pnpm from the installed
 * package set); the resolver reports the store root as the target
 * and the instance as UNKNOWN. The `globalDir` value itself (the
 * parent directory) is still version-independent and is derived
 * even when the version is missing.
 *
 * The global `config.yaml` is only read when the caller names it
 * explicitly (via `explicitConfigFiles`); its location is not probed.
 */
export function resolvePnpmGlobalDirs(
  environment: EnvironmentSnapshot,
  platform: Platform,
  options?: {
    cwd?: string;
    explicitConfigFiles?: string[];
    managerVersion?: string;
  },
): PnpmGlobalDirs {
  const unknown: DiscoveryUnknown[] = [];
  const assumptions: string[] = [];
  const sources: string[] = [];
  const result: PnpmGlobalDirs = {
    source: "unknown",
    sources,
    unknown,
    assumptions,
  };

  for (const file of options?.explicitConfigFiles ?? []) {
    const read = readPnpmConfigFile(file);
    if (read.status === "missing") continue;
    sources.push(file);
    if (read.status === "unparseable") {
      unknown.push(
        discoveryUnknown(
          "discovery.unparseable-pnpm-config",
          `pnpm global config "${file}" is not valid YAML`,
        ),
      );
      continue;
    }
    const parsed = read.values;
    if (parsed.globalDir !== undefined) {
      const resolved = resolvePathValue(
        parsed.globalDir,
        path.dirname(file),
        "pnpm globalDir",
        unknown,
        assumptions,
      );
      if (resolved !== undefined) result.globalDir = resolved;
    }
    if (parsed.globalBinDir !== undefined) {
      const resolved = resolvePathValue(
        parsed.globalBinDir,
        path.dirname(file),
        "pnpm globalBinDir",
        unknown,
        assumptions,
      );
      if (resolved !== undefined) result.globalBinDir = resolved;
    }
    if (result.globalDir !== undefined || result.globalBinDir !== undefined) {
      result.source = "config-file";
    }
  }

  // (Both directories may already come from the config file — the
  // early return for that case is below, after the version is
  // resolved, because the store root still needs it. `source` was
  // already set to "config-file" by the loop above.)

  // The bin directory AND the package store root branch on the pnpm
  // major version (FIX-R1 bin dir, FIX-R2 store root), so the version
  // matters whenever either has to be derived — and the store root
  // always has to be derived (no config key names it), so the profile
  // is resolved unconditionally here, before the early return. A
  // missing version cannot prove which layout applies; an unsupported
  // version is unmodeled. Either way both version-dependent outputs
  // stay undefined (and the unknown is recorded) — but the global
  // package directory itself does NOT branch on version, so it is
  // still derived below; only the bin dir and the store root are
  // withheld.
  let pnpmMajor: number | undefined;
  {
    const profile = resolveVersionProfile("pnpm", options?.managerVersion);
    if (profile.status === "missing") {
      unknown.push(
        discoveryUnknown(
          "discovery.pnpm-version-missing",
          "pnpm global bin directory and global package store root cannot be determined: no --manager-version was given, and pnpm 11+ puts global executables in PNPM_HOME/bin and global packages under global/v11, while pnpm 9/10 keep executables directly under PNPM_HOME and packages under global/5",
        ),
      );
    } else if (profile.status === "unsupported") {
      unknown.push(
        discoveryUnknown(
          "discovery.pnpm-version-unsupported",
          `pnpm global bin directory and global package store root cannot be determined: ${profile.reason}`,
        ),
      );
    } else {
      pnpmMajor = profile.major;
    }
  }

  /** Bin directory under a PNPM_HOME base for the resolved major
   *  version: `<base>/bin` for pnpm 11+, `<base>` itself for
   *  pnpm 10 and earlier. Undefined when no supported version was
   *  given, so the bin directory stays underived (the caller still
   *  derives the version-independent global package directory). */
  const binDirFor = (pnpmHomeBase: string): string | undefined => {
    if (pnpmMajor === undefined) return undefined;
    const leaf = pnpmGlobalBinDirLeaf(pnpmMajor);
    return leaf === "" ? pnpmHomeBase : path.join(pnpmHomeBase, leaf);
  };

  /** Package store root under a global directory for the resolved
   *  major version: `<globalDir>/v11` for pnpm 11+ (each global
   *  install lives in its own `{hash}` subdirectory there),
   *  `<globalDir>/5` for pnpm 9/10. Undefined when no supported
   *  version was given, so the store root stays underived. FIX-R2
   *  (P1-R2-01); FIX-R3 (P1-R3-01) corrects the ≤10 branch from
   *  "the global directory itself" to `globalDir/5`. */
  const storeRootFor = (globalDir: string): string | undefined => {
    if (pnpmMajor === undefined) return undefined;
    const leaf = pnpmGlobalStoreRootLeaf(pnpmMajor);
    return leaf === "" ? globalDir : path.join(globalDir, leaf);
  };

  if (result.globalDir !== undefined && result.globalBinDir !== undefined) {
    result.globalStoreRoot = storeRootFor(result.globalDir);
    return result;
  }

  const finish = (
    globalDir: string | undefined,
    globalBinDir: string | undefined,
    source: PnpmGlobalDirs["source"],
  ): PnpmGlobalDirs => {
    if (globalDir !== undefined && result.globalDir === undefined) {
      result.globalDir = globalDir;
    }
    if (globalBinDir !== undefined && result.globalBinDir === undefined) {
      result.globalBinDir = globalBinDir;
    }
    if (result.globalDir !== undefined && result.globalStoreRoot === undefined) {
      result.globalStoreRoot = storeRootFor(result.globalDir);
    }
    if (result.source === "unknown") result.source = source;
    return result;
  };

  const pnpmHome = environment.PNPM_HOME;
  if (pnpmHome !== undefined && pnpmHome !== "") {
    const resolved = resolvePathValue(
      pnpmHome,
      options?.cwd,
      "PNPM_HOME",
      unknown,
      assumptions,
    );
    if (resolved !== undefined) {
      return finish(
        result.globalDir ?? path.join(resolved, "global"),
        result.globalBinDir ?? binDirFor(resolved),
        "pnpm-home",
      );
    }
  }

  const xdgDataHome = environment.XDG_DATA_HOME;
  if (xdgDataHome !== undefined && xdgDataHome !== "") {
    const resolved = resolvePathValue(
      xdgDataHome,
      options?.cwd,
      "XDG_DATA_HOME",
      unknown,
      assumptions,
    );
    if (resolved !== undefined) {
      return finish(
        result.globalDir ?? path.join(resolved, "pnpm", "global"),
        result.globalBinDir ?? binDirFor(path.join(resolved, "pnpm")),
        "xdg-data-home",
      );
    }
  }

  const home = homeFromSnapshot(environment, platform);
  if (home === undefined) {
    unknown.push(
      discoveryUnknown(
        "discovery.pnpm-global-home-missing",
        "pnpm global directories cannot be derived: no PNPM_HOME, XDG_DATA_HOME or home directory in the whitelisted environment snapshot",
      ),
    );
    return result;
  }
  if (platform === "win32") {
    return finish(
      result.globalDir ??
        path.join(home, "AppData", "Local", "pnpm", "global"),
      result.globalBinDir ??
        binDirFor(path.join(home, "AppData", "Local", "pnpm")),
      "home-default",
    );
  }
  if (platform === "darwin") {
    return finish(
      result.globalDir ?? path.join(home, "Library", "pnpm", "global"),
      result.globalBinDir ?? binDirFor(path.join(home, "Library", "pnpm")),
      "home-default",
    );
  }
  return finish(
    result.globalDir ?? path.join(home, ".local", "share", "pnpm", "global"),
    result.globalBinDir ??
      binDirFor(path.join(home, ".local", "share", "pnpm")),
    "home-default",
  );
}

// ---------------------------------------------------------------------------
// uv environment variables (from the input snapshot only)
// ---------------------------------------------------------------------------

export interface UvEnvironment {
  /** Active virtual environment (`VIRTUAL_ENV`), resolved to absolute. */
  virtualEnv?: string;
  /** Active Conda prefix (`CONDA_PREFIX`), resolved to absolute. */
  condaPrefix?: string;
  /** Explicit Python (`UV_PYTHON`): a version/spec string, or an
   *  absolute interpreter path when the value looks like a path. */
  uvPython?: string;
  /** Tool environments directory (`UV_TOOL_DIR` or platform default). */
  toolDir?: string;
  /** Tool executables directory (`UV_TOOL_BIN_DIR` or default). */
  toolBinDir?: string;
  unknown: DiscoveryUnknown[];
  assumptions: string[];
}

/**
 * Resolve uv's path-related environment variables from the whitelisted
 * snapshot. `UV_PROJECT_ENVIRONMENT` is deliberately NOT resolved here:
 * a relative value is resolved against the project root, which only
 * pythonProject.ts knows — see `discoverPythonProject`.
 *
 * Tool-dir platform defaults (uv storage docs): Linux/macOS default to
 * `$XDG_DATA_HOME/uv/tools` or `$HOME/.local/share/uv/tools` with
 * executables in `$HOME/.local/bin`. On Windows the defaults need
 * `%LOCALAPPDATA%`, which is not whitelisted, so without explicit
 * `UV_TOOL_DIR` / `UV_TOOL_BIN_DIR` the Windows tool dirs are UNKNOWN.
 */
export function resolveUvEnvironment(
  environment: EnvironmentSnapshot,
  platform: Platform,
  options?: { cwd?: string; includeToolDirs?: boolean },
): UvEnvironment {
  const unknown: DiscoveryUnknown[] = [];
  const assumptions: string[] = [];
  const result: UvEnvironment = { unknown, assumptions };

  const resolveEnvPath = (
    key: string,
  ): string | undefined => {
    const value = environment[key];
    if (value === undefined || value === "") return undefined;
    return resolvePathValue(
      value,
      options?.cwd,
      key,
      unknown,
      assumptions,
    );
  };

  result.virtualEnv = resolveEnvPath("VIRTUAL_ENV");
  result.condaPrefix = resolveEnvPath("CONDA_PREFIX");

  const uvPython = environment.UV_PYTHON;
  if (uvPython !== undefined && uvPython !== "") {
    const looksLikePath =
      uvPython.includes("/") ||
      uvPython.includes("\\") ||
      uvPython.toLowerCase().endsWith(".exe");
    result.uvPython = looksLikePath
      ? resolvePathValue(uvPython, options?.cwd, "UV_PYTHON", unknown, assumptions)
      : uvPython;
  }

  // Tool directories are only derived when the caller needs them (the
  // `uv tool` resolver). Project discovery passes
  // `includeToolDirs: false` so an underivable tool dir cannot fail a
  // `uv add` / `uv sync` discovery.
  if (options?.includeToolDirs === false) {
    return result;
  }

  result.toolDir = resolveEnvPath("UV_TOOL_DIR");
  result.toolBinDir = resolveEnvPath("UV_TOOL_BIN_DIR");

  if (result.toolDir === undefined && platform !== "win32") {
    const xdg = environment.XDG_DATA_HOME;
    const home = homeFromSnapshot(environment, platform);
    if (xdg !== undefined && xdg !== "") {
      const resolved = resolvePathValue(
        xdg,
        options?.cwd,
        "XDG_DATA_HOME",
        unknown,
        assumptions,
      );
      if (resolved !== undefined) {
        result.toolDir = path.join(resolved, "uv", "tools");
      }
    } else if (home !== undefined) {
      result.toolDir = path.join(home, ".local", "share", "uv", "tools");
    }
  }
  if (result.toolBinDir === undefined && platform !== "win32") {
    const home = homeFromSnapshot(environment, platform);
    if (home !== undefined) {
      result.toolBinDir = path.join(home, ".local", "bin");
    }
  }
  if (result.toolDir === undefined || result.toolBinDir === undefined) {
    unknown.push(
      discoveryUnknown(
        "discovery.uv-tool-dirs-unknown",
        "uv tool directories cannot be derived: no UV_TOOL_DIR / UV_TOOL_BIN_DIR in the environment snapshot and no provable platform default for this platform",
      ),
    );
  }

  return result;
}
