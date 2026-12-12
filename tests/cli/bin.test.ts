// P044-T009: real-binary tests — spawn `node bin/installscope.js`
// exactly as a user would (IMPLEMENTATION_PLAN.md §5 "P044-T009"
// acceptance: `node bin/installscope.js --help`).
//
// This is test harness code, not product code: the CLI itself never
// spawns a subprocess (runtime ban list, IMPLEMENTATION_PLAN.md §8.3).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupTempDirs,
  pnpmWorkspace,
  tempDir,
  writeTree,
} from "./helpers.js";

afterEach(() => {
  cleanupTempDirs();
});

const SOURCE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const BIN = path.join(SOURCE_ROOT, "bin", "installscope.js");

function runBin(args: string[], cwd: string): {
  code: number;
  stdout: string;
  stderr: string;
} {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: "utf8",
  });
  return {
    code: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

describe("bin/installscope.js", () => {
  // P044-FIX-R1: these tests spawn real Node processes (each ~2 s
  // under load); the round-trip test spawns two. The 5 s Vitest
  // default timeout is too tight — the round-trip test timed out
  // at 5,698 ms on the FIX-R1 baseline run, a harness timing issue,
  // not a product failure. Give the real-binary tests 15 s.
  it("--help exits 0 and prints usage", () => {
    const result = runBin(["--help"], SOURCE_ROOT);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("installscope analyze");
    expect(result.stdout).toContain("installscope report");
    expect(result.stdout).toContain("installscope demo");
    expect(result.stderr).toBe("");
  }, 15000);

  it("analyze + report round-trip through the real binary", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const member = path.join(root, "packages", "api");
    const reportJson = path.join(root, "report.json");
    const reportHtml = path.join(root, "report.html");

    const analyzed = runBin(
      [
        "analyze",
        "--cwd",
        member,
        "--command",
        "pnpm add zod",
        "--manager-version",
        "10.0.0",
        "--format",
        "json",
        "--out",
        reportJson,
      ],
      SOURCE_ROOT,
    );
    expect(analyzed.code).toBe(0);
    expect(analyzed.stderr).toContain("wrote");
    expect(existsSync(reportJson)).toBe(true);
    expect(JSON.parse(readFileSync(reportJson, "utf8"))).toMatchObject({
      verdict: "DETERMINATE",
      manager: "pnpm",
      targetKind: "WORKSPACE",
    });

    const rendered = runBin(
      [
        "report",
        "--input",
        reportJson,
        "--format",
        "html",
        "--out",
        reportHtml,
      ],
      SOURCE_ROOT,
    );
    expect(rendered.code).toBe(0);
    expect(readFileSync(reportHtml, "utf8")).toContain("Verdict: DETERMINATE");
  }, 15000);

  it("demo exits 0 through the real binary", () => {
    const result = runBin(["demo"], SOURCE_ROOT);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("6/6 cases ran");
  }, 15000);

  it("unknown subcommand exits 2 through the real binary", () => {
    const result = runBin(["frobnicate"], SOURCE_ROOT);
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(/unknown subcommand/);
  }, 15000);
});
