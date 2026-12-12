// P044-T010: preset + import + tree-derivation unit tests.
//
// Presets are hand-written demo data, so every preset report must pass
// the FROZEN report validator — a preset that violates the UNKNOWN /
// DETERMINATE contract fails here, not in a user's browser.

import { describe, expect, it } from "vitest";
import { validateInstallScopeReport } from "../../src/domain/schema.js";
import { PRESETS, getPreset, presetForCommand } from "../../src/ui/presets.js";
import { parseImportedReport } from "../../src/ui/importReport.js";
import { deriveTreeNodes } from "../../src/ui/tree.js";

describe("presets", () => {
  it("every preset report passes the frozen report validator", () => {
    expect(PRESETS.length).toBe(5);
    for (const preset of PRESETS) {
      const validated = validateInstallScopeReport(preset.report);
      expect(validated.ok, `preset ${preset.id} failed validation`).toBe(true);
    }
  });

  it("DETERMINATE presets carry a target path and no unknown reasons", () => {
    for (const preset of PRESETS.filter(
      (p) => p.report.verdict === "DETERMINATE",
    )) {
      expect(preset.report.targetPath).toBeDefined();
      expect(preset.report.targetKind).not.toBe("UNKNOWN");
      expect(preset.report.unknownReasons).toEqual([]);
    }
  });

  it("the UNKNOWN preset carries no target path and non-empty causes", () => {
    const unknown = getPreset("compound-shell-unknown");
    expect(unknown).toBeDefined();
    expect(unknown?.report.verdict).toBe("UNKNOWN");
    expect(unknown?.report.targetKind).toBe("UNKNOWN");
    expect(unknown?.report.targetPath).toBeUndefined();
    expect(unknown?.report.unknownReasons.length).toBeGreaterThan(0);
    for (const entry of unknown?.report.paths ?? []) {
      if (entry.kind === "install-target") {
        expect(entry.path).toBeUndefined();
        expect(entry.status).toBe("UNKNOWN");
      }
    }
  });

  it("presetForCommand matches an exact preset command and nothing else", () => {
    expect(presetForCommand("pnpm add zod")?.id).toBe("pnpm-add-member");
    expect(presetForCommand("  pnpm add zod  ")?.id).toBe("pnpm-add-member");
    expect(presetForCommand("pnpm add react")).toBeUndefined();
    expect(presetForCommand("")).toBeUndefined();
  });

  it("switching preset changes command and layout together", () => {
    const a = getPreset("pnpm-add-member");
    const b = getPreset("uv-tool-install");
    expect(a?.command).not.toBe(b?.command);
    expect(a?.report.targetKind).toBe("WORKSPACE");
    expect(b?.report.targetKind).toBe("UV_TOOL_ENV");
    expect(a?.report.targetPath).not.toBe(b?.report.targetPath);
  });
});

describe("parseImportedReport", () => {
  it("accepts a valid CLI-produced report (round-tripped preset JSON)", () => {
    const preset = getPreset("uv-add-project");
    const parsed = parseImportedReport(JSON.stringify(preset?.report));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.report.verdict).toBe("DETERMINATE");
      expect(parsed.report.targetKind).toBe("PYTHON_PROJECT_ENV");
    }
  });

  it("rejects non-JSON input", () => {
    const parsed = parseImportedReport("not json {");
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toContain("not valid JSON");
  });

  it("rejects JSON that is not a valid report", () => {
    const parsed = parseImportedReport(
      JSON.stringify({ schemaVersion: "something-else" }),
    );
    expect(parsed.ok).toBe(false);
  });

  it("rejects an UNKNOWN report that smuggles in a targetPath", () => {
    const smuggled = {
      schemaVersion: "installscope.report/v1",
      verdict: "UNKNOWN",
      manager: "npm",
      action: "install",
      cwd: "/work/repo",
      targetKind: "UNKNOWN",
      targetPath: "/work/repo/node_modules",
      paths: [{ kind: "install-target", status: "UNKNOWN" }],
      fileEffects: [],
      reasons: [],
      unknownReasons: ["nope"],
      assumptions: [],
      analyzerVersion: "0.0.0",
    };
    const parsed = parseImportedReport(JSON.stringify(smuggled));
    expect(parsed.ok).toBe(false);
  });

  it("rejects a report carrying a forbidden key", () => {
    const preset = getPreset("pnpm-add-member");
    const withSecret = {
      ...(preset?.report ?? {}),
      confidence: 0.99,
    };
    const parsed = parseImportedReport(JSON.stringify(withSecret));
    expect(parsed.ok).toBe(false);
  });
});

describe("deriveTreeNodes", () => {
  it("marks the target, manifest, lockfile and anchors as touched", () => {
    const preset = getPreset("pnpm-add-member");
    const nodes = deriveTreeNodes(preset?.report as never);
    const byLabel = new Map(nodes.map((n) => [n.label, n]));
    expect(byLabel.get("Install tree")?.touched).toBe(true);
    expect(byLabel.get("Manifest")?.touched).toBe(true);
    expect(byLabel.get("Lockfile")?.touched).toBe(true);
    expect(byLabel.get("Workspace root")?.touched).toBe(true);
    expect(byLabel.get("Current package")?.touched).toBe(true);
  });

  it("UNKNOWN reports yield an unresolved target node with no path", () => {
    const preset = getPreset("compound-shell-unknown");
    const nodes = deriveTreeNodes(preset?.report as never);
    const target = nodes.find((n) => n.kind === "install-target");
    expect(target).toBeDefined();
    expect(target?.path).toBeUndefined();
    expect(target?.status).toBe("UNKNOWN");
    expect(nodes.every((n) => n.path !== "/work/repo/node_modules")).toBe(true);
  });
});
