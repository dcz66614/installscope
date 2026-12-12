// P044-T004: Node workspace discovery tests.
//
// Synthetic directory fixtures only (PROJECT_BOOK.md §13.2). Each test
// builds a temp tree, runs `discoverNodeWorkspace` from a chosen cwd,
// and removes the tree afterwards.

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverNodeWorkspace } from "../../src/discovery/nodeWorkspace.js";
import {
  cleanupTempDirs,
  makeSymlink,
  packageJson,
  pyprojectToml,
  tempDir,
  unknownRuleIds,
  writeTree,
} from "./helpers.js";
import l17Fixture from "../fixtures/layouts/L17-pnpm-workspace.json";
import l37Fixture from "../fixtures/layouts/L37-pnpm-python-integration.json";

afterEach(() => {
  cleanupTempDirs();
});

describe("discoverNodeWorkspace: single package, no workspace", () => {
  it("finds the nearest package.json from a deep cwd", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("solo"),
      "src/deep": null,
    });
    const result = discoverNodeWorkspace(path.join(root, "src", "deep"));
    expect(result.packageRoot).toBe(root);
    expect(result.packageName).toBe("solo");
    expect(result.workspaceRoot).toBeUndefined();
    expect(result.isWorkspaceMember).toBe(false);
    expect(result.members).toEqual([]);
    expect(result.unknown).toEqual([]);
  });

  it("an empty directory is determinate with no package and no workspace", () => {
    const root = tempDir();
    const result = discoverNodeWorkspace(root);
    expect(result.packageRoot).toBeUndefined();
    expect(result.workspaceRoot).toBeUndefined();
    expect(result.unknown).toEqual([]);
  });

  it("an unparseable package.json is UNKNOWN and yields no package root", () => {
    const root = tempDir();
    writeTree(root, { "package.json": "{ not json" });
    const result = discoverNodeWorkspace(root);
    expect(result.packageRoot).toBeUndefined();
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.unparseable-package-json",
    );
  });

  it("does not modify the tree it reads", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("solo"),
      "src/deep": null,
    });
    const before = readFileSync(path.join(root, "package.json"), "utf8");
    discoverNodeWorkspace(path.join(root, "src", "deep"));
    expect(readFileSync(path.join(root, "package.json"), "utf8")).toBe(before);
  });
});

describe("discoverNodeWorkspace: npm workspaces", () => {
  function npmRepo(): string {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", {
        private: true,
        workspaces: ["apps/*", "packages/*"],
      }),
      "package-lock.json": JSON.stringify({ lockfileVersion: 3 }),
      "apps/web/package.json": packageJson("@repo/web"),
      "packages/api/package.json": packageJson("@repo/api"),
      "packages/api/src": null,
    });
    return root;
  }

  it("resolves a member package from a deep cwd", () => {
    const root = npmRepo();
    const result = discoverNodeWorkspace(path.join(root, "packages", "api", "src"));
    expect(result.workspaceRoot).toBe(root);
    expect(result.packageRoot).toBe(path.join(root, "packages", "api"));
    expect(result.packageName).toBe("@repo/api");
    expect(result.npmWorkspacePatterns).toEqual(["apps/*", "packages/*"]);
    expect(result.npmMember).toBe(true);
    expect(result.pnpmMember).toBeUndefined();
    expect(result.isWorkspaceMember).toBe(true);
    expect(result.npmLockfilePath).toBe(path.join(root, "package-lock.json"));
    expect(result.unknown).toEqual([]);
    expect(result.members.map((m) => m.dir).sort()).toEqual(
      [root, path.join(root, "apps", "web"), path.join(root, "packages", "api")].sort(),
    );
    expect(
      result.members.find((m) => m.dir === path.join(root, "packages", "api"))?.name,
    ).toBe("@repo/api");
  });

  it("a package outside the globs is not a member", () => {
    const root = npmRepo();
    writeTree(root, { "other/tool/package.json": packageJson("tool") });
    const result = discoverNodeWorkspace(path.join(root, "other", "tool"));
    expect(result.workspaceRoot).toBe(root);
    expect(result.npmMember).toBe(false);
    expect(result.isWorkspaceMember).toBe(false);
  });

  it("supports the { packages: [...] } workspaces form", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", {
        workspaces: { packages: ["apps/*"] },
      }),
      "apps/web/package.json": packageJson("@repo/web"),
    });
    const result = discoverNodeWorkspace(path.join(root, "apps", "web"));
    expect(result.npmMember).toBe(true);
    expect(result.unknown).toEqual([]);
  });

  it("supports an exact-directory glob", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { workspaces: ["packages/api"] }),
      "packages/api/package.json": packageJson("@repo/api"),
      "packages/other/package.json": packageJson("@repo/other"),
    });
    expect(
      discoverNodeWorkspace(path.join(root, "packages", "api")).npmMember,
    ).toBe(true);
    expect(
      discoverNodeWorkspace(path.join(root, "packages", "other")).npmMember,
    ).toBe(false);
  });

  it("supports ** globs for deeply nested members", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { workspaces: ["packages/**"] }),
      "packages/group/nested/package.json": packageJson("nested"),
    });
    const result = discoverNodeWorkspace(
      path.join(root, "packages", "group", "nested"),
    );
    expect(result.npmMember).toBe(true);
    expect(result.unknown).toEqual([]);
  });

  it("a malformed workspaces field is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { workspaces: "packages/*" }),
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.unparseable-workspaces",
    );
  });
});

describe("discoverNodeWorkspace: pnpm workspaces", () => {
  it("resolves the L17 frozen fixture layout", () => {
    const root = tempDir();
    writeTree(root, l17Fixture.files as Record<string, string | null>);
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(result.workspaceRoot).toBe(root);
    expect(result.packageRoot).toBe(path.join(root, "packages", "api"));
    expect(result.pnpmWorkspacePatterns).toEqual(["apps/*", "packages/*"]);
    expect(result.pnpmMember).toBe(true);
    expect(result.npmMember).toBeUndefined();
    expect(result.isWorkspaceMember).toBe(true);
    expect(result.sharedWorkspaceLockfile).toBe(true);
    expect(result.pnpmLockfilePath).toBe(path.join(root, "pnpm-lock.yaml"));
    expect(result.pnpmWorkspaceYamlPath).toBe(
      path.join(root, "pnpm-workspace.yaml"),
    );
    expect(result.unknown).toEqual([]);
  });

  it("sharedWorkspaceLockfile: false is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml":
        'packages:\n  - "packages/*"\nsharedWorkspaceLockfile: false\n',
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(result.sharedWorkspaceLockfile).toBe(false);
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-shared-lockfile-disabled",
    );
  });

  it("prefers npm-shrinkwrap.json over package-lock.json at the root", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { workspaces: ["packages/*"] }),
      "package-lock.json": "{}",
      "npm-shrinkwrap.json": "{}",
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(result.npmLockfilePath).toBe(
      path.join(root, "npm-shrinkwrap.json"),
    );
  });
});

describe("discoverNodeWorkspace: pnpm install-layout keys (P1-1)", () => {
  function pnpmRepoWithYaml(yaml: string): string {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml": yaml,
      "packages/api/package.json": packageJson("@repo/api"),
    });
    return root;
  }

  it("virtual-store-dir with a non-default value is UNKNOWN and recorded", () => {
    const root = pnpmRepoWithYaml(
      'packages:\n  - "packages/*"\nvirtual-store-dir: .custom-store\n',
    );
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-non-default-install-layout",
    );
    expect(result.pnpmLayoutKeys).toEqual([
      { key: "virtual-store-dir", value: ".custom-store", isDefault: false },
    ]);
    expect(result.pnpmUnknownWorkspaceKeys).toEqual([]);
  });

  it("node-linker: hoisted is UNKNOWN and recorded", () => {
    const root = pnpmRepoWithYaml(
      'packages:\n  - "packages/*"\nnode-linker: hoisted\n',
    );
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-non-default-install-layout",
    );
    expect(result.pnpmLayoutKeys).toEqual([
      { key: "node-linker", value: "hoisted", isDefault: false },
    ]);
  });

  it("modules-dir with a non-default value is UNKNOWN and recorded", () => {
    const root = pnpmRepoWithYaml(
      'packages:\n  - "packages/*"\nmodules-dir: libs/modules\n',
    );
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-non-default-install-layout",
    );
    expect(result.pnpmLayoutKeys).toEqual([
      { key: "modules-dir", value: "libs/modules", isDefault: false },
    ]);
  });

  it("camelCase spellings are normalized to the same kebab-case key", () => {
    const root = pnpmRepoWithYaml(
      'packages:\n  - "packages/*"\nnodeLinker: hoisted\n',
    );
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-non-default-install-layout",
    );
    expect(result.pnpmLayoutKeys).toEqual([
      { key: "node-linker", value: "hoisted", isDefault: false },
    ]);
  });

  it("an unrecognized key is recorded, never silently dropped", () => {
    const root = pnpmRepoWithYaml(
      'packages:\n  - "packages/*"\nunknown-layout-key: true\n',
    );
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-unknown-workspace-key",
    );
    expect(result.pnpmUnknownWorkspaceKeys).toEqual(["unknown-layout-key"]);
    expect(result.pnpmLayoutKeys).toEqual([]);
  });

  it("keys present with exactly their pnpm defaults stay determinate", () => {
    const root = pnpmRepoWithYaml(
      'packages:\n  - "packages/*"\nvirtual-store-dir: node_modules/.pnpm\nnode-linker: isolated\nmodules-dir: node_modules\n',
    );
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(result.unknown).toEqual([]);
    expect(result.pnpmLayoutKeys).toEqual([
      {
        key: "virtual-store-dir",
        value: "node_modules/.pnpm",
        isDefault: true,
      },
      { key: "node-linker", value: "isolated", isDefault: true },
      { key: "modules-dir", value: "node_modules", isDefault: true },
    ]);
    expect(result.pnpmUnknownWorkspaceKeys).toEqual([]);
  });

  it("a non-default boolean / array layout value is UNKNOWN (shamefully-hoist, hoist-pattern)", () => {
    const root = pnpmRepoWithYaml(
      'packages:\n  - "packages/*"\nshamefully-hoist: true\nhoist-pattern:\n  - "*eslint*"\n',
    );
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-non-default-install-layout",
    );
    expect(result.pnpmLayoutKeys).toEqual([
      { key: "shamefully-hoist", value: true, isDefault: false },
      { key: "hoist-pattern", value: ["*eslint*"], isDefault: false },
    ]);
  });

  it("a default boolean / array layout value stays determinate", () => {
    const root = pnpmRepoWithYaml(
      'packages:\n  - "packages/*"\nshamefully-hoist: false\nhoist-pattern:\n  - "*"\npublic-hoist-pattern: []\n',
    );
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(result.unknown).toEqual([]);
    expect(
      result.pnpmLayoutKeys.every((k) => k.isDefault),
    ).toBe(true);
  });

  it("node-linker in object form is not proven equal to the default and fails closed", () => {
    const root = pnpmRepoWithYaml(
      'packages:\n  - "packages/*"\nnode-linker:\n  type: isolated\n',
    );
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-non-default-install-layout",
    );
    expect(result.pnpmLayoutKeys[0]?.isDefault).toBe(false);
  });
});

describe("discoverNodeWorkspace: npm vs pnpm declaration conflicts", () => {
  it("different globs are a recorded conflict, membership stays per-manager", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { workspaces: ["apps/*"] }),
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      "apps/web/package.json": packageJson("@repo/web"),
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(result.workspaceDeclarationConflict).toBe(true);
    expect(result.npmMember).toBe(false);
    expect(result.pnpmMember).toBe(true);
    expect(result.isWorkspaceMember).toBe(true);
    // The conflict alone is not UNKNOWN: each manager's rules resolve it.
    expect(result.unknown).toEqual([]);
  });

  it("identical globs are not a conflict", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { workspaces: ["packages/*"] }),
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(result.workspaceDeclarationConflict).toBe(false);
    expect(result.npmMember).toBe(true);
    expect(result.pnpmMember).toBe(true);
  });
});

describe("discoverNodeWorkspace: unsupported globs and competing roots", () => {
  it("a negation pattern is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml":
        'packages:\n  - "packages/*"\n  - "!packages/api"\n',
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.unsupported-workspace-glob",
    );
    expect(result.pnpmMember).toBeUndefined();
  });

  it("a brace pattern is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", {
        workspaces: ["packages/{api,web}"],
      }),
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.unsupported-workspace-glob",
    );
    expect(result.npmMember).toBeUndefined();
  });

  it("two competing workspace roots that both claim the package are UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { workspaces: ["packages/**"] }),
      "packages/inner/package.json": packageJson("inner", {
        workspaces: ["*"],
      }),
      "packages/inner/deep/package.json": packageJson("deep"),
    });
    const result = discoverNodeWorkspace(
      path.join(root, "packages", "inner", "deep"),
    );
    expect(result.workspaceRoot).toBe(path.join(root, "packages", "inner"));
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.competing-workspace-roots",
    );
  });

  it("a cwd inside a workspace but outside any package is UNKNOWN", () => {
    // A pnpm workspace whose root has no package.json: the cwd is inside
    // the workspace but no package can be attributed to the install.
    const root = tempDir();
    writeTree(root, {
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      "packages/empty": null,
    });
    const result = discoverNodeWorkspace(path.join(root, "packages", "empty"));
    expect(result.packageRoot).toBeUndefined();
    expect(result.workspaceRoot).toBe(root);
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.cwd-inside-workspace-no-package",
    );
  });
});

describe("discoverNodeWorkspace: pnpm Python integration", () => {
  function pnpmRepo(extra: Record<string, string | null>): string {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      "packages/api/package.json": packageJson("@repo/api"),
      ...extra,
    });
    return root;
  }

  it("python.enabled: true in pnpm-workspace.yaml is flagged UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml":
        'packages:\n  - "packages/*"\npython:\n  enabled: true\n',
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(result.pnpmPythonIntegration).toBe(true);
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-python-integration",
    );
  });

  it("a pylock.toml at the workspace root is flagged UNKNOWN", () => {
    const root = pnpmRepo({ "pylock.toml": "" });
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(result.pnpmPythonIntegration).toBe(true);
    expect(result.pythonIntegrationEvidence).toContain(
      path.join(root, "pylock.toml"),
    );
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-python-integration",
    );
  });

  it("a pyproject.toml at the workspace root is flagged UNKNOWN", () => {
    const root = pnpmRepo({ "pyproject.toml": pyprojectToml("py-pnpm") });
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(result.pnpmPythonIntegration).toBe(true);
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-python-integration",
    );
  });

  it("the frozen L37 fixture is flagged UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, l37Fixture.files as Record<string, string | null>);
    const result = discoverNodeWorkspace(root);
    expect(result.pnpmPythonIntegration).toBe(true);
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-python-integration",
    );
  });

  it("[tool.pnpm.python] in a member pyproject is flagged UNKNOWN", () => {
    const root = pnpmRepo({
      "packages/py/pyproject.toml":
        '[project]\nname = "py-member"\nversion = "0.1.0"\n\n[tool.pnpm.python]\nshared-environment = true\n',
    });
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(result.pnpmPythonIntegration).toBe(true);
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-python-integration",
    );
  });

  it("a pyproject.toml in a non-member directory is NOT integration", () => {
    const root = pnpmRepo({
      "tools/py/pyproject.toml": pyprojectToml("tools-py"),
    });
    const result = discoverNodeWorkspace(path.join(root, "packages", "api"));
    expect(result.pnpmPythonIntegration).toBe(false);
    expect(result.unknown).toEqual([]);
  });
});

describe("discoverNodeWorkspace: symlinks", () => {
  it("a symlinked package.json is UNKNOWN and not followed", () => {
    const root = tempDir();
    writeTree(root, {
      "real/package.json": packageJson("real"),
    });
    makeSymlink(
      path.join(root, "real", "package.json"),
      path.join(root, "link", "package.json"),
    );
    const result = discoverNodeWorkspace(path.join(root, "link"));
    expect(result.packageRoot).toBeUndefined();
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.symlink-marker",
    );
  });

  it("a symlinked member directory pointing outside the workspace is UNKNOWN", () => {
    const root = tempDir();
    const outside = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { workspaces: ["packages/*"] }),
      "packages/real/package.json": packageJson("real"),
    });
    writeTree(outside, { "package.json": packageJson("outside") });
    makeSymlink(outside, path.join(root, "packages", "linked"));
    const result = discoverNodeWorkspace(path.join(root, "packages", "real"));
    expect(result.members.map((m) => m.dir)).not.toContain(
      path.join(root, "packages", "linked"),
    );
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.symlink-outside-workspace",
    );
  });

  it("a symlinked member directory pointing inside the workspace is kept", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { workspaces: ["packages/*"] }),
      "packages/real/package.json": packageJson("real"),
    });
    makeSymlink(
      path.join(root, "packages", "real"),
      path.join(root, "packages", "alias"),
    );
    const result = discoverNodeWorkspace(path.join(root, "packages", "real"));
    expect(result.members.map((m) => m.dir)).toContain(
      path.join(root, "packages", "real"),
    );
    expect(result.unknown).toEqual([]);
  });
});
