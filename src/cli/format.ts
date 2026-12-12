// P044-T009: report renderers — text, JSON, HTML
// (PROJECT_BOOK.md §11.2–11.3, §12.1, §14).
//
// All three renderers are pure functions of an InstallScopeReportV1.
// The JSON renderer emits the validated report verbatim (pretty-printed).
// The HTML renderer builds a static page with inline CSS only: no remote
// fonts, no remote scripts, no external resources of any kind, and every
// user-controlled string (cwd, paths, rule messages, unknown reasons,
// assumptions) is HTML-escaped as text — a report must never be able to
// inject markup or script, however hostile the analyzed command was.

import type { InstallScopeReportV1 } from "../domain/types.js";

/** Escape a string for use as HTML text content (and attribute values). */
export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Canonical JSON rendering of a validated report. */
export function formatReportJson(report: InstallScopeReportV1): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

/**
 * One-screen text rendering. Field order and labels mirror the worked
 * example in PROJECT_BOOK.md §12.1 (VERDICT / MANAGER / ACTION /
 * WORKSPACE ROOT / PACKAGE ROOT / TARGET / MANIFEST / LOCKFILE /
 * REASON). Sections that carry no information are omitted (TARGET and
 * TARGET PATH only on DETERMINATE; WORKSPACE / PACKAGE ROOT only when
 * proven); UNKNOWN REASONS is shown only on UNKNOWN reports, where the
 * schema guarantees it is non-empty.
 */
export function formatReportText(report: InstallScopeReportV1): string {
  const lines: string[] = [];
  lines.push(`VERDICT: ${report.verdict}`);
  lines.push(`MANAGER: ${report.manager}`);
  lines.push(`ACTION: ${report.action}`);
  lines.push(`CWD: ${report.cwd}`);
  if (report.workspaceRoot !== undefined) {
    lines.push(`WORKSPACE ROOT: ${report.workspaceRoot}`);
  }
  if (report.packageRoot !== undefined) {
    lines.push(`PACKAGE ROOT: ${report.packageRoot}`);
  }
  if (report.verdict === "DETERMINATE") {
    lines.push(`TARGET: ${report.targetKind}`);
    lines.push(`TARGET PATH: ${report.targetPath as string}`);
  } else {
    lines.push(`TARGET: UNKNOWN`);
  }
  lines.push("PATHS:");
  for (const entry of report.paths) {
    const at = entry.path !== undefined ? entry.path : "(no path)";
    lines.push(`  ${entry.kind}: ${at} (${entry.status})`);
  }
  lines.push("FILE EFFECTS:");
  if (report.fileEffects.length === 0) {
    lines.push("  (none)");
  } else {
    for (const effect of report.fileEffects) {
      lines.push(`  ${effect.effect} ${effect.path} - ${effect.reason}`);
    }
  }
  lines.push("REASONS:");
  if (report.reasons.length === 0) {
    lines.push("  (none)");
  } else {
    for (const reason of report.reasons) {
      lines.push(`  [${reason.ruleId}] ${reason.message}`);
      if (reason.evidencePaths.length > 0) {
        lines.push(`    evidence: ${reason.evidencePaths.join(", ")}`);
      }
    }
  }
  if (report.verdict === "UNKNOWN") {
    lines.push("UNKNOWN REASONS:");
    for (const unknownReason of report.unknownReasons) {
      lines.push(`  - ${unknownReason}`);
    }
  }
  if (report.assumptions.length > 0) {
    lines.push("ASSUMPTIONS:");
    for (const assumption of report.assumptions) {
      lines.push(`  - ${assumption}`);
    }
  }
  lines.push(
    `ANALYZER: ${report.analyzerVersion} (${report.schemaVersion})`,
  );
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

function htmlPathsRows(report: InstallScopeReportV1): string {
  return report.paths
    .map(
      (entry) =>
        `        <tr><td>${escapeHtml(entry.kind)}</td><td>${entry.path !== undefined ? escapeHtml(entry.path) : "<em>(no path)</em>"}</td><td>${escapeHtml(entry.status)}</td></tr>`,
    )
    .join("\n");
}

function htmlEffectsRows(report: InstallScopeReportV1): string {
  if (report.fileEffects.length === 0) {
    return `        <tr><td colspan="3"><em>No file effects recorded.</em></td></tr>`;
  }
  return report.fileEffects
    .map(
      (effect) =>
        `        <tr><td>${escapeHtml(effect.effect)}</td><td>${escapeHtml(effect.path)}</td><td>${escapeHtml(effect.reason)}</td></tr>`,
    )
    .join("\n");
}

function htmlReasonsList(report: InstallScopeReportV1): string {
  if (report.reasons.length === 0) {
    return "      <p><em>No derivation reasons recorded.</em></p>";
  }
  const items = report.reasons
    .map((reason) => {
      const evidence =
        reason.evidencePaths.length > 0
          ? `<br><span class="evidence">evidence: ${reason.evidencePaths.map((p) => escapeHtml(p)).join(", ")}</span>`
          : "";
      return `        <li><code>${escapeHtml(reason.ruleId)}</code> ${escapeHtml(reason.message)}${evidence}</li>`;
    })
    .join("\n");
  return `      <ol>\n${items}\n      </ol>`;
}

function htmlUnknownList(report: InstallScopeReportV1): string {
  const items = report.unknownReasons
    .map((reason) => `        <li>${escapeHtml(reason)}</li>`)
    .join("\n");
  return `      <ul>\n${items}\n      </ul>`;
}

function htmlAssumptionsList(report: InstallScopeReportV1): string {
  const items = report.assumptions
    .map((assumption) => `        <li>${escapeHtml(assumption)}</li>`)
    .join("\n");
  return `      <ul>\n${items}\n      </ul>`;
}

/**
 * Render a report as a single static HTML page. Inline `<style>` only;
 * no `<script>`, no `<link>`, no remote font, no external resource.
 * Every interpolated value passes through escapeHtml.
 */
export function renderReportHtml(report: InstallScopeReportV1): string {
  const verdictClass =
    report.verdict === "DETERMINATE" ? "verdict-ok" : "verdict-unknown";
  const targetBlock =
    report.verdict === "DETERMINATE"
      ? `<p><strong>Target:</strong> ${escapeHtml(report.targetKind)}<br><strong>Target path:</strong> <code>${escapeHtml(report.targetPath as string)}</code></p>`
      : `<p><strong>Target:</strong> UNKNOWN — no install target could be proven. No determinate path is claimed.</p>`;
  const workspaceBlock =
    report.workspaceRoot !== undefined
      ? `<p><strong>Workspace root:</strong> <code>${escapeHtml(report.workspaceRoot)}</code></p>`
      : "";
  const packageBlock =
    report.packageRoot !== undefined
      ? `<p><strong>Package root:</strong> <code>${escapeHtml(report.packageRoot)}</code></p>`
      : "";
  const unknownSection =
    report.verdict === "UNKNOWN"
      ? `    <section>
      <h2>Why the target is unknown</h2>
${htmlUnknownList(report)}
    </section>`
      : "";
  const assumptionsSection =
    report.assumptions.length > 0
      ? `    <section>
      <h2>Assumptions</h2>
${htmlAssumptionsList(report)}
    </section>`
      : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>InstallScope report — ${escapeHtml(report.verdict)}</title>
<style>
body { font-family: system-ui, sans-serif; margin: 2rem auto; max-width: 72rem; padding: 0 1rem; line-height: 1.5; color: #1a1a1a; background: #fff; }
h1 { font-size: 1.4rem; }
h2 { font-size: 1.1rem; margin-top: 2rem; border-bottom: 1px solid #ccc; padding-bottom: 0.25rem; }
table { border-collapse: collapse; width: 100%; }
th, td { border: 1px solid #ccc; padding: 0.4rem 0.6rem; text-align: left; vertical-align: top; }
th { background: #f0f0f0; }
code { background: #f0f0f0; padding: 0 0.25rem; overflow-wrap: anywhere; }
.verdict-ok { color: #14532d; }
.verdict-unknown { color: #7c2d12; }
.evidence { color: #555; font-size: 0.9rem; }
.note { color: #555; font-size: 0.9rem; }
</style>
</head>
<body>
  <main>
    <h1>InstallScope report</h1>
    <p class="note">Read-only scope explanation: nothing was installed, executed, or modified. This report explains where an install command would land; it is not a safety scan or an execution guarantee.</p>
    <section>
      <h2 class="${verdictClass}">Verdict: ${escapeHtml(report.verdict)}</h2>
      <p><strong>Manager:</strong> ${escapeHtml(report.manager)}<br><strong>Action:</strong> ${escapeHtml(report.action)}<br><strong>Working directory:</strong> <code>${escapeHtml(report.cwd)}</code></p>
${workspaceBlock}${packageBlock}
${targetBlock}
    </section>
    <section>
      <h2>Paths</h2>
      <table>
        <thead><tr><th>Kind</th><th>Path</th><th>Status</th></tr></thead>
        <tbody>
${htmlPathsRows(report)}
        </tbody>
      </table>
    </section>
    <section>
      <h2>File effects</h2>
      <table>
        <thead><tr><th>Effect</th><th>Path</th><th>Reason</th></tr></thead>
        <tbody>
${htmlEffectsRows(report)}
        </tbody>
      </table>
    </section>
    <section>
      <h2>Derivation</h2>
${htmlReasonsList(report)}
    </section>
${unknownSection}
${assumptionsSection}
    <section>
      <h2>Provenance</h2>
      <p class="note">Schema: <code>${escapeHtml(report.schemaVersion)}</code> &middot; Analyzer: <code>${escapeHtml(report.analyzerVersion)}</code></p>
    </section>
  </main>
</body>
</html>
`;
}
