// P044-T009: CLI dispatcher — `installscope analyze | report | demo`
// (PROJECT_BOOK.md §11.3; IMPLEMENTATION_PLAN.md §5 "P044-T009").
//
// Exit-code contract (also documented in README.md):
//   0 — success. An UNKNOWN analysis verdict is a valid product result
//       and exits 0 with the verdict visible in the output.
//   1 — runtime failure: unreadable cwd, unreadable/malformed/invalid
//       report input, unwritable --out, demo fixture failure, or an
//       internal error. Never exits 0 while silently failing to write
//       --out.
//   2 — usage / argument error: unknown subcommand or flag, missing
//       required option, invalid --shell / --format value.
//
// The dispatcher never spawns a subprocess, never touches the network,
// and never writes to the analyzed repository: the only write any
// subcommand performs is the user-explicit --out path.

import { parseCliArgs, UsageError, type ParsedCliArgs } from "./args.js";
import { runAnalyze, type AnalyzeFormat } from "./analyze.js";
import { runDemo } from "./demo.js";
import { snapshotEnvironment } from "./environment.js";
import { CliError, type CliIo } from "./errors.js";
import { runReport, type ReportFormat } from "./reportCommand.js";
import type { Platform, ShellDialect } from "../domain/types.js";

export const HELP_TEXT = `InstallScope — explains where a package-manager install command would land (npm / pnpm / uv), without executing anything.

USAGE
  installscope analyze --cwd <path> --command "<command>" [--shell posix-simple|powershell-simple] [--format text|json] [--out <file>] [--manager-version <version>]
  installscope report --input <report.json> [--format text|json|html] [--out <file>]
  installscope demo
  installscope --help

SUBCOMMANDS
  analyze   Analyze one install command from a working directory and print
            the report (text by default, or JSON with --format json).
            The report is validated against the frozen schema before it is
            written. UNKNOWN is a valid result and exits 0.
  report    Re-render a saved report JSON file as text, JSON, or a static
            HTML page (no remote fonts or scripts; all input escaped).
  demo      Run the analysis over the built-in synthetic layouts from
            tests/fixtures and print a text summary.

OPTIONS
  --cwd <path>            Directory to analyze (analyze; default: current directory).
  --command "<command>"   The single install command to explain (analyze; required).
  --shell <dialect>       posix-simple (default) or powershell-simple.
  --format <format>       analyze: text (default) or json;
                          report: text (default), json, or html.
  --out <file>            Write the output to this file instead of stdout.
                          The only file any subcommand writes.
  --input <report.json>   Saved report JSON to re-render (report; required).
  --manager-version <v>   Manager version, e.g. "10.0.0" for pnpm (analyze; optional).
  --help, -h              Print this help.

EXIT CODES
  0  success (including an UNKNOWN analysis verdict)
  1  runtime failure: unreadable cwd/input, malformed report JSON,
     unwritable --out, demo fixture failure, internal error
  2  usage / argument error

EXAMPLES
  installscope analyze --cwd ./packages/api --command "pnpm add zod" --shell posix-simple
  installscope analyze --cwd ./apps/web --command "npm install -g @google/gemini-cli" --format json --out ./installscope-report.json
  installscope report --input ./installscope-report.json --format html --out ./installscope-report.html
  installscope demo
`;

function currentPlatform(): Platform {
  if (process.platform === "win32") return "win32";
  if (process.platform === "darwin") return "darwin";
  return "linux";
}

function requireFlag(
  parsed: ParsedCliArgs,
  name: string,
  subcommand: string,
): string {
  const value = parsed.flags[name];
  if (value === undefined) {
    throw new UsageError(
      `"installscope ${subcommand}" requires --${name} <value>`,
    );
  }
  return value;
}

function parseShellDialect(value: string): ShellDialect {
  if (value === "posix-simple" || value === "powershell-simple") {
    return value;
  }
  throw new UsageError(
    `--shell must be "posix-simple" or "powershell-simple" (got "${value}")`,
  );
}

function runAnalyzeCommand(
  parsed: ParsedCliArgs,
  io: CliIo,
  env: NodeJS.ProcessEnv,
): number {
  const command = requireFlag(parsed, "command", "analyze");
  const shell = parseShellDialect(parsed.flags["shell"] ?? "posix-simple");
  const formatRaw = parsed.flags["format"] ?? "text";
  if (formatRaw !== "text" && formatRaw !== "json") {
    throw new UsageError(
      `--format for "analyze" must be "text" or "json" (got "${formatRaw}")`,
    );
  }
  const format = formatRaw as AnalyzeFormat;
  runAnalyze(
    {
      cwd: parsed.flags["cwd"] ?? process.cwd(),
      command,
      shellDialect: shell,
      format,
      ...(parsed.flags["out"] !== undefined
        ? { out: parsed.flags["out"] }
        : {}),
      ...(parsed.flags["manager-version"] !== undefined
        ? { managerVersion: parsed.flags["manager-version"] }
        : {}),
      platform: currentPlatform(),
      environment: snapshotEnvironment(env),
    },
    io,
  );
  return 0;
}

function runReportCommand(parsed: ParsedCliArgs, io: CliIo): number {
  const input = requireFlag(parsed, "input", "report");
  const formatRaw = parsed.flags["format"] ?? "text";
  if (formatRaw !== "text" && formatRaw !== "json" && formatRaw !== "html") {
    throw new UsageError(
      `--format for "report" must be "text", "json", or "html" (got "${formatRaw}")`,
    );
  }
  const format = formatRaw as ReportFormat;
  runReport(
    {
      input,
      format,
      ...(parsed.flags["out"] !== undefined
        ? { out: parsed.flags["out"] }
        : {}),
    },
    io,
  );
  return 0;
}

export interface RunCliDeps {
  /** Process environment mapping (defaults to process.env). */
  env?: NodeJS.ProcessEnv;
}

/**
 * Run the CLI for an argv array (without the node / script entries).
 * Returns the process exit code; all output goes through `io` so tests
 * can capture it. Usage errors exit 2, runtime failures exit 1.
 */
export function runCli(
  argv: readonly string[],
  io: CliIo,
  deps: RunCliDeps = {},
): number {
  try {
    const parsed = parseCliArgs(argv);
    if (parsed.command === "help") {
      io.stdout(HELP_TEXT);
      return 0;
    }
    const env = deps.env ?? process.env;
    if (parsed.command === "analyze") {
      return runAnalyzeCommand(parsed, io, env);
    }
    if (parsed.command === "report") {
      return runReportCommand(parsed, io);
    }
    return runDemo(io);
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`installscope: ${error.message}\n`);
      io.stderr(`Run "installscope --help" for usage.\n`);
      return 2;
    }
    if (error instanceof CliError) {
      io.stderr(`installscope: ${error.message}\n`);
      return error.exitCode;
    }
    const detail =
      error instanceof Error && error.message.length > 0
        ? `: ${error.message}`
        : "";
    io.stderr(`installscope: internal error${detail}\n`);
    return 1;
  }
}

/**
 * Real entry point (called by bin/installscope.js): wires the process
 * stdio and sets process.exitCode instead of calling process.exit, so
 * pending stdout flushes are not cut off.
 */
export function main(argv: readonly string[] = process.argv.slice(2)): void {
  const code = runCli(argv, {
    stdout: (text: string) => process.stdout.write(text),
    stderr: (text: string) => process.stderr.write(text),
  });
  process.exitCode = code;
}
