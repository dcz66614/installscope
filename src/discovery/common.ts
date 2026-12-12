// P044-T004: shared read-only filesystem primitives for discovery.
//
// Discovery (PROJECT_BOOK.md §10.2) only ever walks the cwd ancestor
// chain and reads a small set of manifest/config files. It never recurses
// a whole repository, never reads source files, never follows a symlink
// out of the repository, and never writes anything. Every function in
// this module is synchronous and read-only; anything it cannot prove is
// reported as a structured `DiscoveryUnknown` (ruleId + reason), never
// thrown and never guessed.
//
// This file holds the primitives shared by nodeWorkspace.ts,
// pythonProject.ts and config.ts: cwd canonicalisation, ancestor
// enumeration, marker-file classification, the supported workspace-glob
// subset, and bounded (one-level) workspace-member listing.

import {
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  type Stats,
} from "node:fs";
import path from "node:path";
import { minimatch } from "minimatch";

/** A structured UNKNOWN signal: one reason discovery could not prove a
 *  fact. The resolver carries these into `unknownReasons`; they are never
 *  thrown. */
export interface DiscoveryUnknown {
  ruleId: string;
  reason: string;
}

export function discoveryUnknown(
  ruleId: string,
  reason: string,
): DiscoveryUnknown {
  return { ruleId, reason };
}

/** One step of the derivation chain: rule hit, message, evidence files. */
export interface DiscoveryReason {
  ruleId: string;
  message: string;
  evidencePaths: string[];
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** Resolve `cwd` to its canonical (realpath) absolute form. A cwd that
 *  does not exist, or whose realpath cannot be determined, is UNKNOWN:
 *  no ancestor walk can be trusted from it. Note the canonical path is
 *  used for the whole walk, so a symlinked cwd is analysed through its
 *  real location rather than through the link. */
export function canonicalizeCwd(
  cwd: string,
): { ok: true; path: string } | { ok: false; unknown: DiscoveryUnknown } {
  try {
    const resolved = path.resolve(cwd);
    return { ok: true, path: realpathSync(resolved) };
  } catch {
    return {
      ok: false,
      unknown: discoveryUnknown(
        "discovery.cwd-unreadable",
        `cwd "${cwd}" does not exist or cannot be resolved`,
      ),
    };
  }
}

/** The ancestor chain of `dir`, nearest first, ending at the filesystem
 *  root. This is the ONLY directory enumeration discovery performs: no
 *  recursive walk, no whole-repo scan (PROJECT_BOOK.md §5.2, §10.2). */
export function ancestorChain(dir: string): string[] {
  const chain: string[] = [];
  let current = path.resolve(dir);
  for (;;) {
    chain.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return chain;
}

/** `path.relative(from, to)` rendered with POSIX separators, for glob
 *  matching (workspace globs are always written with `/`). */
export function relativePosix(from: string, to: string): string {
  return path.relative(from, to).split(path.sep).join("/");
}

/** True iff `candidate` is inside `root` (or equal to it). Used to prove
 *  a resolved symlink target stays inside the repository. */
export function isInsideRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// ---------------------------------------------------------------------------
// Marker files (manifests / configs). A marker is only trusted when it is
// a regular file; a symlinked marker is never followed — it is reported
// as UNKNOWN instead (PROJECT_BOOK.md §6.4, §10.2).
// ---------------------------------------------------------------------------

export type MarkerKind = "file" | "symlink" | "other" | "missing";

export function markerKind(filePath: string): MarkerKind {
  let st: Stats;
  try {
    st = lstatSync(filePath);
  } catch {
    return "missing";
  }
  if (st.isSymbolicLink()) return "symlink";
  if (st.isFile()) return "file";
  return "other";
}

/** Read a marker file's text iff it is a regular file. Returns undefined
 *  for missing / symlinked / unreadable files — the caller decides whether
 *  that is fine (marker absent) or UNKNOWN (marker present but unusable),
 *  using `markerKind` to tell the two apart. */
export function readRegularFile(filePath: string): string | undefined {
  if (markerKind(filePath) !== "file") return undefined;
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
}

/** True iff `dir` is a real directory (not a symlink). */
export function isRealDirectory(dir: string): boolean {
  try {
    const st = lstatSync(dir);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Resolve a symlink to its real target; undefined when unresolvable. */
export function resolveLink(linkPath: string): string | undefined {
  try {
    return realpathSync(linkPath);
  } catch {
    return undefined;
  }
}

/** Canonical form of a directory that is known to exist (realpath when
 *  possible, the input otherwise). */
export function canonicalDir(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

// ---------------------------------------------------------------------------
// Workspace globs — supported subset only (PROJECT_BOOK.md §10.2).
//
// Supported: relative path patterns built from literal segments, `*`
// (one segment) and `**` (any depth), e.g. `apps/*`, `packages/*`,
// `packages/api`, `apps/**`.
//
// NOT supported — any of these makes membership unprovable and yields
// UNKNOWN, never a guessed match:
// - negation (`!packages/*`; pnpm also uses `!` for exclusions)
// - brace expansion (`{api,web}`), character classes (`[ab]`),
//   `?` wildcards, extglob (`+(...)`, `@(...)`)
// - backslashes, absolute patterns, `..` segments (escape the root)
// - empty patterns, empty segments (`packages//api`, trailing `/`)
// ---------------------------------------------------------------------------

/** Returns an explanation when `pattern` is outside the supported glob
 *  subset, or undefined when it is supported. */
export function unsupportedGlobReason(pattern: string): string | undefined {
  if (pattern.length === 0) return "empty workspace pattern";
  if (pattern.startsWith("!")) {
    return `negation pattern "${pattern}" is not supported`;
  }
  if (pattern.startsWith("/")) {
    return `absolute pattern "${pattern}" is not supported`;
  }
  if (pattern.includes("\\")) {
    return `pattern "${pattern}" contains a backslash and is not supported`;
  }
  if (/[{}\[\]()?]/.test(pattern)) {
    return (
      `pattern "${pattern}" uses brace, bracket, question-mark or ` +
      `extglob syntax, which is not supported`
    );
  }
  const segments = pattern.split("/");
  if (segments.includes("..")) {
    return `pattern "${pattern}" escapes its workspace root`;
  }
  if (segments.some((segment) => segment === "")) {
    return `pattern "${pattern}" contains an empty segment`;
  }
  return undefined;
}

/** Match a workspace-relative directory (POSIX separators) against one
 *  supported pattern. Callers must check `unsupportedGlobReason` first. */
export function matchWorkspacePattern(
  relPosixDir: string,
  pattern: string,
): boolean {
  return minimatch(relPosixDir, pattern, { dot: false });
}

/** The static directory prefix of a pattern: the part before the first
 *  wildcard, cut back to the last complete segment. `packages/*` →
 *  `packages`; `apps/*\/deep` → `apps`; `*` → `""` (the root itself).
 *  A wildcard-free pattern is its own prefix (an exact directory). */
export function globStaticPrefix(pattern: string): string {
  const wildcardAt = pattern.search(/[*?]/);
  if (wildcardAt === -1) return pattern;
  const head = pattern.slice(0, wildcardAt);
  const slash = head.lastIndexOf("/");
  return slash === -1 ? "" : head.slice(0, slash);
}

// ---------------------------------------------------------------------------
// Bounded workspace-member listing.
//
// For one workspace root and its member globs, list the member
// directories WITHOUT recursing the repository: each glob is resolved
// by listing at most one directory level (its static prefix) plus an
// exact-directory check. A member must contain the caller's marker file
// (package.json / pyproject.toml) as a regular file.
//
// Symlinks: a symlinked candidate directory is resolved and kept only
// when its real target stays inside the workspace root; a target
// outside the root is UNKNOWN (never followed). A symlinked marker file
// inside a candidate is likewise UNKNOWN, never trusted.
// ---------------------------------------------------------------------------

export interface MemberListing {
  /** Absolute member directories, sorted, de-duplicated. */
  members: string[];
  /** All directories matching the globs before the marker check —
   *  used by callers that need glob-matched directories regardless of
   *  which marker file they carry (e.g. the pnpm Python-integration
   *  scan, where a member may carry only a pyproject.toml). */
  candidateDirs: string[];
  unknown: DiscoveryUnknown[];
}

export function listWorkspaceMembers(options: {
  workspaceRoot: string;
  patterns: string[];
  /** Absolute path of the marker file that proves a directory is a
   *  member (e.g. `<dir>/package.json`). */
  markerPath: (dir: string) => string;
}): MemberListing {
  const members = new Set<string>();
  const candidateDirs = new Set<string>();
  const unknown: DiscoveryUnknown[] = [];
  const rootReal = canonicalDir(options.workspaceRoot);

  // Resolve a candidate directory: real dirs pass through; symlinks are
  // resolved and must stay inside the workspace root.
  const resolveCandidate = (
    candidate: string,
  ): { ok: true; dir: string } | { ok: false } => {
    let st: Stats;
    try {
      st = lstatSync(candidate);
    } catch {
      return { ok: false };
    }
    if (st.isSymbolicLink()) {
      const real = resolveLink(candidate);
      if (real === undefined) {
        unknown.push(
          discoveryUnknown(
            "discovery.unresolvable-symlink",
            `symlinked directory "${candidate}" cannot be resolved`,
          ),
        );
        return { ok: false };
      }
      if (!isInsideRoot(rootReal, real)) {
        unknown.push(
          discoveryUnknown(
            "discovery.symlink-outside-workspace",
            `symlinked directory "${candidate}" points outside the workspace root and is not followed`,
          ),
        );
        return { ok: false };
      }
      return { ok: true, dir: real };
    }
    if (!st.isDirectory()) return { ok: false };
    return { ok: true, dir: candidate };
  };

  // A directory is a member iff its marker file is a regular file. A
  // symlinked marker is UNKNOWN, never trusted.
  const acceptAsMember = (dir: string): void => {
    const marker = options.markerPath(dir);
    const kind = markerKind(marker);
    if (kind === "file") {
      members.add(dir);
    } else if (kind === "symlink") {
      unknown.push(
        discoveryUnknown(
          "discovery.symlink-marker",
          `member marker "${marker}" is a symlink and is not followed`,
        ),
      );
    }
    // "missing" / "other": not a member, no error — the glob simply
    // matches a directory that is not a package/project.
  };

  for (const pattern of options.patterns) {
    const unsupported = unsupportedGlobReason(pattern);
    if (unsupported !== undefined) {
      unknown.push(
        discoveryUnknown("discovery.unsupported-workspace-glob", unsupported),
      );
      continue;
    }
    if (!pattern.includes("*")) {
      const dir = path.join(
        options.workspaceRoot,
        ...pattern.split("/"),
      );
      const resolved = resolveCandidate(dir);
      if (resolved.ok) {
        candidateDirs.add(resolved.dir);
        acceptAsMember(resolved.dir);
      }
      continue;
    }
    const prefix = globStaticPrefix(pattern);
    const baseDir =
      prefix === ""
        ? options.workspaceRoot
        : path.join(options.workspaceRoot, ...prefix.split("/"));
    const base = resolveCandidate(baseDir);
    if (!base.ok) continue;
    let entries: string[];
    try {
      entries = readdirSync(base.dir);
    } catch {
      // Static-prefix directory does not exist (or is unreadable): the
      // glob matches nothing. That is a fact, not an error.
      continue;
    }
    for (const entry of entries) {
      const child = path.join(base.dir, entry);
      const resolved = resolveCandidate(child);
      if (!resolved.ok) continue;
      const rel = relativePosix(options.workspaceRoot, resolved.dir);
      if (!matchWorkspacePattern(rel, pattern)) continue;
      candidateDirs.add(resolved.dir);
      acceptAsMember(resolved.dir);
    }
  }

  return {
    members: [...members].sort(),
    candidateDirs: [...candidateDirs].sort(),
    unknown,
  };
}
