// P044-T009: argument-parsing tests (src/cli/args.ts).
import { describe, expect, it } from "vitest";
import { parseCliArgs, UsageError } from "../../src/cli/args.js";

function throwsUsage(argv: string[]): string {
  try {
    parseCliArgs(argv);
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    return (error as Error).message;
  }
  throw new Error(`expected UsageError for argv: ${JSON.stringify(argv)}`);
}

describe("parseCliArgs", () => {
  it("parses analyze with long flags", () => {
    const parsed = parseCliArgs([
      "analyze",
      "--cwd",
      "./packages/api",
      "--command",
      "pnpm add zod",
      "--shell",
      "posix-simple",
      "--format",
      "json",
      "--out",
      "./report.json",
    ]);
    expect(parsed.command).toBe("analyze");
    expect(parsed.help).toBe(false);
    expect(parsed.flags).toEqual({
      cwd: "./packages/api",
      command: "pnpm add zod",
      shell: "posix-simple",
      format: "json",
      out: "./report.json",
    });
  });

  it("parses --flag=value form", () => {
    const parsed = parseCliArgs([
      "report",
      "--input=./report.json",
      "--format=html",
    ]);
    expect(parsed.command).toBe("report");
    expect(parsed.flags).toEqual({ input: "./report.json", format: "html" });
  });

  it("parses demo with no flags", () => {
    const parsed = parseCliArgs(["demo"]);
    expect(parsed.command).toBe("demo");
    expect(parsed.flags).toEqual({});
  });

  it("parses --manager-version for analyze", () => {
    const parsed = parseCliArgs([
      "analyze",
      "--command",
      "pnpm add zod",
      "--manager-version",
      "10.0.0",
    ]);
    expect(parsed.flags["manager-version"]).toBe("10.0.0");
  });

  it("treats --help as help, before or after a subcommand", () => {
    expect(parseCliArgs(["--help"]).command).toBe("help");
    expect(parseCliArgs(["-h"]).command).toBe("help");
    expect(parseCliArgs(["analyze", "--help"]).command).toBe("help");
    expect(parseCliArgs([]).command).toBe("help");
  });

  it("rejects an unknown subcommand", () => {
    expect(throwsUsage(["frobnicate"])).toMatch(/unknown subcommand/);
  });

  it("rejects a second positional argument", () => {
    expect(throwsUsage(["analyze", "report"])).toMatch(/unexpected argument/);
  });

  it("rejects an unknown flag", () => {
    expect(throwsUsage(["analyze", "--nope", "x"])).toMatch(
      /unknown flag "--nope"/,
    );
  });

  it("rejects a single-dash flag other than -h", () => {
    expect(throwsUsage(["analyze", "-x"])).toMatch(/unknown flag "-x"/);
  });

  it("rejects a flag with a missing value", () => {
    expect(throwsUsage(["analyze", "--command"])).toMatch(
      /--command requires a non-empty value/,
    );
  });

  it("rejects an empty flag value", () => {
    expect(throwsUsage(["analyze", "--command="])).toMatch(
      /--command requires a non-empty value/,
    );
  });

  it("rejects a duplicated flag", () => {
    expect(
      throwsUsage(["analyze", "--format", "text", "--format", "json"]),
    ).toMatch(/--format was given more than once/);
  });

  it("rejects a flag the subcommand does not accept", () => {
    expect(throwsUsage(["demo", "--out", "x"])).toMatch(
      /--out is not accepted by "installscope demo"/,
    );
    expect(throwsUsage(["report", "--command", "pnpm add zod"])).toMatch(
      /--command is not accepted by "installscope report"/,
    );
  });

  it('rejects "--" (no positional arguments exist)', () => {
    expect(throwsUsage(["analyze", "--"])).toMatch(/"--" is not supported/);
  });
});
