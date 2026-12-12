// P044-T009: shared helpers for CLI tests.
//
// Every test builds a synthetic directory tree in a fresh temp dir and
// removes it afterwards. Nothing here touches a real user repository;
// all layouts are synthetic (PROJECT_BOOK.md §13.2).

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

const created: string[] = [];

/** Fresh empty temp directory, removed by `cleanupTempDirs`. */
export function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "installscope-t009-"));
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
export function pnpmWorkspaceYaml(patterns: string[]): string {
  const lines = ["packages:"];
  for (const pattern of patterns) {
    lines.push(`  - "${pattern}"`);
  }
  return lines.join("\n") + "\n";
}

/**
 * Standard pnpm JS workspace layout (PROJECT_BOOK.md §12.1 shape):
 * root package.json + pnpm-workspace.yaml + pnpm-lock.yaml, members
 * `apps/web` and `packages/api`.
 */
export function pnpmWorkspace(): Record<string, string | null> {
  return {
    "package.json": packageJson("repo", { private: true }),
    "pnpm-workspace.yaml": pnpmWorkspaceYaml(["apps/*", "packages/*"]),
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    "apps/web/package.json": packageJson("@repo/web"),
    "packages/api/package.json": packageJson("@repo/api"),
    "packages/api/src": null,
  };
}

/** Standalone uv project with .venv and uv.lock. */
export function uvProject(): Record<string, string | null> {
  return {
    "pyproject.toml":
      '[project]\nname = "pyproj"\nversion = "0.1.0"\nrequires-python = ">=3.12"\ndependencies = []\n',
    "uv.lock": "",
    ".venv": null,
  };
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

/** In-memory capture for CliIo. */
export function captureIo(): {
  io: { stdout: (text: string) => void; stderr: (text: string) => void };
  stdout: string[];
  stderr: string[];
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: {
      stdout: (text: string) => {
        stdout.push(text);
      },
      stderr: (text: string) => {
        stderr.push(text);
      },
    },
    stdout,
    stderr,
  };
}
