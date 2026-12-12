// P044-T010: JSON report import (PROJECT_BOOK.md §11.2, §14).
//
// A report file produced by the CLI (`installscope analyze --format json`)
// can be loaded into the static UI and rendered. The file is parsed and
// validated with the FROZEN report validator (src/domain/schema.ts); an
// invalid file, or a report that claims a determinate target while
// carrying verdict UNKNOWN, is rejected with a plain-text error and
// never rendered. Imported content is rendered as React text (escaped
// by default) — never injected as HTML.

import { validateInstallScopeReport } from "../domain/schema.js";
import type { InstallScopeReportV1 } from "../domain/types.js";

export type ImportResult =
  | { ok: true; report: InstallScopeReportV1 }
  | { ok: false; error: string };

export function parseImportedReport(text: string): ImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "the file is not valid JSON" };
  }
  const validated = validateInstallScopeReport(parsed);
  if (!validated.ok) {
    return {
      ok: false,
      error: `the file is not a valid installscope.report/v1 report: ${validated.errors.join("; ")}`,
    };
  }
  return { ok: true, report: validated.value };
}
