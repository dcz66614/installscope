// P044-T007: uv pip-operation resolver tests (uv pip install / sync).
//
// Covers PROJECT_BOOK.md §6.3 pip operations and the uv pip
// environment discovery order (uv docs, pip/environments — R9):
// VIRTUAL_ENV, then CONDA_PREFIX, then the nearest .venv, then
// --python / UV_PYTHON, then --system. UV_PROJECT_ENVIRONMENT is
// deliberately NOT a pip input. Every layout is synthetic.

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

function pipInstall(
  command: string,
  cwd: string,
  environment: Record<string, string>,
) {
  return resolveUv(parseUv(command), {
    cwd,
    platform: "linux",
    environment,
  });
}

describe("uv pip install: VIRTUAL_ENV first", () => {
  it("targets VIRTUAL_ENV when it exists", () => {
    const cwd = tempDir();
    const venv = tempDir();
    const result = pipInstall("uv pip install ruff", cwd, {
      VIRTUAL_ENV: venv,
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetKind).toBe("PYTHON_PIP_ENV");
    expect(result.targetPath).toBe(venv);
    expect(result.reasons[0]?.ruleId).toBe("uv.pip-virtual-env");
    expect(result.fileEffects).toEqual([]);
  });

  it("VIRTUAL_ENV pointing at a nonexistent directory is UNKNOWN", () => {
    const cwd = tempDir();
    const result = pipInstall("uv pip install ruff", cwd, {
      VIRTUAL_ENV: path.join(cwd, "ghost-venv"),
    });
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.targetPath).toBeUndefined();
    expect(result.unknownReasons.join(" ")).toContain("VIRTUAL_ENV");
  });

  it("VIRTUAL_ENV wins over CONDA_PREFIX and over a nearby .venv", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml": pyprojectToml("pyproj"),
      ".venv": null,
    });
    const venv = tempDir();
    const conda = tempDir();
    const result = pipInstall("uv pip install ruff", root, {
      VIRTUAL_ENV: venv,
      CONDA_PREFIX: conda,
    });
    expect(result.targetPath).toBe(venv);
  });
});

describe("uv pip install: CONDA_PREFIX second", () => {
  it("targets CONDA_PREFIX when VIRTUAL_ENV is unset", () => {
    const cwd = tempDir();
    const conda = tempDir();
    const result = pipInstall("uv pip install ruff", cwd, {
      CONDA_PREFIX: conda,
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetKind).toBe("PYTHON_PIP_ENV");
    expect(result.targetPath).toBe(conda);
    expect(result.reasons[0]?.ruleId).toBe("uv.pip-conda-prefix");
  });

  it("CONDA_PREFIX pointing at a nonexistent directory is UNKNOWN", () => {
    const cwd = tempDir();
    const result = pipInstall("uv pip install ruff", cwd, {
      CONDA_PREFIX: path.join(cwd, "ghost-conda"),
    });
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.unknownReasons.join(" ")).toContain("CONDA_PREFIX");
  });
});

describe("uv pip install: nearest .venv", () => {
  it("uses the .venv in the current directory", () => {
    const cwd = tempDir();
    writeTree(cwd, { ".venv": null });
    const result = pipInstall("uv pip install ruff", cwd, {});
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(cwd, ".venv"));
    expect(result.reasons[0]?.ruleId).toBe("uv.pip-nearest-venv");
  });

  it("uses the .venv in the nearest parent directory", () => {
    const root = tempDir();
    writeTree(root, { ".venv": null, "src/deep": null });
    const result = pipInstall(
      "uv pip install ruff",
      path.join(root, "src", "deep"),
      {},
    );
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(root, ".venv"));
  });

  it("prefers the nearer .venv when several ancestors have one", () => {
    const root = tempDir();
    writeTree(root, { ".venv": null, "sub/.venv": null });
    const result = pipInstall(
      "uv pip install ruff",
      path.join(root, "sub"),
      {},
    );
    expect(result.targetPath).toBe(path.join(root, "sub", ".venv"));
  });

  it("does NOT use UV_PROJECT_ENVIRONMENT for pip (project/pip non-confusion)", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml": pyprojectToml("pyproj"),
      ".venv": null,
    });
    const custom = tempDir();
    const result = pipInstall("uv pip install ruff", root, {
      UV_PROJECT_ENVIRONMENT: custom,
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(root, ".venv"));
    expect(result.targetPath).not.toBe(custom);
  });

  it("does NOT use the project .venv when the cwd is outside the project", () => {
    const root = tempDir();
    writeTree(root, {
      "pyproject.toml": pyprojectToml("pyproj"),
      ".venv": null,
    });
    const elsewhere = tempDir();
    const result = pipInstall("uv pip install ruff", elsewhere, {});
    expect(result.verdict).toBe("UNKNOWN");
  });

  it("no environment anywhere is UNKNOWN (uv would prompt to create one)", () => {
    const cwd = tempDir();
    const result = pipInstall("uv pip install ruff", cwd, {});
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.targetPath).toBeUndefined();
    expect(result.unknownReasons.join(" ")).toContain("VIRTUAL_ENV");
  });
});

describe("uv pip install: --system and --python", () => {
  it("--system is UNKNOWN: no system Python path is ever inferred", () => {
    const cwd = tempDir();
    writeTree(cwd, { ".venv": null });
    const result = pipInstall("uv pip install --system ruff", cwd, {});
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.targetPath).toBeUndefined();
    expect(result.targetKind).toBe("UNKNOWN");
    expect(result.unknownReasons.join(" ")).toContain("--system");
    // --system skips the .venv that would otherwise win.
    expect(result.paths).toEqual([
      { kind: "system-python", status: "UNKNOWN" },
    ]);
  });

  it("--python with a version spec is UNKNOWN (no interpreter to locate)", () => {
    const cwd = tempDir();
    const result = pipInstall("uv pip install --python 3.12 ruff", cwd, {});
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.unknownReasons.join(" ")).toContain('"3.12"');
  });

  it("--python with a venv interpreter path resolves to the venv root", () => {
    const root = tempDir();
    writeTree(root, { "myenv/bin": null, "myenv/pyvenv.cfg": "" });
    const interpreter = path.join(root, "myenv", "bin", "python");
    const result = pipInstall(
      `uv pip install --python ${interpreter} ruff`,
      root,
      {},
    );
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetKind).toBe("PYTHON_PIP_ENV");
    expect(result.targetPath).toBe(path.join(root, "myenv"));
    expect(result.reasons[0]?.ruleId).toBe("uv.pip-python");
  });

  it("--python with a nonexistent interpreter path is UNKNOWN", () => {
    const cwd = tempDir();
    const result = pipInstall(
      `uv pip install --python ${path.join(cwd, "nope", "bin", "python")} ruff`,
      cwd,
      {},
    );
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.unknownReasons.join(" ")).toContain("--python");
  });

  it("--python with a non-venv interpreter path is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, { "usr/bin": null });
    const result = pipInstall(
      `uv pip install --python ${path.join(root, "usr", "bin", "python3.12")} ruff`,
      root,
      {},
    );
    expect(result.verdict).toBe("UNKNOWN");
  });

  it("UV_PYTHON (env) behaves like --python: a version spec is UNKNOWN", () => {
    const cwd = tempDir();
    const result = pipInstall("uv pip install ruff", cwd, {
      UV_PYTHON: "3.12",
    });
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.unknownReasons.join(" ")).toContain("3.12");
  });

  it("--python with a venv root directory resolves to that root", () => {
    const root = tempDir();
    writeTree(root, { "myenv/bin": null, "myenv/pyvenv.cfg": "" });
    const result = pipInstall(
      `uv pip install --python ${path.join(root, "myenv")} ruff`,
      root,
      {},
    );
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(root, "myenv"));
  });

  it("UV_PYTHON (env) with a venv interpreter path resolves to the venv root", () => {
    const root = tempDir();
    writeTree(root, { "myenv/bin": null, "myenv/pyvenv.cfg": "" });
    const result = pipInstall("uv pip install ruff", root, {
      UV_PYTHON: path.join(root, "myenv", "bin", "python"),
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(root, "myenv"));
  });

  it("an explicit --python flag wins over UV_PYTHON", () => {
    const root = tempDir();
    writeTree(root, {
      "env-a/bin": null,
      "env-a/pyvenv.cfg": "",
      "env-b/bin": null,
      "env-b/pyvenv.cfg": "",
    });
    const result = pipInstall(
      `uv pip install --python ${path.join(root, "env-a", "bin", "python")} ruff`,
      root,
      { UV_PYTHON: path.join(root, "env-b", "bin", "python") },
    );
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(root, "env-a"));
  });
});

describe("uv pip install: --target and --prefix", () => {
  it("--target installs into that directory directly (a plain directory, not a venv — FIX-R1, P2-R1-01)", () => {
    const cwd = tempDir();
    const target = path.join(cwd, "target-dir");
    const result = pipInstall(
      `uv pip install --target ${target} ruff`,
      cwd,
      {},
    );
    expect(result.verdict).toBe("DETERMINATE");
    // R04 amendment: a --target directory is not a virtual
    // environment, so it is PIP_TARGET_DIR, not PYTHON_PIP_ENV.
    expect(result.targetKind).toBe("PIP_TARGET_DIR");
    expect(result.targetPath).toBe(target);
    expect(
      result.fileEffects.find((e) => e.path === target)?.effect,
    ).toBe("WILL_WRITE");
    expect(result.reasons[0]?.ruleId).toBe("uv.pip-target");
  });

  it("a relative --target resolves against the cwd", () => {
    const cwd = tempDir();
    const result = pipInstall("uv pip install --target ./target-dir ruff", cwd, {});
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetPath).toBe(path.join(cwd, "target-dir"));
  });

  it("--target wins over VIRTUAL_ENV", () => {
    const cwd = tempDir();
    const venv = tempDir();
    const target = path.join(cwd, "target-dir");
    const result = pipInstall(
      `uv pip install --target ${target} ruff`,
      cwd,
      { VIRTUAL_ENV: venv },
    );
    expect(result.targetPath).toBe(target);
  });

  it("--prefix is UNKNOWN: the site-packages path depends on the interpreter version", () => {
    const cwd = tempDir();
    const result = pipInstall(
      `uv pip install --prefix ${path.join(cwd, "prefix")} ruff`,
      cwd,
      {},
    );
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.unknownReasons.join(" ")).toContain("--prefix");
  });
});

describe("uv pip sync", () => {
  it("uses the same environment discovery as pip install", () => {
    const cwd = tempDir();
    const venv = tempDir();
    const result = pipInstall("uv pip sync requirements.txt", cwd, {
      VIRTUAL_ENV: venv,
    });
    expect(result.verdict).toBe("DETERMINATE");
    expect(result.targetKind).toBe("PYTHON_PIP_ENV");
    expect(result.targetPath).toBe(venv);
  });

  it("pip sync with no environment is UNKNOWN", () => {
    const cwd = tempDir();
    const result = pipInstall("uv pip sync requirements.txt", cwd, {});
    expect(result.verdict).toBe("UNKNOWN");
  });

  it("pip sync --system is UNKNOWN", () => {
    const cwd = tempDir();
    const result = pipInstall("uv pip sync --system requirements.txt", cwd, {});
    expect(result.verdict).toBe("UNKNOWN");
    expect(result.unknownReasons.join(" ")).toContain("--system");
  });
});
