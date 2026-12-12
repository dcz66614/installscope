// P044-T006: pnpm resolver tests — UNKNOWN (fail-closed) cases
// (PROJECT_BOOK.md §5.2, §6.2, §6.4). Every fixture is synthetic, built
// in a fresh temp dir and removed afterwards. An UNKNOWN report must
// never carry a targetPath (enforced by the schema validator in the
// test helper) and must list at least one unknown reason.

import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  analyze,
  cleanupTempDirs,
  effectOf,
  packageJson,
  pnpmWorkspace,
  pnpmWorkspaceYaml,
  reasonRuleIds,
  tempDir,
  writeTree,
} from "./helpers.js";

afterEach(() => {
  cleanupTempDirs();
});

function expectUnknown(
  report: ReturnType<typeof analyze>,
  ruleId: string,
): void {
  expect(report.verdict).toBe("UNKNOWN");
  expect(report.targetKind).toBe("UNKNOWN");
  expect(report.targetPath).toBeUndefined();
  expect(report.unknownReasons.length).toBeGreaterThan(0);
  expect(reasonRuleIds(report)).toContain(ruleId);
}

describe("pnpm Python integration is UNKNOWN (§5.2)", () => {
  it("pyproject.toml at the workspace root", () => {
    const root = tempDir();
    writeTree(
      root,
      pnpmWorkspace({
        "pyproject.toml":
          '[project]\nname = "repo-py"\nversion = "0.1.0"\n',
      }),
    );
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    expectUnknown(report, "pnpm.python-integration");
    expect(report.unknownReasons.join(" ")).toMatch(/Python/i);
    expect(effectOf(report, path.join(root, "packages", "api", "package.json"))).toBe(
      "UNKNOWN",
    );
  });

  it("pylock.toml in a member package", () => {
    const root = tempDir();
    writeTree(
      root,
      pnpmWorkspace({ "packages/api/pylock.toml": "lock-version = '1.0'\n" }),
    );
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm install",
    });
    expectUnknown(report, "pnpm.python-integration");
  });

  it("python.enabled: true in pnpm-workspace.yaml", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml":
        'packages:\n  - "packages/*"\npython:\n  enabled: true\n',
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    expectUnknown(report, "pnpm.python-integration");
  });
});

describe("non-default shared lockfile is UNKNOWN (§6.2)", () => {
  it("sharedWorkspaceLockfile: false", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml": pnpmWorkspaceYaml(
        ["packages/*"],
        "sharedWorkspaceLockfile: false",
      ),
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    expectUnknown(report, "pnpm.shared-lockfile-disabled");
  });
});

describe("non-default install-layout keys are UNKNOWN (§6.2/§6.4, P1-1)", () => {
  function layoutWithYaml(yaml: string): string {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml": yaml,
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "packages/api/package.json": packageJson("@repo/api"),
    });
    return root;
  }

  it("virtual-store-dir: .custom-store (reviewer R1) reports UNKNOWN, never the default path", () => {
    const root = layoutWithYaml(
      'packages:\n  - "packages/*"\nvirtual-store-dir: .custom-store\n',
    );
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    expectUnknown(report, "pnpm.non-default-install-layout");
    expect(report.unknownReasons.join(" ")).toMatch(/virtual-store-dir/);
    // The default virtual store is never claimed as written.
    expect(
      report.fileEffects.some((e) =>
        e.path.endsWith(path.join("node_modules", ".pnpm")),
      ),
    ).toBe(false);
    expect(effectOf(report, path.join(root, "packages", "api", "package.json"))).toBe(
      "UNKNOWN",
    );
    expect(effectOf(report, path.join(root, "pnpm-lock.yaml"))).toBe("UNKNOWN");
  });

  it("node-linker: hoisted (no .pnpm virtual store at all) is UNKNOWN", () => {
    const root = layoutWithYaml(
      'packages:\n  - "packages/*"\nnode-linker: hoisted\n',
    );
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm install",
    });
    expectUnknown(report, "pnpm.non-default-install-layout");
    expect(report.unknownReasons.join(" ")).toMatch(/node-linker/);
  });

  it("modules-dir: libs/modules is UNKNOWN", () => {
    const root = layoutWithYaml(
      'packages:\n  - "packages/*"\nmodules-dir: libs/modules\n',
    );
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    expectUnknown(report, "pnpm.non-default-install-layout");
    expect(report.unknownReasons.join(" ")).toMatch(/modules-dir/);
  });

  it("an unrecognized key in pnpm-workspace.yaml is UNKNOWN, never silently dropped", () => {
    const root = layoutWithYaml(
      'packages:\n  - "packages/*"\nunknown-layout-key: true\n',
    );
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    expectUnknown(report, "pnpm.unknown-workspace-key");
    expect(report.unknownReasons.join(" ")).toMatch(/unknown-layout-key/);
  });

  it("shamefully-hoist: true is UNKNOWN (public hoisting changes the tree)", () => {
    const root = layoutWithYaml(
      'packages:\n  - "packages/*"\nshamefully-hoist: true\n',
    );
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm install",
    });
    expectUnknown(report, "pnpm.non-default-install-layout");
  });
});

describe("unprovable workspace membership is UNKNOWN", () => {
  it("negation glob in pnpm-workspace.yaml (one unsupported pattern fails the whole declaration)", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml":
        'packages:\n  - "packages/*"\n  - "!packages/api"\n',
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    expectUnknown(report, "discovery.unsupported-workspace-glob");
  });

  it("brace pattern in pnpm-workspace.yaml", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml": 'packages:\n  - "packages/{api,web}"\n',
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm install",
    });
    expectUnknown(report, "discovery.unsupported-workspace-glob");
  });

  it("cwd package matches none of the workspace patterns", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml": pnpmWorkspaceYaml(["apps/*"]),
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    expectUnknown(report, "pnpm.not-a-workspace-member");
  });

  it("cwd inside a workspace but outside any package", () => {
    const root = tempDir();
    writeTree(root, {
      "pnpm-workspace.yaml": pnpmWorkspaceYaml(["packages/*"]),
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const report = analyze({ cwd: root, command: "pnpm install" });
    expectUnknown(report, "discovery.cwd-inside-workspace-no-package");
  });

  it("no package.json anywhere on the ancestor chain", () => {
    const empty = tempDir();
    const report = analyze({ cwd: empty, command: "pnpm install" });
    expectUnknown(report, "pnpm.no-package");
  });

  it("unparseable pnpm-workspace.yaml", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml": "packages: [unclosed\n",
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    expectUnknown(report, "discovery.unparseable-pnpm-workspace-yaml");
  });
});

describe("missing global configuration is UNKNOWN (never guessed)", () => {
  it("pnpm add -g with an empty environment snapshot", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add -g ruff",
      environment: {},
    });
    expectUnknown(report, "pnpm.global-dirs-unknown");
    expect(report.fileEffects).toEqual([]);
  });

  it("pnpm update -g with an empty environment snapshot", () => {
    const report = analyze({
      cwd: tempDir(),
      command: "pnpm update -g ruff",
      environment: {},
    });
    expectUnknown(report, "pnpm.global-dirs-unknown");
  });
});

describe("unsupported flag combinations are UNKNOWN", () => {
  it("pnpm add -w with --ignore-workspace", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add -w zod --ignore-workspace",
    });
    expectUnknown(report, "pnpm.conflicting-scope");
  });

  it("pnpm install -w (the flag is only meaningful for add)", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm install -w",
    });
    expectUnknown(report, "pnpm.workspace-flag-unsupported");
  });

  it("pnpm update -w (the flag is only meaningful for add)", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm update -w",
    });
    expectUnknown(report, "pnpm.workspace-flag-unsupported");
  });
});

describe("parse failures degrade to UNKNOWN (never a guessed target)", () => {
  it("pnpm --filter is rejected by the parser", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add --filter @repo/api zod",
    });
    expectUnknown(report, "pnpm.filter-unsupported");
  });

  it("unknown flag --save-dev", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod --save-dev",
    });
    expectUnknown(report, "command.unknown-flag");
  });

  it("compound shell command", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod && pnpm install",
    });
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(report.unknownReasons.length).toBeGreaterThan(0);
  });

  it("a non-pnpm command handed to the pnpm resolver", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "npm install zod",
    });
    expectUnknown(report, "pnpm.not-a-pnpm-command");
  });

  it("pnpm add -g with --lockfile-only (parser rejects the combination)", () => {
    const report = analyze({
      cwd: tempDir(),
      command: "pnpm add -g ruff --lockfile-only",
      environment: { PNPM_HOME: "/tmp/x" },
    });
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(reasonRuleIds(report)).toContain("command.conflicting-scope");
  });
});
