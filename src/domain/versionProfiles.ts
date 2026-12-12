// P044-FIX-R1: manager version profiles (PROJECT_BOOK.md §10.3;
// GPT final review R1, P1-R1-02).
//
// The frozen spec pins no version profiles before FIX-R1, so a
// well-formed managerVersion was accepted but ignored everywhere.
// That is wrong where the version changes the install target:
// pnpm 11 moved the global executable directory to PNPM_HOME/bin
// (pnpm 10 and earlier keep executables directly under PNPM_HOME;
// pnpm 11.0 release notes, https://pnpm.io/blog/releases/11.0).
//
// The ranges below are the modeled ranges — the versions the
// resolvers were built and tested against. A version outside them
// is unmodeled, so any target that could depend on the version
// fails closed to UNKNOWN (PROJECT_BOOK.md §6.4) instead of
// assuming current-version rules. A missing version only fails
// closed where the version changes the answer: pnpm global bins
// branch on the pnpm major version, so a missing version there is
// UNKNOWN; npm global and uv targets do not branch on the version
// inside the modeled range, so a missing version keeps the current
// rules (with the assumption recorded on the report).
//
// The ranges are intentionally conservative: npm 6–11, pnpm 9–12,
// uv 0.5.0–0.9.x. A future major release is unmodeled until it is
// added here deliberately, with its layout rules and tests.

import type { Manager } from "./types.js";

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
}

const SEMVER_RE =
  /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** Parse a semver-shaped version string, or undefined when the
 *  string is not semver-shaped. Prerelease/build suffixes are
 *  ignored for range checks: they do not change the layout rules. */
export function parseVersionParts(
  version: string,
): ParsedVersion | undefined {
  // String.match (not RegExp.exec): the static spawn audit in
  // scripts/verify-fixtures.mjs flags the substring "exec(" anywhere
  // in src/, including a RegExp.exec call. The two are equivalent
  // here (SEMVER_RE has no /g flag).
  const match = version.match(SEMVER_RE);
  if (match === null) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export type VersionProfile =
  | {
      status: "supported";
      major: number;
      minor: number;
      patch: number;
    }
  | { status: "missing" }
  | { status: "unsupported"; reason: string };

/** Resolve the version profile for a manager + version pair.
 *  `version === undefined` means no `--manager-version` was given.
 *  Input validation (`isPlausibleVersionString`) already rejects
 *  non-semver-shaped versions before the resolvers run; a
 *  non-semver string reaching here is treated as unsupported. */
export function resolveVersionProfile(
  manager: Manager,
  version: string | undefined,
): VersionProfile {
  if (version === undefined) return { status: "missing" };
  const parts = parseVersionParts(version);
  if (parts === undefined) {
    return {
      status: "unsupported",
      reason: `manager version "${version}" is not a semver-shaped version string`,
    };
  }
  const { major, minor } = parts;
  switch (manager) {
    case "npm":
      if (major >= 6 && major <= 11) return { status: "supported", ...parts };
      return {
        status: "unsupported",
        reason: `npm ${version} is outside the modeled range npm 6–11`,
      };
    case "pnpm":
      if (major >= 9 && major <= 12) return { status: "supported", ...parts };
      return {
        status: "unsupported",
        reason: `pnpm ${version} is outside the modeled range pnpm 9–12`,
      };
    case "uv":
      if (major === 0 && minor >= 5 && minor <= 9) {
        return { status: "supported", ...parts };
      }
      return {
        status: "unsupported",
        reason: `uv ${version} is outside the modeled range uv 0.5.0–0.9.x`,
      };
    case "unknown":
      return {
        status: "unsupported",
        reason: "no package manager could be determined from the command, so no version profile applies",
      };
  }
}

/** pnpm global executable directory leaf for a supported pnpm
 *  major version. pnpm 11 moved globally installed binaries to a
 *  `bin` subdirectory of PNPM_HOME; pnpm 10 and earlier keep the
 *  executables directly under PNPM_HOME (pnpm 11.0 release notes).
 *  The same rule applies to every PNPM_HOME derivation branch
 *  (explicit PNPM_HOME, $XDG_DATA_HOME, home default, win32) —
 *  each branch resolves its PNPM_HOME base first, then this leaf
 *  is appended only for pnpm 11+. */
export function pnpmGlobalBinDirLeaf(major: number): string {
  return major >= 11 ? "bin" : "";
}

/** pnpm global package-store root leaf for a supported pnpm major
 *  version. pnpm 11 stores each global install in its own isolated
 *  directory under a `v11` subdirectory of the configured global
 *  directory (`{pnpmHomeDir}/global/v11/{hash}/`, where the hash is
 *  derived by pnpm from the set of packages installed together —
 *  pnpm docs, "Global packages" and the `globalDir` setting, which
 *  states pnpm stores the packages in a `v11` subdirectory of the
 *  global directory). pnpm 9/10 install global packages under a `5`
 *  subdirectory of the global directory (`{pnpmHomeDir}/global/5/`)
 *  — pnpm 12.8 release notes: upgrading reinstalls "the global
 *  packages that pnpm 10 installed into the previous global
 *  directory, `<global-dir>/5`". The `5` layer is the shared pre-11
 *  global layout (used since pnpm 6; pnpm 11.0 presents isolated
 *  global installs as NEW in 11, and no global-layout change
 *  occurred between pnpm 9 and 10, so pnpm 9 shares the `/5`
 *  layout). FIX-R3 (GPT R3 P1-R3-01): FIX-R2 modelled only the v11
 *  layer and wrongly left pnpm 9/10 at the global directory itself.
 *  The same rule applies to every globalDir derivation branch
 *  (explicit config file, PNPM_HOME, $XDG_DATA_HOME, home default)
 *  — each branch resolves its global directory first, then this leaf
 *  is appended. */
export function pnpmGlobalStoreRootLeaf(major: number): string {
  return major >= 11 ? "v11" : "5";
}
