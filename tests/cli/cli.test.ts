// P044-T009: end-to-end CLI tests via runCli (src/cli/main.ts).
//
// runCli is exercised with injected stdio and an empty environment
// snapshot so results do not depend on the machine running the tests.
// The real binary entry point is covered separately in bin.test.ts.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli/main.js";
import { validateInstallScopeReport } from "../../src/domain/schema.js";
import {
  captureIo,
  cleanupTempDirs,
  pnpmWorkspace,
  snapshotTree,
  tempDir,
  writeTree,
} from "./helpers.js";

afterEach(() => {
  cleanupTempDirs();
});

/** Isolated env: no HOME / prefix variables leak into the analysis. */
const EMPTY_ENV: NodeJS.ProcessEnv = {};

function pnpmLayout(): { root: string; member: string } {
  const root = tempDir();
  writeTree(root, pnpmWorkspace());
  return { root, member: path.join(root, "packages", "api") };
}

describe("installscope --help", () => {
  it("exits 0 and documents all three subcommands", () => {
    const { io, stdout } = captureIo();
    expect(runCli(["--help"], io)).toBe(0);
    const help = stdout.join("");
    expect(help).toContain("installscope analyze");
    expect(help).toContain("installscope report");
    expect(help).toContain("installscope demo");
    expect(help).toContain("EXIT CODES");
  });

  it("exits 0 with no arguments and prints help", () => {
    const { io, stdout, stderr } = captureIo();
    // Bare invocation resolves to help display; this pins that behavior.
    expect(runCli([], io)).toBe(0);
    expect(stdout.join("")).toContain("USAGE");
    expect(stderr.join("")).toBe("");
  });
});

describe("installscope analyze", () => {
  it("exits 0 with a DETERMINATE verdict (text)", () => {
    const { member } = pnpmLayout();
    const { io, stdout } = captureIo();
    const code = runCli(
      [
        "analyze",
        "--cwd",
        member,
        "--command",
        "pnpm add zod",
        "--manager-version",
        "10.0.0",
      ],
      io,
      { env: EMPTY_ENV },
    );
    expect(code).toBe(0);
    const out = stdout.join("");
    expect(out).toContain("VERDICT: DETERMINATE");
    expect(out).toContain("TARGET: WORKSPACE");
    expect(out).toContain("node_modules/.pnpm");
    expect(out).toContain("WILL_WRITE");
  });

  it("exits 0 with an UNKNOWN verdict (UNKNOWN is not an error)", () => {
    const { root } = pnpmLayout();
    const { io, stdout } = captureIo();
    const code = runCli(
      [
        "analyze",
        "--cwd",
        root,
        "--command",
        "cd packages/api && pnpm add zod",
      ],
      io,
      { env: EMPTY_ENV },
    );
    expect(code).toBe(0);
    const out = stdout.join("");
    expect(out).toContain("VERDICT: UNKNOWN");
    expect(out).toContain("UNKNOWN REASONS:");
    expect(out).not.toContain("TARGET PATH:");
  });

  it("emits schema-valid JSON with --format json", () => {
    const { member } = pnpmLayout();
    const { io, stdout } = captureIo();
    const code = runCli(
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
      ],
      io,
      { env: EMPTY_ENV },
    );
    expect(code).toBe(0);
    const parsed = JSON.parse(stdout.join("")) as unknown;
    expect(validateInstallScopeReport(parsed).ok).toBe(true);
  });

  it("writes --out and prints nothing to stdout", () => {
    const { member } = pnpmLayout();
    const outPath = path.join(tempDir(), "report.json");
    const { io, stdout, stderr } = captureIo();
    const code = runCli(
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
        outPath,
      ],
      io,
      { env: EMPTY_ENV },
    );
    expect(code).toBe(0);
    expect(stdout.join("")).toBe("");
    expect(stderr.join("")).toContain("wrote");
    expect(existsSync(outPath)).toBe(true);
    const parsed = JSON.parse(readFileSync(outPath, "utf8")) as unknown;
    expect(validateInstallScopeReport(parsed).ok).toBe(true);
  });

  it("does not modify the analyzed repository", () => {
    const { root, member } = pnpmLayout();
    const before = snapshotTree(root);
    const { io } = captureIo();
    expect(
      runCli(
        [
          "analyze",
          "--cwd",
          member,
          "--command",
          "pnpm add zod",
          "--manager-version",
          "10.0.0",
        ],
        io,
        { env: EMPTY_ENV },
      ),
    ).toBe(0);
    expect(snapshotTree(root)).toEqual(before);
  });

  it("accepts --shell powershell-simple", () => {
    const { member } = pnpmLayout();
    const { io, stdout } = captureIo();
    const code = runCli(
      [
        "analyze",
        "--cwd",
        member,
        "--command",
        "pnpm add zod",
        "--shell",
        "powershell-simple",
        "--manager-version",
        "10.0.0",
      ],
      io,
      { env: EMPTY_ENV },
    );
    expect(code).toBe(0);
    expect(stdout.join("")).toContain("VERDICT: DETERMINATE");
  });

  it("exits 1 for a missing cwd", () => {
    const { io, stderr } = captureIo();
    const code = runCli(
      [
        "analyze",
        "--cwd",
        path.join(tempDir(), "does-not-exist"),
        "--command",
        "pnpm add zod",
      ],
      io,
      { env: EMPTY_ENV },
    );
    expect(code).toBe(1);
    expect(stderr.join("")).toMatch(/cwd .* does not exist/);
  });

  it("exits 1 for a cwd that is a file, not a directory", () => {
    const dir = tempDir();
    const file = path.join(dir, "not-a-dir");
    writeFileSync(file, "x", "utf8");
    const { io, stderr } = captureIo();
    const code = runCli(
      ["analyze", "--cwd", file, "--command", "pnpm add zod"],
      io,
      { env: EMPTY_ENV },
    );
    expect(code).toBe(1);
    expect(stderr.join("")).toMatch(/not a directory/);
  });

  it("exits 1 and writes nothing when --out is unwritable", () => {
    const { member } = pnpmLayout();
    const badOut = path.join(tempDir(), "missing-dir", "report.json");
    const { io, stdout, stderr } = captureIo();
    const code = runCli(
      [
        "analyze",
        "--cwd",
        member,
        "--command",
        "pnpm add zod",
        "--format",
        "json",
        "--out",
        badOut,
      ],
      io,
      { env: EMPTY_ENV },
    );
    expect(code).toBe(1);
    expect(stdout.join("")).toBe("");
    expect(stderr.join("")).toMatch(/cannot write --out/);
    expect(existsSync(badOut)).toBe(false);
  });

  it("exits 2 when --command is missing", () => {
    const { member } = pnpmLayout();
    const { io, stderr } = captureIo();
    expect(runCli(["analyze", "--cwd", member], io, { env: EMPTY_ENV })).toBe(
      2,
    );
    expect(stderr.join("")).toMatch(/requires --command/);
  });

  it("exits 2 for an invalid --shell value", () => {
    const { member } = pnpmLayout();
    const { io, stderr } = captureIo();
    expect(
      runCli(
        [
          "analyze",
          "--cwd",
          member,
          "--command",
          "pnpm add zod",
          "--shell",
          "bash",
        ],
        io,
        { env: EMPTY_ENV },
      ),
    ).toBe(2);
    expect(stderr.join("")).toMatch(/--shell must be/);
  });

  it("exits 2 for an invalid --format value", () => {
    const { member } = pnpmLayout();
    const { io, stderr } = captureIo();
    expect(
      runCli(
        [
          "analyze",
          "--cwd",
          member,
          "--command",
          "pnpm add zod",
          "--format",
          "html",
        ],
        io,
        { env: EMPTY_ENV },
      ),
    ).toBe(2);
    expect(stderr.join("")).toMatch(/--format for "analyze"/);
  });

  it("exits 2 for an unknown flag", () => {
    const { io } = captureIo();
    expect(
      runCli(["analyze", "--command", "pnpm add zod", "--nope", "x"], io, {
        env: EMPTY_ENV,
      }),
    ).toBe(2);
  });
});

describe("installscope report", () => {
  function savedReport(): string {
    const { member } = pnpmLayout();
    const outPath = path.join(tempDir(), "report.json");
    const { io } = captureIo();
    expect(
      runCli(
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
          outPath,
        ],
        io,
        { env: EMPTY_ENV },
      ),
    ).toBe(0);
    return outPath;
  }

  it("renders HTML from a saved report (analyze -> report round-trip)", () => {
    const reportPath = savedReport();
    const { io, stdout } = captureIo();
    const code = runCli(
      ["report", "--input", reportPath, "--format", "html"],
      io,
    );
    expect(code).toBe(0);
    const html = stdout.join("");
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("Verdict: DETERMINATE");
    expect(html).toContain("node_modules/.pnpm");
    expect(html).not.toContain("<script");
  });

  it("renders text and JSON from a saved report", () => {
    const reportPath = savedReport();
    const textCap = captureIo();
    expect(
      runCli(["report", "--input", reportPath, "--format", "text"], textCap.io),
    ).toBe(0);
    expect(textCap.stdout.join("")).toContain("VERDICT: DETERMINATE");

    const jsonCap = captureIo();
    expect(
      runCli(["report", "--input", reportPath, "--format", "json"], jsonCap.io),
    ).toBe(0);
    const parsed = JSON.parse(jsonCap.stdout.join("")) as unknown;
    expect(validateInstallScopeReport(parsed).ok).toBe(true);
  });

  it("writes HTML to --out", () => {
    const reportPath = savedReport();
    const htmlPath = path.join(tempDir(), "report.html");
    const { io, stdout } = captureIo();
    expect(
      runCli(
        ["report", "--input", reportPath, "--format", "html", "--out", htmlPath],
        io,
      ),
    ).toBe(0);
    expect(stdout.join("")).toBe("");
    expect(readFileSync(htmlPath, "utf8")).toContain("<!DOCTYPE html>");
  });

  it("exits 1 for a missing --input file", () => {
    const { io, stderr } = captureIo();
    const code = runCli(
      ["report", "--input", path.join(tempDir(), "nope.json")],
      io,
    );
    expect(code).toBe(1);
    expect(stderr.join("")).toMatch(/cannot read --input/);
  });

  it("exits 1 for malformed report JSON", () => {
    const dir = tempDir();
    const bad = path.join(dir, "bad.json");
    writeFileSync(bad, "{not json", "utf8");
    const { io, stderr } = captureIo();
    expect(runCli(["report", "--input", bad], io)).toBe(1);
    expect(stderr.join("")).toMatch(/not valid JSON/);
  });

  it("exits 1 for JSON that is not a valid report", () => {
    const dir = tempDir();
    const bad = path.join(dir, "not-a-report.json");
    writeFileSync(
      bad,
      JSON.stringify({ schemaVersion: "something.else/v9", verdict: "MAYBE" }),
      "utf8",
    );
    const { io, stderr } = captureIo();
    expect(runCli(["report", "--input", bad], io)).toBe(1);
    expect(stderr.join("")).toMatch(/not a valid InstallScope report/);
  });

  it("exits 1 for an unwritable --out", () => {
    const reportPath = savedReport();
    const badOut = path.join(tempDir(), "missing-dir", "report.html");
    const { io, stderr } = captureIo();
    expect(
      runCli(
        ["report", "--input", reportPath, "--format", "html", "--out", badOut],
        io,
      ),
    ).toBe(1);
    expect(stderr.join("")).toMatch(/cannot write --out/);
  });

  it("exits 2 when --input is missing", () => {
    const { io, stderr } = captureIo();
    expect(runCli(["report"], io)).toBe(2);
    expect(stderr.join("")).toMatch(/requires --input/);
  });

  it("exits 2 for an invalid --format value", () => {
    const reportPath = savedReport();
    const { io, stderr } = captureIo();
    expect(
      runCli(["report", "--input", reportPath, "--format", "pdf"], io),
    ).toBe(2);
    expect(stderr.join("")).toMatch(/--format for "report"/);
  });
});

describe("installscope with an unknown subcommand", () => {
  it("exits 2", () => {
    const { io, stderr } = captureIo();
    expect(runCli(["frobnicate"], io)).toBe(2);
    expect(stderr.join("")).toMatch(/unknown subcommand/);
  });
});
