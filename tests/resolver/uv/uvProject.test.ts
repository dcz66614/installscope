// P044-T007: uv project-operation resolver tests (uv add / sync / lock).
//
// Covers PROJECT_BOOK.md §6.3 project operations: the project
// environment (default .venv, UV_PROJECT_ENVIRONMENT override),
// --active opt-in to VIRTUAL_ENV, and the add/sync/lock file effects.
// Every layout is synthetic, built in a fresh temp dir per test.

import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveUv } from "../../../src/resolver/uvResolver.js";
import { validateInstallScopeReport } from "../../../src/domain/schema.js";
import { uvResolutionToReport } from "../../../src/resolver/uvResolver.js";
import {
  cleanupTempDirs,
  parseUv,
  parseUvResult,
  pyprojectToml,
  tempDir,
  workspacePyproject,
  writeTree,
} from "./helpers.js";

afterEach(() => {
  cleanupTempDirs();
});

function ruleIds(result: { reasons: Array<{ ruleId: string }> }): string[] {
  return result.reasons.map((r) => r.ruleId);
}

function effectOf(
  result: { fileEffects: Array<{ path: string; effect: string }> },
  filePath: string,
): string | undefined {
  return result.fileEffects.find((e) => e.path === filePath)?.effect;
}

/** A standalone uv project with .venv and uv.lock, cwd at its root. */
function standaloneProject() {
  const root = tempDir();
  writeTree(root, {
    "pyproject.toml": pyprojectToml("pyproj"),
    "uv.lock": "",
    ".venv": null,
  });
  return root;
}

describe("uv add: default project environment", () => {
  it("targets <project>/.venv, writes pyproject.toml, may write uv.lock (golden C005 shape)", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv add ruff"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetKind).toBe("PYTHON_PROJECT_ENV");
    expect(result.targetPath).toBe(path.join(root, ".venv"));
    expect(result.projectRoot).toBe(root);
    expect(ruleIds(result)).toEqual([
      "uv.project-add",
      "uv.project-environment",
    ]);
    expect(effectOf(result, path.join(root, "pyproject.toml"))).toBe(
      "WILL_WRITE",
    );
    expect(effectOf(result, path.join(root, "uv.lock"))).toBe("MAY_WRITE");
    expect(result.unknownReasons).toEqual([]);
    // The resolution converts to a schema-valid report.
    expect(validateInstallScopeReport(uvResolutionToReport(result, {
      cwd: root,
      platform: "linux",
      environment: {},
    })).ok).toBe(true);
  });

  it("works from a subdirectory of the project", () => {
    const root = standaloneProject();
    writeTree(root, { "src/app": null });
    const result = resolveUv(parseUv("uv add ruff"), {
      cwd: path.join(root, "src", "app"),
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(root, ".venv"));
    expect(result.projectRoot).toBe(root);
  });

  it("targets the project environment even when the .venv directory does not exist yet (uv creates it)", () => {
    const root = tempDir();
    writeTree(root, { "pyproject.toml": pyprojectToml("pyproj") });
    const result = resolveUv(parseUv("uv add ruff"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(root, ".venv"));
  });
});

describe("uv add: UV_PROJECT_ENVIRONMENT override", () => {
  it("uses an absolute UV_PROJECT_ENVIRONMENT instead of .venv", () => {
    const root = standaloneProject();
    const custom = tempDir();
    const result = resolveUv(parseUv("uv add ruff"), {
      cwd: root,
      platform: "linux",
      environment: { UV_PROJECT_ENVIRONMENT: custom },
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(custom);
    expect(result.reasons[1]?.message).toContain("UV_PROJECT_ENVIRONMENT");
  });

  it("resolves a relative UV_PROJECT_ENVIRONMENT against the project root", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv add ruff"), {
      cwd: root,
      platform: "linux",
      environment: { UV_PROJECT_ENVIRONMENT: "envs/custom" },
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(root, "envs", "custom"));
    expect(
      result.assumptions.some((a) =>
        a.includes('relative UV_PROJECT_ENVIRONMENT "envs/custom"'),
      ),
    ).toBe(true);
  });

  it("a member cwd with a relative override resolves against the workspace root (FIX-R1, P1-R1-01)", () => {
    // GPT final review R1 counterexample: cwd=/repo/packages/api,
    // UV_PROJECT_ENVIRONMENT=.venvs/shared → /repo/.venvs/shared.
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml":
        pyprojectToml("root") +
        '\n[tool.uv.workspace]\nmembers = ["packages/*"]\n',
      "uv.lock": "",
      ".venvs": null,
      "packages/api/pyproject.toml": pyprojectToml("api"),
    });
    const result = resolveUv(parseUv("uv add ruff"), {
      cwd: path.join(root, "packages", "api"),
      platform: "linux",
      environment: { UV_PROJECT_ENVIRONMENT: ".venvs/shared" },
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetKind).toBe("PYTHON_PROJECT_ENV");
    expect(result.targetPath).toBe(path.join(root, ".venvs", "shared"));
    expect(result.workspaceRoot).toBe(root);
    expect(result.projectRoot).toBe(path.join(root, "packages", "api"));
  });

  it("an unsupported managerVersion makes a project operation UNKNOWN (FIX-R1, P1-R1-02)", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv add ruff"), {
      cwd: root,
      platform: "linux",
      environment: {},
      managerVersion: "99.99.99",
    });
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.targetPath).toBeUndefined();
    expect(ruleIds(result)).toContain("uv.version-unsupported");
  });

  it("a supported managerVersion does not change a project operation (FIX-R1, P1-R1-02)", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv add ruff"), {
      cwd: root,
      platform: "linux",
      environment: {},
      managerVersion: "0.8.0",
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetKind).toBe("PYTHON_PROJECT_ENV");
    expect(result.targetPath).toBe(path.join(root, ".venv"));
  });
});

describe("uv add: VIRTUAL_ENV / CONDA_PREFIX must not hijack project operations", () => {
  it("ignores a set VIRTUAL_ENV and still targets the project .venv", () => {
    const root = standaloneProject();
    const otherVenv = tempDir();
    const result = resolveUv(parseUv("uv add ruff"), {
      cwd: root,
      platform: "linux",
      environment: { VIRTUAL_ENV: otherVenv },
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(root, ".venv"));
    expect(result.targetPath).not.toBe(otherVenv);
  });

  it("ignores a set CONDA_PREFIX and still targets the project .venv", () => {
    const root = standaloneProject();
    const conda = tempDir();
    const result = resolveUv(parseUv("uv add ruff"), {
      cwd: root,
      platform: "linux",
      environment: { CONDA_PREFIX: conda },
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(root, ".venv"));
  });

  it("ignores UV_TOOL_DIR / UV_TOOL_BIN_DIR (tool dirs are not project targets)", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv add ruff"), {
      cwd: root,
      platform: "linux",
      environment: {
        UV_TOOL_DIR: "/tmp/tools",
        UV_TOOL_BIN_DIR: "/tmp/bin",
      },
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(root, ".venv"));
  });
});

describe("uv add/sync: --active", () => {
  it("--active selects the VIRTUAL_ENV environment", () => {
    const root = standaloneProject();
    const active = tempDir();
    const result = resolveUv(parseUv("uv add --active ruff"), {
      cwd: root,
      platform: "linux",
      environment: { VIRTUAL_ENV: active },
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetKind).toBe("PYTHON_PROJECT_ENV");
    expect(result.targetPath).toBe(active);
    expect(ruleIds(result)).toContain("uv.project-active");
  });

  it("--active without VIRTUAL_ENV is UNKNOWN and names the missing variable", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv sync --active"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.targetPath).toBeUndefined();
    expect(result.targetKind).toBe("UNKNOWN");
    expect(result.unknownReasons.join(" ")).toContain("VIRTUAL_ENV");
    expect(
      validateInstallScopeReport(
        uvResolutionToReport(result, {
          cwd: root,
          platform: "linux",
          environment: {},
        }),
      ).ok,
    ).toBe(true);
  });

  it("--active with VIRTUAL_ENV pointing at a nonexistent directory is UNKNOWN", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv add --active ruff"), {
      cwd: root,
      platform: "linux",
      environment: { VIRTUAL_ENV: path.join(root, "no-such-venv") },
    });
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.unknownReasons.join(" ")).toContain("VIRTUAL_ENV");
  });

  it("--active wins over UV_PROJECT_ENVIRONMENT", () => {
    const root = standaloneProject();
    const active = tempDir();
    const custom = tempDir();
    const result = resolveUv(parseUv("uv add --active ruff"), {
      cwd: root,
      platform: "linux",
      environment: {
        VIRTUAL_ENV: active,
        UV_PROJECT_ENVIRONMENT: custom,
      },
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(active);
  });
});

describe("uv add: flags that change file effects", () => {
  it("--no-sync writes the manifest + lockfile only; the target is the project metadata, not the environment (FIX-R1, P2-R1-01)", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv add --no-sync ruff"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("DETERMINATE");
    // R04 amendment: --no-sync never syncs the environment, so the
    // target is the metadata (manifest), not <project>/.venv.
    expect(result.targetKind).toBe("PROJECT_METADATA");
    expect(result.targetPath).toBe(path.join(root, "pyproject.toml"));
    expect(result.paths.map((p) => p.kind)).not.toContain(
      "project-environment",
    );
    expect(effectOf(result, path.join(root, "pyproject.toml"))).toBe(
      "WILL_WRITE",
    );
    expect(effectOf(result, path.join(root, "uv.lock"))).toBe("MAY_WRITE");
    expect(result.reasons[0]?.ruleId).toBe("uv.project-add-no-sync");
    expect(result.reasons[0]?.message).toContain("--no-sync");
  });

  it("--frozen makes the lockfile READ_ONLY", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv add --frozen ruff"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(effectOf(result, path.join(root, "uv.lock"))).toBe("READ_ONLY");
    expect(effectOf(result, path.join(root, "pyproject.toml"))).toBe(
      "WILL_WRITE",
    );
  });

  it("--locked makes the lockfile READ_ONLY", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv add --locked ruff"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(effectOf(result, path.join(root, "uv.lock"))).toBe("READ_ONLY");
  });

  it("--system is UNKNOWN: no system Python path is ever inferred", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv add --system ruff"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.targetPath).toBeUndefined();
    expect(result.unknownReasons.join(" ")).toContain("--system");
  });
});

describe("uv sync", () => {
  it("targets the project environment; manifest READ_ONLY, lockfile MAY_WRITE", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv sync"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetKind).toBe("PYTHON_PROJECT_ENV");
    expect(result.targetPath).toBe(path.join(root, ".venv"));
    expect(ruleIds(result)).toEqual([
      "uv.project-sync",
      "uv.project-environment",
    ]);
    expect(effectOf(result, path.join(root, "pyproject.toml"))).toBe(
      "READ_ONLY",
    );
    expect(effectOf(result, path.join(root, "uv.lock"))).toBe("MAY_WRITE");
  });

  it("--check makes the lockfile READ_ONLY", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv sync --check"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(effectOf(result, path.join(root, "uv.lock"))).toBe("READ_ONLY");
    expect(result.reasons[0]?.message).toContain("--check");
  });

  it("--frozen makes the lockfile READ_ONLY", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv sync --frozen"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(effectOf(result, path.join(root, "uv.lock"))).toBe("READ_ONLY");
  });
});

describe("uv lock", () => {
  it("writes uv.lock only and installs into no environment", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv lock"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetKind).toBe("LOCKFILE");
    expect(result.targetPath).toBe(path.join(root, "uv.lock"));
    expect(effectOf(result, path.join(root, "uv.lock"))).toBe("WILL_WRITE");
    expect(effectOf(result, path.join(root, "pyproject.toml"))).toBe(
      "READ_ONLY",
    );
    expect(result.reasons[0]?.ruleId).toBe("uv.project-lock");
    expect(result.reasons[0]?.message).toContain(
      "does not install into any environment",
    );
  });

  it("--check only verifies the lockfile", () => {
    const root = standaloneProject();
    const result = resolveUv(parseUv("uv lock --check"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(effectOf(result, path.join(root, "uv.lock"))).toBe("READ_ONLY");
  });

  it("is UNKNOWN with no project anywhere above the cwd", () => {
    const root = tempDir();
    const result = resolveUv(parseUv("uv lock"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.targetPath).toBeUndefined();
    // R03 (T012 review P3-1): the no-project UNKNOWN must still carry
    // a derivation reason, never an empty reasons array.
    expect(result.reasons.length).toBeGreaterThan(0);
    expect(result.reasons.map((r) => r.ruleId)).toContain("uv.no-project");
  });
});

describe("uv add/sync: no project found", () => {
  it("uv add with no pyproject.toml anywhere is UNKNOWN", () => {
    const root = tempDir();
    const result = resolveUv(parseUv("uv add ruff"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.targetPath).toBeUndefined();
    expect(result.unknownReasons.length).toBeGreaterThan(0);
  });

  it("no-project UNKNOWN carries a uv.no-project reason mirroring the unknown reason (R03, T012 review P3-1)", () => {
    // Regression: the no-project path used to return `reasons: []`
    // while `unknownReasons` held the explanation, so the UI's
    // explanation chain rendered empty. The reason chain must never
    // be empty for a report that has an explanation.
    for (const command of ["uv add ruff", "uv sync", "uv lock"]) {
      const root = tempDir();
      const result = resolveUv(parseUv(command), {
        cwd: root,
        platform: "linux",
        environment: {},
      });
      expect(result.verdict).toBe("UNKNOWN");
      expect(result.reasons.length).toBeGreaterThan(0);
      const noProject = result.reasons.find((r) => r.ruleId === "uv.no-project");
      expect(noProject).toBeDefined();
      expect(result.unknownReasons).toContain(noProject?.message);
    }
  });

  it("a pyproject.toml without [project] is not a uv project", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml": '[tool.black]\nline-length = 88\n',
    });
    const result = resolveUv(parseUv("uv add ruff"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("UNKNOWN");
  });
});

describe("uv workspace: --package and workspace lockfile", () => {
  function workspace() {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml": workspacePyproject(["packages/*"]),
      "uv.lock": "",
      "packages/api/pyproject.toml": pyprojectToml("api"),
      "packages/web/pyproject.toml": pyprojectToml("web"),
    });
    return root;
  }

  it("uv add --package api writes the member manifest and the workspace lockfile", () => {
    const root = workspace();
    const result = resolveUv(parseUv("uv add --package api ruff"), {
      cwd: path.join(root, "packages", "api"),
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.projectRoot).toBe(path.join(root, "packages", "api"));
    expect(result.workspaceRoot).toBe(root);
    expect(effectOf(result, path.join(root, "packages", "api", "pyproject.toml"))).toBe(
      "WILL_WRITE",
    );
    expect(effectOf(result, path.join(root, "uv.lock"))).toBe("MAY_WRITE");
  });

  // P044-FIX-T012-R02 (P1-2): uv workspaces share ONE environment at
  // the workspace root — "All members install into the workspace
  // root's `.venv`" (uv docs, Workspaces). A member's own `.venv`
  // applies only when the member is itself a standalone project.
  it("uv add from a member directory targets the workspace-root .venv", () => {
    const root = workspace();
    const result = resolveUv(parseUv("uv add requests"), {
      cwd: path.join(root, "packages", "api"),
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetKind).toBe("PYTHON_PROJECT_ENV");
    expect(result.targetPath).toBe(path.join(root, ".venv"));
    expect(result.projectRoot).toBe(path.join(root, "packages", "api"));
    expect(result.workspaceRoot).toBe(root);
    expect(effectOf(result, path.join(root, "packages", "api", "pyproject.toml"))).toBe(
      "WILL_WRITE",
    );
    expect(effectOf(result, path.join(root, "uv.lock"))).toBe("MAY_WRITE");
  });

  it("uv sync from a member directory targets the workspace-root .venv", () => {
    const root = workspace();
    const result = resolveUv(parseUv("uv sync"), {
      cwd: path.join(root, "packages", "api"),
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetKind).toBe("PYTHON_PROJECT_ENV");
    expect(result.targetPath).toBe(path.join(root, ".venv"));
    expect(effectOf(result, path.join(root, "packages", "api", "pyproject.toml"))).toBe(
      "READ_ONLY",
    );
    expect(effectOf(result, path.join(root, "uv.lock"))).toBe("MAY_WRITE");
  });

  it("UV_PROJECT_ENVIRONMENT still wins over the workspace-root .venv for a member", () => {
    const root = workspace();
    const result = resolveUv(parseUv("uv add requests"), {
      cwd: path.join(root, "packages", "api"),
      platform: "linux",
      environment: { UV_PROJECT_ENVIRONMENT: "/work/custom-env" },
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe("/work/custom-env");
  });

  it("uv add --active from a member directory still targets VIRTUAL_ENV", () => {
    const root = workspace();
    const active = path.join(root, "active-env");
    writeTree(root, { "active-env": null });
    const result = resolveUv(parseUv("uv add --active requests"), {
      cwd: path.join(root, "packages", "api"),
      platform: "linux",
      environment: { VIRTUAL_ENV: active },
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(active);
  });

  it("uv add --package with an unknown member is UNKNOWN", () => {
    const root = workspace();
    const result = resolveUv(parseUv("uv add --package ghost ruff"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.unknownReasons.join(" ")).toContain('"ghost"');
  });

  it("uv add --project selects a different project directory", () => {
    const root = workspace();
    const other = tempDir();
    writeTree(other, {
      "pyproject.toml": pyprojectToml("other"),
      ".venv": null,
    });
    const result = resolveUv(parseUv(`uv add --project ${other} ruff`), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(other, ".venv"));
    expect(result.projectRoot).toBe(other);
  });

  it("uv add --project pointing at a nonexistent directory is UNKNOWN", () => {
    const root = workspace();
    const result = resolveUv(
      parseUv(`uv add --project ${path.join(root, "nope")} ruff`),
      { cwd: root, platform: "linux", environment: {} },
    );
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.unknownReasons.join(" ")).toContain("--project");
  });
});

describe("parser contract the resolver relies on (T003 flags)", () => {
  it("uv --python add ruff fails closed with command.unknown-action (the --python swallows 'add')", () => {
    const result = parseUvResult("uv --python add ruff");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.ruleId).toBe("command.unknown-action");
  });

  it("uv pip install --active fails closed: --active is a project-operation flag only", () => {
    const result = parseUvResult("uv pip install --active ruff");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.ruleId).toBe("command.unknown-flag");
  });

  it("uv lock --active fails closed: lock touches no environment", () => {
    const result = parseUvResult("uv lock --active");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.ruleId).toBe("command.unknown-flag");
  });
});
