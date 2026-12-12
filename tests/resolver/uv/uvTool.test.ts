// P044-T007: uv tool-operation resolver tests (uv tool install / upgrade).
//
// Covers PROJECT_BOOK.md §6.3 tool operations: the isolated tool
// environment <tool-dir>/<tool> plus the user executable/bin
// directory (UV_TOOL_DIR / UV_TOOL_BIN_DIR or the Linux/macOS
// platform defaults; on Windows explicit variables are required,
// else UNKNOWN). Every layout is synthetic.

import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveUv } from "../../../src/resolver/uvResolver.js";
import {
  cleanupTempDirs,
  parseUv,
  pyprojectToml,
  tempDir,
  writeTree,
} from "./helpers.js";

afterEach(() => {
  cleanupTempDirs();
});

function tool(
  command: string,
  cwd: string,
  environment: Record<string, string>,
  platform: "linux" | "darwin" | "win32" = "linux",
) {
  return resolveUv(parseUv(command), { cwd, platform, environment });
}

function ruleIds(result: { reasons: Array<{ ruleId: string }> }): string[] {
  return result.reasons.map((r) => r.ruleId);
}

function pathOf(
  result: { paths: Array<{ kind: string; path?: string }> },
  kind: string,
): string | undefined {
  return result.paths.find((p) => p.kind === kind)?.path;
}

describe("uv tool install: explicit UV_TOOL_DIR", () => {
  it("targets <tool-dir>/ruff and cites the golden rule IDs (C004 shape)", () => {
    const cwd = tempDir();
    const toolDir = path.join(cwd, "tools");
    const result = tool("uv tool install ruff", cwd, {
      HOME: path.join(cwd, "home"),
      UV_TOOL_DIR: toolDir,
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetKind).toBe("UV_TOOL_ENV");
    expect(result.targetPath).toBe(path.join(toolDir, "ruff"));
    expect(ruleIds(result)).toEqual(["uv.tool-install", "uv.tool-dir"]);
    expect(result.fileEffects).toEqual([]);
    expect(result.unknownReasons).toEqual([]);
  });

  it("honours an explicit UV_TOOL_BIN_DIR for the executables directory", () => {
    const cwd = tempDir();
    const binDir = path.join(cwd, "mybin");
    const result = tool("uv tool install ruff", cwd, {
      HOME: path.join(cwd, "home"),
      UV_TOOL_DIR: path.join(cwd, "tools"),
      UV_TOOL_BIN_DIR: binDir,
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(pathOf(result, "tool-bin-dir")).toBe(binDir);
    expect(result.reasons[1]?.message).toContain(binDir);
  });

  it("does NOT use VIRTUAL_ENV or the project .venv (tool/add non-confusion)", () => {
    const cwd = tempDir();
    const venv = tempDir();
    const result = tool("uv tool install ruff", cwd, {
      HOME: path.join(cwd, "home"),
      UV_TOOL_DIR: path.join(cwd, "tools"),
      VIRTUAL_ENV: venv,
      UV_PROJECT_ENVIRONMENT: path.join(cwd, "proj-env"),
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(cwd, "tools", "ruff"));
  });
});

describe("uv tool install: platform defaults (Linux/macOS)", () => {
  it("derives the tool dir from HOME on Linux", () => {
    const cwd = tempDir();
    const home = path.join(cwd, "home");
    const result = tool("uv tool install ruff", cwd, { HOME: home });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(
      path.join(home, ".local", "share", "uv", "tools", "ruff"),
    );
    expect(pathOf(result, "tool-bin-dir")).toBe(
      path.join(home, ".local", "bin"),
    );
  });

  it("derives the tool dir from XDG_DATA_HOME when set", () => {
    const cwd = tempDir();
    const xdg = path.join(cwd, "xdg");
    const result = tool("uv tool install ruff", cwd, {
      HOME: path.join(cwd, "home"),
      XDG_DATA_HOME: xdg,
    });
    expect(result.targetPath).toBe(path.join(xdg, "uv", "tools", "ruff"));
  });

  it("derives the tool dir from HOME on macOS", () => {
    const cwd = tempDir();
    const home = path.join(cwd, "home");
    const result = tool("uv tool install ruff", cwd, { HOME: home }, "darwin");
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(
      path.join(home, ".local", "share", "uv", "tools", "ruff"),
    );
  });

  it("is UNKNOWN on Linux with no HOME and no explicit tool dirs", () => {
    const cwd = tempDir();
    const result = tool("uv tool install ruff", cwd, {});
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.targetPath).toBeUndefined();
    expect(result.unknownReasons.join(" ")).toContain("UV_TOOL_DIR");
  });
});

describe("uv tool install: Windows", () => {
  it("is UNKNOWN without explicit UV_TOOL_DIR / UV_TOOL_BIN_DIR", () => {
    const cwd = tempDir();
    const result = tool(
      "uv tool install ruff",
      cwd,
      { USERPROFILE: "C:\\Users\\sam" },
      "win32",
    );
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.targetPath).toBeUndefined();
    expect(result.unknownReasons.join(" ")).toContain("UV_TOOL_DIR");
    expect(result.unknownReasons.join(" ")).toContain("UV_TOOL_BIN_DIR");
  });

  it("is DETERMINATE with explicit UV_TOOL_DIR and UV_TOOL_BIN_DIR", () => {
    const cwd = tempDir();
    const result = tool(
      "uv tool install ruff",
      cwd,
      {
        UV_TOOL_DIR: "C:\\Users\\sam\\AppData\\Local\\uv\\tools",
        UV_TOOL_BIN_DIR: "C:\\Users\\sam\\AppData\\Local\\uv\\bin",
      },
      "win32",
    );
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetKind).toBe("UV_TOOL_ENV");
    // path.normalize on this (Linux) host keeps the backslashes as
    // literal characters; only the joined tool name is asserted.
    expect(result.targetPath?.endsWith("ruff")).toBe(true);
  });
});

describe("uv tool install: --from, --with, multiple tools", () => {
  it("--from installs the named tool from another package; the env is named after the tool", () => {
    const cwd = tempDir();
    const result = tool("uv tool install --from httpie http", cwd, {
      HOME: path.join(cwd, "home"),
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath?.endsWith(path.join("tools", "http"))).toBe(true);
    expect(
      result.assumptions.some((a) => a.includes('--from "httpie"')),
    ).toBe(true);
  });

  it("installing several tools at once targets the tool directory as a whole", () => {
    const cwd = tempDir();
    const home = path.join(cwd, "home");
    const result = tool("uv tool install ruff black", cwd, { HOME: home });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(
      path.join(home, ".local", "share", "uv", "tools"),
    );
    const envDirs = result.paths
      .filter((p) => p.kind === "tool-environment")
      .map((p) => p.path);
    expect(envDirs).toContain(path.join(home, ".local", "share", "uv", "tools", "ruff"));
    expect(envDirs).toContain(path.join(home, ".local", "share", "uv", "tools", "black"));
  });

  it("a tool name containing a path separator is UNKNOWN", () => {
    const cwd = tempDir();
    const result = tool("uv tool install foo/bar", cwd, {
      HOME: path.join(cwd, "home"),
    });
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.unknownReasons.join(" ")).toContain("foo/bar");
  });
});

describe("uv tool upgrade", () => {
  it("targets the named tool environment", () => {
    const cwd = tempDir();
    const home = path.join(cwd, "home");
    const result = tool("uv tool upgrade ruff", cwd, { HOME: home });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetKind).toBe("UV_TOOL_ENV");
    expect(result.targetPath).toBe(
      path.join(home, ".local", "share", "uv", "tools", "ruff"),
    );
    expect(ruleIds(result)).toEqual(["uv.tool-upgrade", "uv.tool-dir"]);
  });

  it("--all targets the tool directory as a whole", () => {
    const cwd = tempDir();
    const home = path.join(cwd, "home");
    const result = tool("uv tool upgrade --all", cwd, { HOME: home });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(
      path.join(home, ".local", "share", "uv", "tools"),
    );
  });

  it("is UNKNOWN on Windows without explicit tool dirs", () => {
    const cwd = tempDir();
    const result = tool(
      "uv tool upgrade ruff",
      cwd,
      { USERPROFILE: "C:\\Users\\sam" },
      "win32",
    );
    expect(result.verdict).toBe("UNKNOWN");
  });
});

describe("add vs pip vs tool non-confusion", () => {
  it("uv add, uv pip install and uv tool install of the same package land in three different places", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml": pyprojectToml("pyproj"),
      ".venv": null,
    });
    const venv = tempDir();
    const home = path.join(root, "home");
    const env = {
      HOME: home,
      VIRTUAL_ENV: venv,
    };
    const add = resolveUv(parseUv("uv add ruff"), {
      cwd: root,
      platform: "linux",
      environment: env,
    });
    const pip = resolveUv(parseUv("uv pip install ruff"), {
      cwd: root,
      platform: "linux",
      environment: env,
    });
    const toolResult = resolveUv(parseUv("uv tool install ruff"), {
      cwd: root,
      platform: "linux",
      environment: env,
    });
    expect(add.targetPath).toBe(path.join(root, ".venv"));
    expect(pip.targetPath).toBe(venv);
    expect(toolResult.targetPath).toBe(
      path.join(home, ".local", "share", "uv", "tools", "ruff"),
    );
    expect(
      new Set([add.targetPath, pip.targetPath, toolResult.targetPath]).size,
    ).toBe(3);
    expect(add.targetKind).toBe("PYTHON_PROJECT_ENV");
    expect(pip.targetKind).toBe("PYTHON_PIP_ENV");
    expect(toolResult.targetKind).toBe("UV_TOOL_ENV");
  });

  it("uv lock is not an environment install even though the project has a .venv", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml": pyprojectToml("pyproj"),
      "uv.lock": "",
      ".venv": null,
    });
    const result = resolveUv(parseUv("uv lock"), {
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(root, "uv.lock"));
    expect(result.targetPath).not.toBe(path.join(root, ".venv"));
  });
});
