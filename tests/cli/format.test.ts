// P044-T009: report renderer tests (src/cli/format.ts).
//
// Text/JSON assertions run against real buildReport output on synthetic
// layouts; the HTML escaping assertions run against a hand-built valid
// report carrying hostile strings in every user-controlled field, so the
// test proves the renderer escapes rather than the analyzer sanitizes.
import { afterEach, describe, expect, it } from "vitest";
import {
  escapeHtml,
  formatReportJson,
  formatReportText,
  renderReportHtml,
} from "../../src/cli/format.js";
import { validateInstallScopeReport } from "../../src/domain/schema.js";
import type { InstallScopeReportV1 } from "../../src/domain/types.js";
import { buildReport } from "../../src/report/buildReport.js";
import {
  cleanupTempDirs,
  pnpmWorkspace,
  tempDir,
  writeTree,
} from "./helpers.js";

afterEach(() => {
  cleanupTempDirs();
});

function analyzePnpmMember(): InstallScopeReportV1 {
  const root = tempDir();
  writeTree(root, pnpmWorkspace());
  return buildReport({
    schemaVersion: "installscope.input/v1",
    cwd: `${root}/packages/api`,
    command: "pnpm add zod",
    shellDialect: "posix-simple",
    platform: "linux",
    managerVersion: "10.0.0",
    environment: {},
  });
}

function analyzeCompoundShell(): InstallScopeReportV1 {
  const root = tempDir();
  writeTree(root, pnpmWorkspace());
  return buildReport({
    schemaVersion: "installscope.input/v1",
    cwd: root,
    command: "cd packages/api && pnpm add zod",
    shellDialect: "posix-simple",
    platform: "linux",
    managerVersion: "10.0.0",
    environment: {},
  });
}

/** A schema-valid report whose user-controlled strings are hostile. */
function maliciousReport(): InstallScopeReportV1 {
  const report: InstallScopeReportV1 = {
    schemaVersion: "installscope.report/v1",
    verdict: "UNKNOWN",
    manager: "unknown",
    action: "parse",
    cwd: '/tmp/<script>alert("cwd")</script>',
    targetKind: "UNKNOWN",
    paths: [
      {
        kind: 'weird"><img src=x onerror=alert(1)>',
        path: "/tmp/<svg onload=alert(2)>",
        status: "UNKNOWN",
      },
    ],
    fileEffects: [
      {
        path: "/tmp/<b>bold</b>.json",
        effect: "UNKNOWN",
        reason: 'cannot prove anything about "<iframe src=x>"',
      },
    ],
    reasons: [
      {
        ruleId: 'rule"><script>alert(3)</script>',
        message: 'unsupported package manager "<script>alert(4)</script>"',
        evidencePaths: ["/tmp/<img src=y onerror=alert(5)>"],
      },
    ],
    unknownReasons: ["<script>alert(6)</script> must not execute — it's inert as text"],
    assumptions: ["<a href=\"javascript:alert(7)\">click</a>"],
    analyzerVersion: "0.0.0",
  };
  const validated = validateInstallScopeReport(report);
  expect(validated.ok).toBe(true);
  return report;
}

describe("escapeHtml", () => {
  it("escapes all five HTML-special characters", () => {
    expect(escapeHtml(`<&"' >`)).toBe("&lt;&amp;&quot;&#39; &gt;");
  });
});

describe("formatReportText", () => {
  it("renders a DETERMINATE report with the §12.1 labels", () => {
    const report = analyzePnpmMember();
    expect(report.verdict).toBe("DETERMINATE");
    const text = formatReportText(report);
    expect(text).toContain("VERDICT: DETERMINATE");
    expect(text).toContain("MANAGER: pnpm");
    expect(text).toContain("ACTION: add dependency");
    expect(text).toContain("TARGET: WORKSPACE");
    expect(text).toContain("TARGET PATH:");
    expect(text).toContain("node_modules/.pnpm");
    expect(text).toContain("WILL_WRITE");
    expect(text).toContain("packages/api/package.json");
    expect(text).toContain("MAY_WRITE");
    expect(text).toContain("pnpm-lock.yaml");
    expect(text).not.toContain("UNKNOWN REASONS:");
  });

  it("renders an UNKNOWN report with reasons and no target path", () => {
    const report = analyzeCompoundShell();
    expect(report.verdict).toBe("UNKNOWN");
    const text = formatReportText(report);
    expect(text).toContain("VERDICT: UNKNOWN");
    expect(text).toContain("TARGET: UNKNOWN");
    expect(text).not.toContain("TARGET PATH:");
    expect(text).toContain("UNKNOWN REASONS:");
    expect(text).toContain("compound");
  });
});

describe("formatReportJson", () => {
  it("round-trips through the frozen validator", () => {
    const report = analyzePnpmMember();
    const parsed = JSON.parse(formatReportJson(report)) as unknown;
    expect(parsed).toEqual(report);
    expect(validateInstallScopeReport(parsed).ok).toBe(true);
  });
});

describe("renderReportHtml", () => {
  it("renders a DETERMINATE report as a static page", () => {
    const report = analyzePnpmMember();
    const html = renderReportHtml(report);
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("Verdict: DETERMINATE");
    expect(html).toContain("node_modules/.pnpm");
    expect(html).toContain("WILL_WRITE");
  });

  it("renders an UNKNOWN report without claiming a target", () => {
    const report = analyzeCompoundShell();
    const html = renderReportHtml(report);
    expect(html).toContain("Verdict: UNKNOWN");
    expect(html).toContain("no install target could be proven");
    expect(html).toContain("Why the target is unknown");
  });

  it("loads no remote resource and contains no script element", () => {
    const html = renderReportHtml(analyzePnpmMember());
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<link");
    expect(html).not.toContain("http://");
    expect(html).not.toContain("https://");
    expect(html).not.toContain("@import");
    expect(html).toContain("<style>");
  });

  it("escapes a hostile command string in every user-controlled field", () => {
    const html = renderReportHtml(maliciousReport());
    // No raw markup from any hostile string may survive.
    for (const raw of [
      "<script>",
      "<img",
      "<svg",
      "<b>",
      "<iframe",
      "<a href",
    ]) {
      expect(html).not.toContain(raw);
    }
    // The escaped forms are present as visible text instead (the
    // "javascript:" text itself is inert once its tag is escaped).
    expect(html).toContain("&lt;script&gt;alert(3)&lt;/script&gt;");
    expect(html).toContain("&lt;script&gt;alert(4)&lt;/script&gt;");
    expect(html).toContain("&lt;script&gt;alert(6)&lt;/script&gt;");
    expect(html).toContain("&lt;svg onload=alert(2)&gt;");
    expect(html).toContain(
      "&lt;a href=&quot;javascript:alert(7)&quot;&gt;click&lt;/a&gt;",
    );
    expect(html).toContain("&quot;");
    expect(html).toContain("&#39;");
    // The page itself is still well-formed: exactly one html root.
    expect(html.match(/<html/g)?.length).toBe(1);
    expect(html).toContain("</html>");
  });
});
