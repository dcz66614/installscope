// P044-T006: pnpm resolver tests — DETERMINATE cases (PROJECT_BOOK.md
// §6.2, §12.1). Every fixture is synthetic, built in a fresh temp dir
// and removed afterwards; the resolver is pure, so no fixture file may
// change during analysis (asserted in the last test).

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
  snapshotTree,
  tempDir,
  writeTree,
} from "./helpers.js";

afterEach(() => {
  cleanupTempDirs();
});

describe("pnpm install in a workspace", () => {
  it("resolves a member install from a deep cwd (PROJECT_BOOK.md §12.1 shape)", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const member = path.join(root, "packages", "api");
    const report = analyze({
      cwd: path.join(member, "src"),
      command: "pnpm install",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.manager).toBe("pnpm");
    expect(report.targetKind).toBe("WORKSPACE");
    expect(report.workspaceRoot).toBe(root);
    expect(report.packageRoot).toBe(member);
    expect(report.targetPath).toBe(
      path.join(root, "node_modules", ".pnpm"),
    );
    expect(report.unknownReasons).toEqual([]);
    expect(reasonRuleIds(report)).toContain("pnpm.workspace-member");
    expect(reasonRuleIds(report)).toContain("pnpm.shared-lockfile");
    expect(reasonRuleIds(report)).toContain("pnpm.install-tree");
    expect(effectOf(report, path.join(member, "package.json"))).toBe(
      "READ_ONLY",
    );
    expect(effectOf(report, path.join(root, "package.json"))).toBe(
      "READ_ONLY",
    );
    expect(effectOf(report, path.join(root, "pnpm-lock.yaml"))).toBe(
      "MAY_WRITE",
    );
    expect(effectOf(report, path.join(root, "node_modules", ".pnpm"))).toBe(
      "WILL_WRITE",
    );
  });

  it("resolves pnpm i at the workspace root to the same shared tree", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyze({ cwd: root, command: "pnpm i" });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("WORKSPACE");
    expect(report.workspaceRoot).toBe(root);
    expect(report.packageRoot).toBe(root);
    expect(report.targetPath).toBe(
      path.join(root, "node_modules", ".pnpm"),
    );
    expect(reasonRuleIds(report)).toContain("pnpm.workspace-root-package");
    expect(effectOf(report, path.join(root, "package.json"))).toBe(
      "READ_ONLY",
    );
    expect(effectOf(report, path.join(root, "pnpm-lock.yaml"))).toBe(
      "MAY_WRITE",
    );
  });

  it("resolves install in a root-only workspace (no packages patterns)", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml": "packages: []\n",
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    });
    const report = analyze({ cwd: root, command: "pnpm install" });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("WORKSPACE");
    expect(report.targetPath).toBe(
      path.join(root, "node_modules", ".pnpm"),
    );
  });

  it("predicts the shared lockfile path even when no lockfile exists yet", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml": pnpmWorkspaceYaml(["packages/*"]),
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm install",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(effectOf(report, path.join(root, "pnpm-lock.yaml"))).toBe(
      "MAY_WRITE",
    );
  });

  it("does not predict node_modules writes with --lockfile-only", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm install --lockfile-only",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(effectOf(report, path.join(root, "node_modules", ".pnpm"))).toBe(
      "READ_ONLY",
    );
    expect(effectOf(report, path.join(root, "pnpm-lock.yaml"))).toBe(
      "MAY_WRITE",
    );
    expect(effectOf(report, path.join(root, "packages", "api", "package.json"))).toBe(
      "READ_ONLY",
    );
    expect(reasonRuleIds(report)).toContain("pnpm.lockfile-only");
  });

  it("ignores the workspace with --ignore-workspace and targets the member alone", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const member = path.join(root, "packages", "api");
    const report = analyze({
      cwd: member,
      command: "pnpm install --ignore-workspace",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PROJECT_LOCAL");
    expect(report.workspaceRoot).toBeUndefined();
    expect(report.packageRoot).toBe(member);
    expect(report.targetPath).toBe(
      path.join(member, "node_modules", ".pnpm"),
    );
    expect(effectOf(report, path.join(member, "pnpm-lock.yaml"))).toBe(
      "MAY_WRITE",
    );
    expect(reasonRuleIds(report)).toContain("pnpm.ignore-workspace");
  });
});

describe("pnpm add in a workspace", () => {
  it("writes the member manifest and the shared lockfile", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const member = path.join(root, "packages", "api");
    const report = analyze({ cwd: member, command: "pnpm add zod" });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("WORKSPACE");
    expect(report.targetPath).toBe(
      path.join(root, "node_modules", ".pnpm"),
    );
    expect(effectOf(report, path.join(member, "package.json"))).toBe(
      "WILL_WRITE",
    );
    expect(effectOf(report, path.join(root, "package.json"))).toBeUndefined();
    expect(effectOf(report, path.join(root, "pnpm-lock.yaml"))).toBe(
      "MAY_WRITE",
    );
    expect(effectOf(report, path.join(root, "node_modules", ".pnpm"))).toBe(
      "WILL_WRITE",
    );
    expect(reasonRuleIds(report)).toContain("pnpm.add-member-manifest");
  });

  it("writes the root manifest with -w (boolean flag, unlike npm)", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    for (const command of ["pnpm add -w zod", "pnpm add --workspace zod"]) {
      const report = analyze({
        cwd: path.join(root, "packages", "api"),
        command,
      });
      expect(report.verdict).toBe("DETERMINATE");
      expect(report.targetKind).toBe("WORKSPACE");
      expect(report.packageRoot).toBe(path.join(root, "packages", "api"));
      expect(effectOf(report, path.join(root, "package.json"))).toBe(
        "WILL_WRITE",
      );
      expect(
        effectOf(report, path.join(root, "packages", "api", "package.json")),
      ).toBeUndefined();
      expect(reasonRuleIds(report)).toContain("pnpm.add-root-manifest");
    }
  });

  it("writes the root manifest with -w from the root itself", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyze({ cwd: root, command: "pnpm add -w zod" });
    expect(report.verdict).toBe("DETERMINATE");
    expect(effectOf(report, path.join(root, "package.json"))).toBe(
      "WILL_WRITE",
    );
  });

  it("still writes the manifest with --lockfile-only but not node_modules", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const member = path.join(root, "packages", "api");
    const report = analyze({
      cwd: member,
      command: "pnpm add zod --lockfile-only",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(effectOf(report, path.join(member, "package.json"))).toBe(
      "WILL_WRITE",
    );
    expect(effectOf(report, path.join(root, "pnpm-lock.yaml"))).toBe(
      "MAY_WRITE",
    );
    expect(effectOf(report, path.join(root, "node_modules", ".pnpm"))).toBe(
      "READ_ONLY",
    );
  });

  it("stays DETERMINATE when npm and pnpm declarations disagree (per-manager rules)", () => {
    const root = tempDir();
    writeTree(
      root,
      pnpmWorkspace({
        "package.json": packageJson("repo", {
          private: true,
          workspaces: ["apps/*"],
        }),
      }),
    );
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    // pnpm reads pnpm-workspace.yaml only; the conflicting npm globs do
    // not change the pnpm answer.
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("WORKSPACE");
    expect(effectOf(report, path.join(root, "packages", "api", "package.json"))).toBe(
      "WILL_WRITE",
    );
  });
});

describe("pnpm add/update in a standalone package", () => {
  it("targets the package's own tree and lockfile (PROJECT_LOCAL)", () => {
    const pkg = tempDir();
    writeTree(pkg, {
      "package.json": packageJson("solo"),
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    });
    const report = analyze({ cwd: pkg, command: "pnpm add zod" });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PROJECT_LOCAL");
    expect(report.workspaceRoot).toBe(pkg);
    expect(report.packageRoot).toBe(pkg);
    expect(report.targetPath).toBe(path.join(pkg, "node_modules", ".pnpm"));
    expect(effectOf(report, path.join(pkg, "package.json"))).toBe(
      "WILL_WRITE",
    );
    expect(effectOf(report, path.join(pkg, "pnpm-lock.yaml"))).toBe(
      "MAY_WRITE",
    );
    expect(reasonRuleIds(report)).toContain("pnpm.standalone-package");
  });

  it("treats a package with only npm workspaces as standalone for pnpm", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", {
        private: true,
        workspaces: ["apps/*", "packages/*"],
      }),
      "apps/web/package.json": packageJson("@repo/web"),
      "packages/api/package.json": packageJson("@repo/api"),
    });
    // pnpm ignores package.json#workspaces, so the member is standalone.
    const member = path.join(root, "packages", "api");
    const report = analyze({ cwd: member, command: "pnpm add zod" });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PROJECT_LOCAL");
    expect(report.targetPath).toBe(
      path.join(member, "node_modules", ".pnpm"),
    );
    expect(effectOf(report, path.join(member, "pnpm-lock.yaml"))).toBe(
      "MAY_WRITE",
    );
  });
});

describe("pnpm update", () => {
  it("updates the shared tree without touching package.json ranges", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    for (const command of ["pnpm update", "pnpm up", "pnpm up zod"]) {
      const report = analyze({
        cwd: path.join(root, "packages", "api"),
        command,
      });
      expect(report.verdict).toBe("DETERMINATE");
      expect(report.targetKind).toBe("WORKSPACE");
      expect(report.targetPath).toBe(
        path.join(root, "node_modules", ".pnpm"),
      );
      expect(effectOf(report, path.join(root, "packages", "api", "package.json"))).toBe(
        "READ_ONLY",
      );
      expect(effectOf(report, path.join(root, "pnpm-lock.yaml"))).toBe(
        "MAY_WRITE",
      );
      expect(effectOf(report, path.join(root, "node_modules", ".pnpm"))).toBe(
        "WILL_WRITE",
      );
    }
  });

  it("does not write node_modules for update --lockfile-only", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm update --lockfile-only",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(effectOf(report, path.join(root, "node_modules", ".pnpm"))).toBe(
      "READ_ONLY",
    );
    expect(effectOf(report, path.join(root, "pnpm-lock.yaml"))).toBe(
      "MAY_WRITE",
    );
  });
});

describe("pnpm add -g (global)", () => {
  it("uses PNPM_HOME/global/v11 and PNPM_HOME/bin (pnpm 11 store root)", () => {
    const home = tempDir();
    const pnpmHome = path.join(home, "pnpm-home");
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add -g ruff",
      environment: { PNPM_HOME: pnpmHome },
      // P044-FIX-R1 (P1-R1-02): pnpm 11 puts global executables
      // in PNPM_HOME/bin; pnpm 10 and earlier keep them directly
      // under PNPM_HOME. P044-FIX-R2 (P1-R2-01): pnpm 11 also puts
      // each global install in its own {hash} subdirectory under
      // global/v11, so the target is the v11 store root and the
      // instance is UNKNOWN.
      managerVersion: "11.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PNPM_GLOBAL");
    expect(report.targetPath).toBe(path.join(pnpmHome, "global", "v11"));
    expect(report.paths.map((p) => p.path)).toContain(
      path.join(pnpmHome, "bin"),
    );
    expect(
      report.paths.find((p) => p.kind === "global-package-dir"),
    ).toEqual({
      kind: "global-package-dir",
      path: path.join(pnpmHome, "global", "v11"),
      status: "DETERMINATE",
    });
    expect(
      report.paths.find((p) => p.kind === "global-package-instance"),
    ).toEqual({ kind: "global-package-instance", status: "UNKNOWN" });
    expect(effectOf(report, path.join(pnpmHome, "global", "v11"))).toBe(
      "WILL_WRITE",
    );
    expect(effectOf(report, path.join(pnpmHome, "bin"))).toBe("MAY_WRITE");
    // A global install touches no project manifest or lockfile.
    expect(
      report.fileEffects.some((e) => e.path.endsWith("package.json")),
    ).toBe(false);
    expect(reasonRuleIds(report)).toContain("pnpm.global-dirs");
  });

  it("falls back to the Linux home default when only HOME is set", () => {
    const home = tempDir();
    const report = analyze({
      cwd: tempDir(),
      command: "pnpm add --global cowsay",
      environment: { HOME: home },
      managerVersion: "11.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PNPM_GLOBAL");
    expect(report.targetPath).toBe(
      path.join(home, ".local", "share", "pnpm", "global", "v11"),
    );
    expect(report.paths.map((p) => p.path)).toContain(
      path.join(home, ".local", "share", "pnpm", "bin"),
    );
  });

  it("falls back to XDG_DATA_HOME when set", () => {
    const xdg = tempDir();
    const report = analyze({
      cwd: tempDir(),
      command: "pnpm add -g cowsay",
      environment: { XDG_DATA_HOME: xdg },
      managerVersion: "11.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetPath).toBe(path.join(xdg, "pnpm", "global", "v11"));
  });

  it("prefers an explicitly provided global config.yaml over env vars", () => {
    const home = tempDir();
    const configDir = tempDir();
    const configFile = path.join(configDir, "config.yaml");
    const globalDir = path.join(home, "custom-global");
    const globalBinDir = path.join(home, "custom-bin");
    writeTree(configDir, {
      "config.yaml":
        `global-dir: ${globalDir}\nglobal-bin-dir: ${globalBinDir}\n`,
    });
    const report = analyze({
      cwd: tempDir(),
      command: "pnpm add -g cowsay",
      environment: { PNPM_HOME: path.join(home, "pnpm-home") },
      explicitConfigFiles: [configFile],
      // FIX-R2 (P1-R2-01): the store root still needs the version —
      // no config key names it — so a supported version is given
      // here; without one the install is UNKNOWN (next test).
      managerVersion: "11.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetPath).toBe(path.join(globalDir, "v11"));
    expect(report.paths.map((p) => p.path)).toContain(globalBinDir);
  });

  it("an explicit global config.yaml without a version is UNKNOWN (store root needs the version)", () => {
    const home = tempDir();
    const configDir = tempDir();
    const configFile = path.join(configDir, "config.yaml");
    const globalDir = path.join(home, "custom-global");
    const globalBinDir = path.join(home, "custom-bin");
    writeTree(configDir, {
      "config.yaml":
        `global-dir: ${globalDir}\nglobal-bin-dir: ${globalBinDir}\n`,
    });
    const report = analyze({
      cwd: tempDir(),
      command: "pnpm add -g cowsay",
      environment: { PNPM_HOME: path.join(home, "pnpm-home") },
      explicitConfigFiles: [configFile],
    });
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(reasonRuleIds(report)).toContain("discovery.pnpm-version-missing");
  });

  it("resolves pnpm update -g to the global directory", () => {
    const pnpmHome = path.join(tempDir(), "pnpm-home");
    const report = analyze({
      cwd: tempDir(),
      command: "pnpm update -g ruff",
      environment: { PNPM_HOME: pnpmHome },
      managerVersion: "11.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PNPM_GLOBAL");
    expect(report.targetPath).toBe(path.join(pnpmHome, "global", "v11"));
  });

  it("a global install in a broken workspace still resolves (workspace is irrelevant)", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      // Unsupported negation glob: discovery flags it, but a global
      // install does not use the workspace at all.
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n  - "!packages/api"\n',
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add -g ruff",
      environment: { PNPM_HOME: path.join(tempDir(), "pnpm-home") },
      managerVersion: "11.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PNPM_GLOBAL");
  });

  it("a global install is unaffected by a non-default workspace layout key (P1-1)", () => {
    // Layout keys shape the workspace install tree only; a global
    // install writes to the pnpm global directories instead.
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml":
        'packages:\n  - "packages/*"\nvirtual-store-dir: .custom-store\nnode-linker: hoisted\n',
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add -g ruff",
      environment: { PNPM_HOME: path.join(tempDir(), "pnpm-home") },
      managerVersion: "11.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PNPM_GLOBAL");
  });
});

describe("pnpm global install: version profiles (FIX-R1, P1-R1-02)", () => {
  it("pnpm 10 keeps global executables directly under PNPM_HOME (no bin leaf)", () => {
    const home = tempDir();
    const pnpmHome = path.join(home, "pnpm-home");
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add -g ruff",
      environment: { PNPM_HOME: pnpmHome },
      managerVersion: "10.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PNPM_GLOBAL");
    // FIX-R3 (P1-R3-01): pnpm 10 global packages live under global/5.
    expect(report.targetPath).toBe(path.join(pnpmHome, "global", "5"));
    expect(report.paths.map((p) => p.path)).toContain(pnpmHome);
    expect(report.paths.map((p) => p.path)).not.toContain(
      path.join(pnpmHome, "bin"),
    );
    expect(effectOf(report, pnpmHome)).toBe("MAY_WRITE");
  });

  it("a missing version makes a global install UNKNOWN (pnpm 11 vs 10 cannot be told apart)", () => {
    const pnpmHome = path.join(tempDir(), "pnpm-home");
    const report = analyze({
      cwd: tempDir(),
      command: "pnpm add -g ruff",
      environment: { PNPM_HOME: pnpmHome },
    });
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(report.unknownReasons.join(" ")).toContain("manager-version");
    expect(reasonRuleIds(report)).toContain("discovery.pnpm-version-missing");
  });

  it("an unsupported version makes a global install UNKNOWN", () => {
    const pnpmHome = path.join(tempDir(), "pnpm-home");
    const report = analyze({
      cwd: tempDir(),
      command: "pnpm add -g ruff",
      environment: { PNPM_HOME: pnpmHome },
      managerVersion: "99.99.99",
    });
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(reasonRuleIds(report)).toContain(
      "discovery.pnpm-version-unsupported",
    );
  });

  it("a local install does not fail closed on a missing version (layout is version-stable)", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("WORKSPACE");
  });
});

// P044-FIX-R2 (GPT final review R2, P1-R2-01): the global package
// store root branches on the pnpm major version — globalDir/v11 for
// pnpm 11+ (each install in its own {hash} subdirectory there),
// globalDir/5 for pnpm 9/10 (pnpm 12.8 release notes — FIX-R3,
// P1-R3-01, correcting FIX-R2's "globalDir itself" claim). The
// {hash} instance is not computable by InstallScope, so for pnpm 11+
// the store root is the target and the instance is an UNKNOWN path
// entry.
describe("pnpm global install: package store root (FIX-R2, P1-R2-01)", () => {
  it("pnpm 10 targets global/5 (no v11 layer, no instance entry)", () => {
    const pnpmHome = path.join(tempDir(), "pnpm-home");
    const report = analyze({
      cwd: tempDir(),
      command: "pnpm add -g ruff",
      environment: { PNPM_HOME: pnpmHome },
      managerVersion: "10.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PNPM_GLOBAL");
    expect(report.targetPath).toBe(path.join(pnpmHome, "global", "5"));
    expect(
      report.paths.find((p) => p.kind === "global-package-dir"),
    ).toEqual({
      kind: "global-package-dir",
      path: path.join(pnpmHome, "global", "5"),
      status: "DETERMINATE",
    });
    expect(
      report.paths.find((p) => p.kind === "global-package-instance"),
    ).toBeUndefined();
    expect(effectOf(report, path.join(pnpmHome, "global", "5"))).toBe("WILL_WRITE");
  });

  it("pnpm 9 targets global/5 (range bottom, 9/10 rule)", () => {
    const pnpmHome = path.join(tempDir(), "pnpm-home");
    const report = analyze({
      cwd: tempDir(),
      command: "pnpm add -g ruff",
      environment: { PNPM_HOME: pnpmHome },
      managerVersion: "9.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetPath).toBe(path.join(pnpmHome, "global", "5"));
    expect(
      report.paths.find((p) => p.kind === "global-package-instance"),
    ).toBeUndefined();
  });

  it("pnpm 12 targets global/v11 with the instance UNKNOWN", () => {
    const pnpmHome = path.join(tempDir(), "pnpm-home");
    const report = analyze({
      cwd: tempDir(),
      command: "pnpm add -g ruff",
      environment: { PNPM_HOME: pnpmHome },
      managerVersion: "12.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetPath).toBe(path.join(pnpmHome, "global", "v11"));
    expect(
      report.paths.find((p) => p.kind === "global-package-instance"),
    ).toEqual({ kind: "global-package-instance", status: "UNKNOWN" });
  });
});

describe("pnpm install with default layout keys stays DETERMINATE (P1-1)", () => {
  it("virtual-store-dir / node-linker / modules-dir at their pnpm defaults resolve the default tree", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml":
        'packages:\n  - "packages/*"\nvirtual-store-dir: node_modules/.pnpm\nnode-linker: isolated\nmodules-dir: node_modules\n',
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const report = analyze({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("WORKSPACE");
    expect(report.targetPath).toBe(
      path.join(root, "node_modules", ".pnpm"),
    );
    expect(reasonRuleIds(report)).toContain("pnpm.workspace-member");
  });
});

describe("resolver purity", () => {
  it("analysis does not modify any fixture file", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const before = snapshotTree(root);
    analyze({ cwd: path.join(root, "packages", "api"), command: "pnpm add zod" });
    analyze({ cwd: root, command: "pnpm install --lockfile-only" });
    analyze({
      cwd: root,
      command: "pnpm add -g ruff",
      environment: { PNPM_HOME: path.join(tempDir(), "pnpm-home") },
    });
    const after = snapshotTree(root);
    expect([...after.entries()]).toEqual([...before.entries()]);
  });
});
