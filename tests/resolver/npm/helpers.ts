// P044-T005: shared helpers for npm resolver tests.
//
// Synthetic directory fixtures only (PROJECT_BOOK.md §13.2). Each test
// builds a temp tree, runs discovery + the npm resolver from a chosen
// cwd, and removes the tree afterwards. Nothing here touches a real
// user repository.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseNpmTokens, type NpmAst } from "../../../src/command/npm.js";
import { discoverNodeWorkspace } from "../../../src/discovery/nodeWorkspace.js";
import { resolveNpm, type ResolveNpmResult } from "../../../src/resolver/npmResolver.js";
import { validateInstallScopeReport } from "../../../src/domain/schema.js";
import type { InstallScopeReportV1 } from "../../../src/domain/types.js";

const created: string[] = [];

/** Fresh empty temp directory, removed by `cleanupTempDirs`. */
export function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "installscope-t005-"));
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

/** Minimal package.json text. */
export function packageJson(
  name: string,
  extra?: Record<string, unknown>,
): string {
  return JSON.stringify({ name, version: "0.1.0", ...(extra ?? {}) }, null, 2);
}

/** Parse an npm command into its AST, failing the test on bad grammar. */
export function parseNpm(command: string): NpmAst {
  const outcome = parseNpmTokens(command.split(/\s+/));
  if (!outcome.ok) {
    throw new Error(`test command failed to parse: ${outcome.reason}`);
  }
  return outcome.ast;
}

/** Run discovery + the npm resolver for one command from one cwd. */
export function resolve(
  cwd: string,
  command: string,
  environment: Record<string, string> = {},
  options: { managerVersion?: string } = {},
): InstallScopeReportV1 {
  const discovery = discoverNodeWorkspace(cwd, { platform: "linux" });
  const result: ResolveNpmResult = resolveNpm({
    ast: parseNpm(command),
    discovery,
    environment,
    platform: "linux",
    cwd,
    managerVersion: options.managerVersion,
  });
  // Every result must satisfy the frozen report schema (in particular:
  // UNKNOWN carries no targetPath, DETERMINATE carries one).
  const validation = validateInstallScopeReport(result);
  if (!validation.ok) {
    throw new Error(
      `report failed schema validation: ${validation.errors.join("; ")}`,
    );
  }
  return result;
}

/** Effect of one file in a report, or undefined when absent. */
export function effectOf(
  report: InstallScopeReportV1,
  filePath: string,
): string | undefined {
  return report.fileEffects.find((e) => e.path === filePath)?.effect;
}

/** Rule IDs in a report's reason chain, in order. */
export function ruleIds(report: InstallScopeReportV1): string[] {
  return report.reasons.map((r) => r.ruleId);
}

/** Standard npm-workspace repo: root + apps/web + packages/api. */
export function npmRepo(): string {
  const root = tempDir();
  writeTree(root, {
    "package.json": packageJson("repo", {
      private: true,
      workspaces: ["apps/*", "packages/*"],
    }),
    "package-lock.json": JSON.stringify({ lockfileVersion: 3 }),
    "apps/web/package.json": packageJson("@repo/web"),
    "packages/api/package.json": packageJson("@repo/api"),
    "packages/api/src": null,
  });
  return root;
}

/** Standalone single package, optionally with a lockfile. */
export function soloRepo(withLockfile = false): string {
  const root = tempDir();
  writeTree(root, {
    "package.json": packageJson("solo"),
    ...(withLockfile
      ? { "package-lock.json": JSON.stringify({ lockfileVersion: 3 }) }
      : {}),
    "src/deep": null,
  });
  return root;
}
