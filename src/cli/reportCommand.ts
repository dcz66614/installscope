// P044-T009: `installscope report` — re-render a saved report file as
// text, JSON, or a static HTML page (PROJECT_BOOK.md §11.3).
//
// The input file is read as JSON and validated against the frozen
// report schema before anything is rendered: a malformed file, a
// non-report JSON value, or a report that fails validation exits 1 with
// the concrete errors listed — it is never rendered as if it were a
// valid report. The HTML renderer (see ./format.ts) escapes every
// user-controlled string and loads no remote resource.

import { readFileSync } from "node:fs";
import { validateInstallScopeReport } from "../domain/schema.js";
import type { InstallScopeReportV1 } from "../domain/types.js";
import { formatReportJson, formatReportText, renderReportHtml } from "./format.js";
import { CliError, type CliIo } from "./errors.js";
import { writeReportOutput } from "./analyze.js";

export type ReportFormat = "text" | "json" | "html";

export interface ReportOptions {
  /** Path of the saved report JSON file. */
  input: string;
  format: ReportFormat;
  /** Optional explicit output file; the only write this command makes. */
  out?: string;
}

/** Read and validate a saved report file. Throws CliError (exit 1). */
export function loadReport(input: string): InstallScopeReportV1 {
  let raw: string;
  try {
    raw = readFileSync(input, "utf8");
  } catch (error) {
    const detail =
      error instanceof Error && error.message.length > 0
        ? `: ${error.message}`
        : "";
    throw new CliError(
      1,
      `cannot read --input "${input}"${detail}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    const detail =
      error instanceof Error && error.message.length > 0
        ? `: ${error.message}`
        : "";
    throw new CliError(
      1,
      `--input "${input}" is not valid JSON${detail}`,
    );
  }
  const validated = validateInstallScopeReport(parsed);
  if (!validated.ok) {
    throw new CliError(
      1,
      `--input "${input}" is not a valid InstallScope report (${validated.errors.join("; ")})`,
    );
  }
  return validated.value;
}

/**
 * Render a saved report. Returns the report and writes the rendered
 * output to stdout or to --out. Throws CliError (exit 1) on any input
 * or output failure.
 */
export function runReport(
  options: ReportOptions,
  io: CliIo,
): InstallScopeReportV1 {
  const report = loadReport(options.input);
  const rendered =
    options.format === "json"
      ? formatReportJson(report)
      : options.format === "html"
        ? renderReportHtml(report)
        : formatReportText(report);
  if (options.out !== undefined) {
    writeReportOutput(options.out, rendered, io);
  } else {
    io.stdout(rendered);
  }
  return report;
}
