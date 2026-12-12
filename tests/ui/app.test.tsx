// P044-T010: UI tests (PROJECT_BOOK.md §8; IMPLEMENTATION_PLAN.md §5 "P044-T010").
//
// No new test dependencies were added (package.json is frozen for this
// task), so there is no jsdom or @testing-library/react in the tree.
// Tests render with react-dom/server `renderToString` under the default
// node Vitest environment and assert on the resulting HTML string.
// That still exercises the real components, the escaping behaviour
// (React escapes text by default), and the UNKNOWN hard rule — no
// determinate target path or determinate edge may appear in an UNKNOWN
// render.

import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App } from "../../src/ui/App.js";
import { LandingDiagram } from "../../src/ui/LandingDiagram.js";
import { DirectoryTree } from "../../src/ui/DirectoryTree.js";
import { EffectsCards } from "../../src/ui/EffectsCards.js";
import { ReasonsChain } from "../../src/ui/ReasonsChain.js";
import { getPreset } from "../../src/ui/presets.js";
import type { InstallScopeReportV1 } from "../../src/domain/types.js";

function presetReport(id: string): InstallScopeReportV1 {
  const preset = getPreset(id);
  if (preset === undefined) throw new Error(`no preset ${id}`);
  return preset.report;
}

describe("App: DETERMINATE preset", () => {
  it("renders the target kind and absolute target path", () => {
    const html = renderToString(<App />);
    expect(html).toContain("DETERMINATE");
    expect(html).toContain("Workspace install");
    expect(html).toContain("/work/repo/node_modules/.pnpm");
    expect(html).toContain("pnpm add zod");
    expect(html).toContain("/work/repo/packages/api");
  });

  it("renders the landing diagram with a determinate target node", () => {
    const report = presetReport("pnpm-add-member");
    const html = renderToString(
      <LandingDiagram report={report} commandText="pnpm add zod" />,
    );
    expect(html).toContain('data-testid="landing-target-path"');
    expect(html).toContain("/work/repo/node_modules/.pnpm");
    expect(html).toContain("diagram-edge--determinate");
    expect(html).not.toContain("Unresolved target");
  });

  it("renders side-effect cards with text effect labels", () => {
    const report = presetReport("pnpm-add-member");
    const html = renderToString(
      <EffectsCards effects={report.fileEffects} targetPath={report.targetPath} />,
    );
    expect(html).toContain("WILL_WRITE — will write");
    expect(html).toContain("MAY_WRITE — may write");
    expect(html).toContain("/work/repo/packages/api/package.json");
    expect(html).toContain("/work/repo/pnpm-lock.yaml");
    expect(html).toContain("Manifest");
    expect(html).toContain("Lockfile");
  });

  it("renders the reasons chain with rule IDs, messages and evidence", () => {
    const report = presetReport("pnpm-add-member");
    const html = renderToString(<ReasonsChain report={report} />);
    expect(html).toContain("pnpm.workspace-member-add");
    expect(html).toContain("pnpm.shared-lockfile");
    expect(html).toContain("/work/repo/pnpm-workspace.yaml");
    expect(html).toContain("None — the install target was determined");
  });

  it("renders the directory tree with touched nodes marked in scope", () => {
    const report = presetReport("pnpm-add-member");
    const html = renderToString(<DirectoryTree report={report} />);
    expect(html).toContain("Workspace root");
    expect(html).toContain("Current package");
    expect(html).toContain("/work/repo/node_modules/.pnpm");
    expect(html).toContain("in scope");
  });
});

describe("App: UNKNOWN preset", () => {
  it("shows an explicit unresolved target and NO determinate path", () => {
    const report = presetReport("compound-shell-unknown");
    const html = renderToString(
      <LandingDiagram report={report} commandText="cd packages/api && pnpm add zod" />,
    );
    expect(html).toContain("Unresolved target — UNKNOWN");
    expect(html).toContain("diagram-edge--blocked");
    expect(html).toContain("cannot resolve");
    // Hard rule: no determinate target node, no determinate edge into it.
    expect(html).not.toContain('data-testid="landing-target-path"');
    expect(html).not.toContain("/work/repo/node_modules");
    expect(html).not.toContain("/work/repo/packages/api/package.json");
  });

  it("lists the unknown causes and renders no file-effect writes", () => {
    const report = presetReport("compound-shell-unknown");
    const reasonsHtml = renderToString(<ReasonsChain report={report} />);
    expect(reasonsHtml).toContain("shell.compound-command");
    expect(reasonsHtml).toContain(
      "compound shell command is outside the supported grammar",
    );
    expect(reasonsHtml).toContain(
      "pass the effective cwd separately and provide only the package-manager command",
    );
    const effectsHtml = renderToString(
      <EffectsCards effects={report.fileEffects} targetPath={report.targetPath} />,
    );
    expect(effectsHtml).toContain("No file effects could be determined");
    expect(effectsHtml).not.toContain("effect-card");
  });

  it("directory tree shows an unresolved node, never a fake path", () => {
    const report = presetReport("compound-shell-unknown");
    const html = renderToString(<DirectoryTree report={report} />);
    expect(html).toContain("unresolved — no path determined");
    expect(html).not.toContain("/work/repo/node_modules");
  });
});

describe("App: escaping", () => {
  it("renders hostile report content as escaped text, never as markup", () => {
    const hostile: InstallScopeReportV1 = {
      schemaVersion: "installscope.report/v1",
      verdict: "DETERMINATE",
      manager: "npm",
      action: "install",
      cwd: "/work/repo/<script>alert(1)</script>",
      workspaceRoot: "/work/repo",
      packageRoot: "/work/repo",
      targetKind: "PROJECT_LOCAL",
      targetPath: "/work/repo/node_modules",
      paths: [
        { kind: "workspace-root", path: "/work/repo", status: "DETERMINATE" },
        {
          kind: "install-target",
          path: "/work/repo/node_modules",
          status: "DETERMINATE",
        },
      ],
      fileEffects: [
        {
          path: "/work/repo/package.json",
          effect: "WILL_WRITE",
          reason: "<img src=x onerror=alert(2)>",
        },
      ],
      reasons: [
        {
          ruleId: "xss.probe",
          message: "\"><svg onload=alert(3)>",
          evidencePaths: [],
        },
      ],
      unknownReasons: [],
      assumptions: [],
      analyzerVersion: "0.0.0",
    };
    const html = renderToString(
      <LandingDiagram report={hostile} commandText={"npm install <b>evil</b>"} />,
    );
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<svg onload");
    expect(html).not.toContain("<b>evil</b>");
    // The escaped forms must be present as text. The hostile cwd is
    // rendered by the directory tree (the diagram shows the workspace
    // root as the scope node), so check both renders.
    const treeHtml = renderToString(<DirectoryTree report={hostile} />);
    expect(treeHtml).not.toContain("<script>alert(1)</script>");
    expect(treeHtml).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;b&gt;evil&lt;/b&gt;");
    const effectsHtml = renderToString(
      <EffectsCards effects={hostile.fileEffects} targetPath={hostile.targetPath} />,
    );
    expect(effectsHtml).not.toContain("<img src=x");
    expect(effectsHtml).toContain("&lt;img src=x");
    const reasonsHtml = renderToString(<ReasonsChain report={hostile} />);
    expect(reasonsHtml).not.toContain("<svg onload");
    expect(reasonsHtml).toContain("&lt;svg onload=alert(3)&gt;");
  });
});

describe("App: input bar and presets", () => {
  it("renders cwd, command and shell-dialect controls", () => {
    const html = renderToString(<App />);
    expect(html).toContain('id="input-cwd"');
    expect(html).toContain('id="input-command"');
    expect(html).toContain('id="input-dialect"');
    expect(html).toContain("posix-simple");
    expect(html).toContain("powershell-simple");
    expect(html).toContain("Manager version source:");
  });

  it("lists every preset as a keyboard-operable button", () => {
    const html = renderToString(<App />);
    for (const label of [
      "pnpm workspace member",
      "npm global install",
      "uv project dependency",
      "uv tool install",
      "Compound shell command",
    ]) {
      expect(html).toContain(label);
    }
    expect(html).toContain("Import a JSON report");
    expect(html).toContain('type="file"');
  });
});
