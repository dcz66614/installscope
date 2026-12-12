// P044-T004: uv Python project / workspace discovery tests.
//
// Synthetic directory fixtures only (PROJECT_BOOK.md §13.2). Each test
// builds a temp tree, runs `discoverPythonProject` from a chosen cwd,
// and removes the tree afterwards.

import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverPythonProject } from "../../src/discovery/pythonProject.js";
import {
  cleanupTempDirs,
  packageJson,
  pyprojectToml,
  tempDir,
  unknownRuleIds,
  writeTree,
} from "./helpers.js";
import l25Fixture from "../fixtures/layouts/L25-uv-project.json";

afterEach(() => {
  cleanupTempDirs();
});

describe("discoverPythonProject: single project", () => {
  it("resolves the frozen L25 fixture layout", () => {
    const root = tempDir();
    writeTree(root, l25Fixture.files as Record<string, string | null>);
    const result = discoverPythonProject(root);
    expect(result.projectRoot).toBe(root);
    expect(result.projectName).toBe("pyproj");
    expect(result.uvLockPath).toBe(path.join(root, "uv.lock"));
    expect(result.projectEnvironment).toBe(path.join(root, ".venv"));
    expect(result.projectEnvironmentExists).toBe(true);
    expect(result.projectEnvironmentSource).toBe("default-dot-venv");
    expect(result.discoveredVenvPath).toBe(path.join(root, ".venv"));
    expect(result.workspaceRoot).toBeUndefined();
    expect(result.unknown).toEqual([]);
  });

  it("finds the project from a deep cwd and reports a missing .venv", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml": pyprojectToml("pyproj"),
      "src/deep": null,
    });
    const result = discoverPythonProject(path.join(root, "src", "deep"));
    expect(result.projectRoot).toBe(root);
    expect(result.projectEnvironment).toBe(path.join(root, ".venv"));
    expect(result.projectEnvironmentExists).toBe(false);
    expect(result.discoveredVenvPath).toBeUndefined();
    expect(result.uvLockPath).toBeUndefined();
    expect(result.unknown).toEqual([]);
  });

  it("a pyproject without [project] or a workspace is skipped upward", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml": pyprojectToml("parent"),
      "sub/pyproject.toml":
        '[build-system]\nrequires = ["setuptools"]\nbuild-backend = "setuptools.build_meta"\n',
      "sub/src": null,
    });
    const result = discoverPythonProject(path.join(root, "sub", "src"));
    expect(result.projectRoot).toBe(root);
    expect(result.projectName).toBe("parent");
    expect(result.unknown).toEqual([]);
  });

  it("an unparseable pyproject.toml is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, { "pyproject.toml": "[project\nname = " });
    const result = discoverPythonProject(root);
    expect(result.projectRoot).toBeUndefined();
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.unparseable-pyproject-toml",
    );
  });

  it("a directory with no pyproject at all cannot derive an environment", () => {
    const root = tempDir();
    const result = discoverPythonProject(root);
    expect(result.projectRoot).toBeUndefined();
    expect(result.projectEnvironment).toBeUndefined();
    expect(result.projectEnvironmentSource).toBe("none");
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.no-python-project",
    );
  });
});

describe("discoverPythonProject: UV_PROJECT_ENVIRONMENT", () => {
  it("an absolute override wins and existence is reported", () => {
    const root = tempDir();
    const envDir = tempDir();
    writeTree(root, { "pyproject.toml": pyprojectToml("pyproj") });
    const result = discoverPythonProject(root, {
      environment: { UV_PROJECT_ENVIRONMENT: envDir },
    });
    expect(result.projectEnvironment).toBe(envDir);
    expect(result.projectEnvironmentSource).toBe("uv-project-environment");
    expect(result.projectEnvironmentExists).toBe(true);
  });

  it("an absolute override pointing nowhere is reported as missing", () => {
    const root = tempDir();
    writeTree(root, { "pyproject.toml": pyprojectToml("pyproj") });
    const missing = path.join(root, "nowhere-env");
    const result = discoverPythonProject(root, {
      environment: { UV_PROJECT_ENVIRONMENT: missing },
    });
    expect(result.projectEnvironment).toBe(missing);
    expect(result.projectEnvironmentExists).toBe(false);
  });

  it("a relative override resolves against the project root (assumption recorded)", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml": pyprojectToml("pyproj"),
      "sub/pyproject.toml": pyprojectToml("child"),
      "sub/src": null,
    });
    const result = discoverPythonProject(path.join(root, "sub", "src"), {
      environment: { UV_PROJECT_ENVIRONMENT: "custom-env" },
    });
    expect(result.projectRoot).toBe(path.join(root, "sub"));
    expect(result.projectEnvironment).toBe(
      path.join(root, "sub", "custom-env"),
    );
    expect(result.projectEnvironmentSource).toBe("uv-project-environment");
    expect(result.assumptions).toContain(
      `relative UV_PROJECT_ENVIRONMENT "custom-env" resolved against "${path.join(root, "sub")}"`,
    );
  });
});

describe("discoverPythonProject: relative UV_PROJECT_ENVIRONMENT in a workspace (FIX-R1, P1-R1-01)", () => {
  // GPT final review R1 counterexample: cwd=/repo/packages/api,
  // UV_PROJECT_ENVIRONMENT=.venvs/shared → /repo/.venvs/shared
  // (workspace root), NOT /repo/packages/api/.venvs/shared (member
  // root). uv docs, Projects / Configuration: "If a relative path
  // is provided, it will be resolved relative to the workspace
  // root."
  function workspaceWithMember(): string {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml":
        pyprojectToml("root") +
        '\n[tool.uv.workspace]\nmembers = ["packages/*"]\n',
      "uv.lock": "",
      ".venvs": null,
      "packages/api/pyproject.toml": pyprojectToml("api"),
      "packages/api/src": null,
    });
    return root;
  }

  it("a member cwd with a relative override resolves against the workspace root", () => {
    const root = workspaceWithMember();
    const result = discoverPythonProject(path.join(root, "packages", "api"), {
      environment: { UV_PROJECT_ENVIRONMENT: ".venvs/shared" },
    });
    expect(result.projectRoot).toBe(path.join(root, "packages", "api"));
    expect(result.workspaceRoot).toBe(root);
    expect(result.projectEnvironment).toBe(
      path.join(root, ".venvs", "shared"),
    );
    expect(result.projectEnvironmentSource).toBe("uv-project-environment");
    expect(result.assumptions).toContain(
      `relative UV_PROJECT_ENVIRONMENT ".venvs/shared" resolved against "${root}"`,
    );
  });

  it("a workspace-root cwd with a relative override resolves the same way", () => {
    const root = workspaceWithMember();
    const result = discoverPythonProject(root, {
      environment: { UV_PROJECT_ENVIRONMENT: ".venvs/shared" },
    });
    expect(result.projectEnvironment).toBe(
      path.join(root, ".venvs", "shared"),
    );
    expect(result.assumptions).toContain(
      `relative UV_PROJECT_ENVIRONMENT ".venvs/shared" resolved against "${root}"`,
    );
  });

  it("an absolute override in a member is used as-is", () => {
    const root = workspaceWithMember();
    const absolute = path.join(root, "elsewhere", "env");
    const result = discoverPythonProject(path.join(root, "packages", "api"), {
      environment: { UV_PROJECT_ENVIRONMENT: absolute },
    });
    expect(result.projectEnvironment).toBe(absolute);
  });

  it("a standalone project with a relative override still resolves against the project root", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml": pyprojectToml("pyproj"),
      "sub/pyproject.toml": pyprojectToml("child"),
      "sub/src": null,
    });
    const result = discoverPythonProject(path.join(root, "sub", "src"), {
      environment: { UV_PROJECT_ENVIRONMENT: "custom-env" },
    });
    expect(result.workspaceRoot).toBeUndefined();
    expect(result.projectEnvironment).toBe(
      path.join(root, "sub", "custom-env"),
    );
  });
});

describe("discoverPythonProject: VIRTUAL_ENV is reported, not used for projects", () => {
  it("VIRTUAL_ENV is surfaced but the project environment stays .venv", () => {
    const root = tempDir();
    const active = tempDir();
    writeTree(root, {
      "pyproject.toml": pyprojectToml("pyproj"),
      ".venv": null,
    });
    const result = discoverPythonProject(root, {
      environment: { VIRTUAL_ENV: active },
    });
    expect(result.activeVirtualEnv).toBe(active);
    expect(result.projectEnvironment).toBe(path.join(root, ".venv"));
    expect(result.projectEnvironmentSource).toBe("default-dot-venv");
    expect(result.unknown).toEqual([]);
  });
});

describe("discoverPythonProject: uv workspaces", () => {
  function uvWorkspace(): string {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml":
        pyprojectToml("root") +
        '\n[tool.uv.workspace]\nmembers = ["packages/*"]\n',
      "uv.lock": "",
      "packages/a/pyproject.toml": pyprojectToml("pkg-a"),
      "packages/a/src": null,
      "packages/b/pyproject.toml": pyprojectToml("pkg-b"),
    });
    return root;
  }

  it("resolves a member project, its workspace root and the shared lockfile", () => {
    const root = uvWorkspace();
    const result = discoverPythonProject(
      path.join(root, "packages", "a", "src"),
    );
    expect(result.projectRoot).toBe(path.join(root, "packages", "a"));
    expect(result.projectName).toBe("pkg-a");
    expect(result.workspaceRoot).toBe(root);
    expect(result.workspaceMemberPatterns).toEqual(["packages/*"]);
    expect(result.isWorkspaceMember).toBe(true);
    expect(result.isVirtualWorkspaceRoot).toBe(false);
    expect(result.uvLockPath).toBe(path.join(root, "uv.lock"));
    expect(result.projectEnvironment).toBe(
      path.join(root, "packages", "a", ".venv"),
    );
    expect(result.members.map((m) => m.dir).sort()).toEqual(
      [path.join(root, "packages", "a"), path.join(root, "packages", "b")].sort(),
    );
    expect(
      result.members.find((m) => m.dir === path.join(root, "packages", "b"))?.name,
    ).toBe("pkg-b");
    expect(result.unknown).toEqual([]);
  });

  it("a virtual workspace root (no [project]) is reported as such", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml": '[tool.uv.workspace]\nmembers = ["packages/*"]\n',
      "packages/a/pyproject.toml": pyprojectToml("pkg-a"),
    });
    const result = discoverPythonProject(path.join(root, "packages", "a"));
    expect(result.workspaceRoot).toBe(root);
    expect(result.projectRoot).toBe(path.join(root, "packages", "a"));
    expect(result.isVirtualWorkspaceRoot).toBe(true);
    expect(result.isWorkspaceMember).toBe(true);
  });

  it("a project outside the member globs is not a member", () => {
    const root = uvWorkspace();
    writeTree(root, { "other/pyproject.toml": pyprojectToml("other") });
    const result = discoverPythonProject(path.join(root, "other"));
    expect(result.workspaceRoot).toBe(root);
    expect(result.isWorkspaceMember).toBe(false);
  });

  it("a non-empty workspace exclude list is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml":
        pyprojectToml("root") +
        '\n[tool.uv.workspace]\nmembers = ["packages/*"]\nexclude = ["packages/b"]\n',
      "packages/a/pyproject.toml": pyprojectToml("pkg-a"),
    });
    const result = discoverPythonProject(path.join(root, "packages", "a"));
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.uv-workspace-exclude-unsupported",
    );
  });

  it("a missing members list is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml": pyprojectToml("root") + "\n[tool.uv.workspace]\n",
      "packages/a/pyproject.toml": pyprojectToml("pkg-a"),
    });
    const result = discoverPythonProject(path.join(root, "packages", "a"));
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.uv-workspace-members-missing",
    );
  });

  it("an unsupported member glob is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml":
        pyprojectToml("root") +
        '\n[tool.uv.workspace]\nmembers = ["packages/{a,b}"]\n',
      "packages/a/pyproject.toml": pyprojectToml("pkg-a"),
    });
    const result = discoverPythonProject(path.join(root, "packages", "a"));
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.unsupported-workspace-glob",
    );
    expect(result.isWorkspaceMember).toBeUndefined();
  });

  it("two competing uv workspace roots that both claim the project are UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml":
        pyprojectToml("root") +
        '\n[tool.uv.workspace]\nmembers = ["packages/**"]\n',
      "packages/inner/pyproject.toml":
        pyprojectToml("inner") + '\n[tool.uv.workspace]\nmembers = ["*"]\n',
      "packages/inner/deep/pyproject.toml": pyprojectToml("deep"),
    });
    const result = discoverPythonProject(
      path.join(root, "packages", "inner", "deep"),
    );
    expect(result.workspaceRoot).toBe(path.join(root, "packages", "inner"));
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.competing-workspace-roots",
    );
  });

  it("the workspace .venv is found when the project has none", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml":
        pyprojectToml("root") +
        '\n[tool.uv.workspace]\nmembers = ["packages/*"]\n',
      ".venv": null,
      "packages/a/pyproject.toml": pyprojectToml("pkg-a"),
    });
    const result = discoverPythonProject(path.join(root, "packages", "a"));
    expect(result.discoveredVenvPath).toBe(path.join(root, ".venv"));
    // Discovery's raw projectEnvironment is still the member's own
    // .venv (discovery reports the nearest project's default). The
    // uv resolver pins the workspace-root .venv for members
    // (P044-FIX-T012-R02, P1-2: uv workspaces share one environment
    // at the root), so this field is NOT the reported target for a
    // member — see tests/resolver/uv/uvProject.test.ts.
    expect(result.projectEnvironment).toBe(
      path.join(root, "packages", "a", ".venv"),
    );
  });
});

describe("discoverPythonProject: mixed Node/Python trees", () => {
  it("a Node package.json does not confuse Python discovery", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo"),
      "pyproject.toml": pyprojectToml("pyproj"),
    });
    const result = discoverPythonProject(root);
    expect(result.projectRoot).toBe(root);
    expect(result.unknown).toEqual([]);
  });
});
