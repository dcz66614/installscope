// P044-T008: shared helpers for report-layer tests.
//
// Every test builds a synthetic directory tree in a fresh temp dir and
// removes it afterwards. Nothing here touches a real user repository;
// all layouts are synthetic (PROJECT_BOOK.md §13.2). `analyze` runs
// the full buildReport pipeline and asserts every produced report
// passes the frozen report-schema validator, so a schema violation
// fails the test at the source.

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect } from "vitest";
import { validateInstallScopeReport } from "../../src/domain/schema.js";
import type {
  InstallScopeInputV1,
  InstallScopeReportV1,
} from "../../src/domain/types.js";
import { buildReport } from "../../src/report/buildReport.js";

const created: string[] = [];

/** Fresh empty temp directory, removed by `cleanupTempDirs`. */
export function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "installscope-t008-"));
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

/** Minimal pnpm-workspace.yaml text. */
export function pnpmWorkspaceYaml(
  patterns: string[],
  extra?: string,
): string {
  const lines = ["packages:"];
  for (const pattern of patterns) {
    lines.push(`  - "${pattern}"`);
  }
  if (extra !== undefined) lines.push(extra);
  return lines.join("\n") + "\n";
}

/** Minimal pyproject.toml text with a [project] table. */
export function pyprojectToml(name: string, extra?: string): string {
  return (
    `[project]\nname = "${name}"\nversion = "0.1.0"\n` + (extra ?? "")
  );
}

/**
 * Standard pnpm JS workspace layout (PROJECT_BOOK.md §12.1 shape):
 * root package.json + pnpm-workspace.yaml + pnpm-lock.yaml, members
 * `apps/web` and `packages/api`.
 */
export function pnpmWorkspace(
  extra?: Record<string, string | null>,
): Record<string, string | null> {
  return {
    "package.json": packageJson("repo", { private: true }),
    "pnpm-workspace.yaml": pnpmWorkspaceYaml(["apps/*", "packages/*"]),
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    "apps/web/package.json": packageJson("@repo/web"),
    "packages/api/package.json": packageJson("@repo/api"),
    "packages/api/src": null,
    ...(extra ?? {}),
  };
}

/** Standard npm workspace repo: root + apps/web + packages/api. */
export function npmWorkspace(): Record<string, string | null> {
  return {
    "package.json": packageJson("repo", {
      private: true,
      workspaces: ["apps/*", "packages/*"],
    }),
    "package-lock.json": JSON.stringify({ lockfileVersion: 3 }),
    "apps/web/package.json": packageJson("@repo/web"),
    "packages/api/package.json": packageJson("@repo/api"),
    "packages/api/src": null,
  };
}

/** Standalone uv project with .venv and uv.lock. */
export function uvProject(): Record<string, string | null> {
  return {
    "pyproject.toml": pyprojectToml("pyproj"),
    "uv.lock": "",
    ".venv": null,
  };
}

/**
 * Run the full buildReport pipeline for one synthetic input and return
 * the report. Every returned report is asserted to pass the frozen
 * report-schema validator.
 */
export function analyze(
  input: InstallScopeInputV1,
): InstallScopeReportV1 {
  const report = buildReport(input);
  const validated = validateInstallScopeReport(report);
  expect(validated.ok).toBe(true);
  if (!validated.ok) {
    throw new Error(
      `report failed schema validation: ${validated.errors.join("; ")}`,
    );
  }
  return report;
}

/** Convenience: build a standard input for one command from one cwd. */
export function analyzeCommand(options: {
  cwd: string;
  command: string;
  environment?: Record<string, string>;
  managerVersion?: string;
  shellDialect?: InstallScopeInputV1["shellDialect"];
  argv?: string[];
}): InstallScopeReportV1 {
  return analyze({
    schemaVersion: "installscope.input/v1",
    cwd: options.cwd,
    command: options.command,
    shellDialect: options.shellDialect ?? "posix-simple",
    ...(options.argv !== undefined ? { argv: options.argv } : {}),
    platform: "linux",
    ...(options.managerVersion !== undefined
      ? { managerVersion: options.managerVersion }
      : {}),
    environment: options.environment ?? {},
  });
}

/** Effect of `filePath` in a report, or undefined when absent. */
export function effectOf(
  report: InstallScopeReportV1,
  filePath: string,
): string | undefined {
  return report.fileEffects.find((e) => e.path === filePath)?.effect;
}

/** Rule IDs in a report's reason chain, in order. */
export function reasonRuleIds(report: InstallScopeReportV1): string[] {
  return report.reasons.map((r) => r.ruleId);
}

/** Path of the first `paths` entry with the given kind. */
export function pathOf(
  report: InstallScopeReportV1,
  kind: string,
): string | undefined {
  return report.paths.find((p) => p.kind === kind)?.path;
}

/** Snapshot every file under `root` (relative path -> contents). */
export function snapshotTree(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      const rel = path.relative(root, full);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else {
        out.set(rel, readFileSync(full, "utf8"));
      }
    }
  };
  walk(root);
  return out;
}
