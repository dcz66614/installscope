// P044-T004: shared helpers for discovery tests.
//
// Every test builds a synthetic directory tree in a fresh temp dir and
// removes it afterwards. Nothing here touches a real user repository;
// all layouts are synthetic (PROJECT_BOOK.md §13.2).

import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const created: string[] = [];

/** Fresh empty temp directory, removed by `cleanupTempDirs`. */
export function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "installscope-t004-"));
  created.push(dir);
  return dir;
}

export function cleanupTempDirs(): void {
  while (created.length > 0) {
    const dir = created.pop() as string;
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Write a synthetic tree: keys are `/`-separated relative paths, values
 * are file contents, `null` marks a directory.
 */
export function writeTree(
  root: string,
  files: Record<string, string | null>,
): void {
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, ...rel.split("/"));
    if (content === null) {
      mkdirSync(target, { recursive: true });
    } else {
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content, "utf8");
    }
  }
}

/** Create a symlink at `linkPath` pointing at `target`. */
export function makeSymlink(target: string, linkPath: string): void {
  mkdirSync(path.dirname(linkPath), { recursive: true });
  symlinkSync(target, linkPath);
}

/** The ruleIds of a discovery result's UNKNOWN signals, in order. */
export function unknownRuleIds(
  unknown: Array<{ ruleId: string }>,
): string[] {
  return unknown.map((u) => u.ruleId);
}

/** Minimal package.json text. */
export function packageJson(
  name: string,
  extra?: Record<string, unknown>,
): string {
  return JSON.stringify({ name, version: "0.1.0", ...(extra ?? {}) }, null, 2);
}

/** Minimal pyproject.toml text with a [project] table. */
export function pyprojectToml(
  name: string,
  extra?: string,
): string {
  return (
    `[project]\nname = "${name}"\nversion = "0.1.0"\n` + (extra ?? "")
  );
}
