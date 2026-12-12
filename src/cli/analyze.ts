// P044-T009: `installscope analyze` — run one analysis and emit the
// report as text or JSON (PROJECT_BOOK.md §7, §11.3).
//
// The CLI calls the frozen buildReport entry point; it never re-implements
// resolution. Exit code is 0 for both DETERMINATE and UNKNOWN — UNKNOWN
// is a valid product result, not an error. Anything that prevents an
// analysis from running at all (missing/unreadable cwd, unwritable
// --out, an internally invalid report) is a CliError and exits non-zero
// via main.ts. The ONLY file this command ever writes is the
// user-explicit --out path; the analyzed repository is never modified.

import { statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { validateInstallScopeReport } from "../domain/schema.js";
import type {
  InstallScopeInputV1,
  InstallScopeReportV1,
  Platform,
  ShellDialect,
} from "../domain/types.js";
import { buildReport } from "../report/buildReport.js";
import { CliError, type CliIo } from "./errors.js";
import { formatReportJson, formatReportText } from "./format.js";

export type AnalyzeFormat = "text" | "json";

export interface AnalyzeOptions {
  /** Working directory to analyze (resolved against the process cwd). */
  cwd: string;
  /** The single install command to explain. */
  command: string;
  shellDialect: ShellDialect;
  format: AnalyzeFormat;
  /** Optional explicit output file; the only write this command makes. */
  out?: string;
  /** Optional manager version (e.g. "10.0.0" for pnpm). */
  managerVersion?: string;
  /** Target platform of the paths (the machine the CLI runs on). */
  platform: Platform;
  /** Whitelisted environment snapshot (see ./environment.ts). */
  environment: Record<string, string>;
}

/** Resolve --cwd against the process cwd and prove it is a directory. */
export function resolveAnalyzeCwd(cwd: string): string {
  const resolved = path.resolve(cwd);
  let stat;
  try {
    stat = statSync(resolved);
  } catch {
    throw new CliError(
      1,
      `cwd "${cwd}" does not exist or cannot be read (resolved to ${resolved})`,
    );
  }
  if (!stat.isDirectory()) {
    throw new CliError(1, `cwd "${cwd}" is not a directory (${resolved})`);
  }
  return resolved;
}

export function buildAnalyzeInput(options: AnalyzeOptions): InstallScopeInputV1 {
  const cwd = resolveAnalyzeCwd(options.cwd);
  return {
    schemaVersion: "installscope.input/v1",
    cwd,
    command: options.command,
    shellDialect: options.shellDialect,
    platform: options.platform,
    ...(options.managerVersion !== undefined
      ? { managerVersion: options.managerVersion }
      : {}),
    environment: options.environment,
  };
}

/**
 * Run the analysis and emit the report. Returns the report (for callers
 * that need it, e.g. tests) and writes the rendered output to stdout or
 * to --out. Throws CliError (exit 1) when the analysis cannot run or
 * the output cannot be written; never exits 0 while failing to write
 * --out.
 */
export function runAnalyze(
  options: AnalyzeOptions,
  io: CliIo,
): InstallScopeReportV1 {
  const input = buildAnalyzeInput(options);
  const report = buildReport(input);
  const validated = validateInstallScopeReport(report);
  if (!validated.ok) {
    // buildReport validates internally, so this is an internal
    // inconsistency, not user input: fail loudly instead of emitting
    // an unvalidated report.
    throw new CliError(
      1,
      `internal error: the produced report failed schema validation (${validated.errors.join("; ")})`,
    );
  }
  const rendered =
    options.format === "json"
      ? formatReportJson(validated.value)
      : formatReportText(validated.value);
  if (options.out !== undefined) {
    writeReportOutput(options.out, rendered, io);
  } else {
    io.stdout(rendered);
  }
  return validated.value;
}

/** Write rendered output to the user-explicit --out path. */
export function writeReportOutput(
  out: string,
  rendered: string,
  io: CliIo,
): void {
  const resolved = path.resolve(out);
  try {
    writeFileSync(resolved, rendered, "utf8");
  } catch (error) {
    const detail =
      error instanceof Error && error.message.length > 0
        ? `: ${error.message}`
        : "";
    throw new CliError(
      1,
      `cannot write --out "${out}" (resolved to ${resolved})${detail}`,
    );
  }
  io.stderr(`installscope: wrote ${resolved}\n`);
}
