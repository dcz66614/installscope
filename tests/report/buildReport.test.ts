// P044-T008: buildReport end-to-end tests (PROJECT_BOOK.md §6, §6.4,
// §11.2; IMPLEMENTATION_PLAN.md §5 "P044-T008").
//
// Every case runs the full pipeline — validate input, parse command,
// discover, resolve via the right manager resolver, normalize
// effects, enforce the hard UNKNOWN / DETERMINATE rules, validate the
// finished report — over synthetic temp-dir layouts. Every produced
// report is asserted to pass the frozen report-schema validator (via
// the `analyze` helper). Nothing here touches a real user repository,
// and no test executes an install, spawns a subprocess, or writes
// into the layout under analysis.

import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ANALYZER_VERSION,
  REPORT_SCHEMA_VERSION,
  type InstallScopeInputV1,
  type InstallScopeReportV1,
} from "../../src/domain/types.js";
import { validateInstallScopeReport } from "../../src/domain/schema.js";
import { __test__, buildReport } from "../../src/report/buildReport.js";
import {
  analyze,
  analyzeCommand,
  cleanupTempDirs,
  effectOf,
  npmWorkspace,
  packageJson,
  pathOf,
  pnpmWorkspace,
  pnpmWorkspaceYaml,
  reasonRuleIds,
  snapshotTree,
  tempDir,
  uvProject,
  writeTree,
} from "./helpers.js";

afterEach(() => {
  cleanupTempDirs();
});

/** An UNKNOWN report must never carry a determinate-looking target. */
function expectUnknownNoTarget(
  report: ReturnType<typeof analyze>,
): void {
  expect(report.verdict).toBe("UNKNOWN");
  expect(report.targetKind).toBe("UNKNOWN");
  expect(report.targetPath).toBeUndefined();
  // Note: `reasons` may legitimately be empty on some UNKNOWN reports
  // (the frozen contract only requires non-empty reasons on DETERMINATE
  // reports). What UNKNOWN always needs is the non-empty unknownReasons
  // list checked above. (R03: the uv no-project path now records a
  // `uv.no-project` reason — see tests/resolver/uv/uvProject.test.ts —
  // but other UNKNOWN paths may still legitimately have no derivation
  // steps, e.g. a parse failure with no resolver run.)
  expect(report.unknownReasons.length).toBeGreaterThan(0);
  // No "target" / "install-target" path entry may carry a path.
  for (const entry of report.paths) {
    if (entry.kind === "target" || entry.kind === "install-target") {
      expect(entry.path).toBeUndefined();
      expect(entry.status).toBe("UNKNOWN");
    }
  }
}

/** A DETERMINATE report must have targetPath + targetKind + reasons. */
function expectDeterminate(
  report: ReturnType<typeof analyze>,
): void {
  expect(report.verdict).toBe("DETERMINATE");
  expect(report.targetKind).not.toBe("UNKNOWN");
  expect(report.targetPath).toBeDefined();
  expect((report.targetPath as string).length).toBeGreaterThan(0);
  expect(report.unknownReasons).toEqual([]);
  expect(report.reasons.length).toBeGreaterThan(0);
}

// ---------------------------------------------------------------------------
// npm: DETERMINATE paths
// ---------------------------------------------------------------------------

describe("buildReport: npm DETERMINATE", () => {
  it("standalone `npm install <pkg>` targets the package node_modules", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("solo"),
      "package-lock.json": JSON.stringify({ lockfileVersion: 3 }),
      "src/deep": null,
    });
    const report = analyzeCommand({
      cwd: path.join(root, "src", "deep"),
      command: "npm install eslint",
    });
    expectDeterminate(report);
    expect(report.manager).toBe("npm");
    expect(report.action).toBe("install");
    expect(report.targetKind).toBe("PROJECT_LOCAL");
    expect(report.targetPath).toBe(path.join(root, "node_modules"));
    expect(report.packageRoot).toBe(root);
    expect(effectOf(report, path.join(root, "package.json"))).toBe(
      "WILL_WRITE",
    );
    expect(effectOf(report, path.join(root, "package-lock.json"))).toBe(
      "WILL_WRITE",
    );
    expect(effectOf(report, path.join(root, "node_modules"))).toBe(
      "WILL_WRITE",
    );
    expect(pathOf(report, "manifest")).toBe(path.join(root, "package.json"));
    expect(pathOf(report, "lockfile")).toBe(
      path.join(root, "package-lock.json"),
    );
  });

  it("workspace member `npm install <pkg>` hoists the tree to the root", () => {
    const root = tempDir();
    writeTree(root, npmWorkspace());
    const report = analyzeCommand({
      cwd: path.join(root, "packages", "api"),
      command: "npm install eslint",
      // P044-FIX-R2 (P1-R2-02): workspace hoisting requires npm 7+;
      // the version is given explicitly here.
      managerVersion: "11.0.0",
    });
    expectDeterminate(report);
    expect(report.targetKind).toBe("WORKSPACE");
    expect(report.targetPath).toBe(path.join(root, "node_modules"));
    expect(report.workspaceRoot).toBe(root);
    expect(report.packageRoot).toBe(path.join(root, "packages", "api"));
    expect(effectOf(
      report,
      path.join(root, "packages", "api", "package.json"),
    )).toBe("WILL_WRITE");
    expect(effectOf(report, path.join(root, "package-lock.json"))).toBe(
      "WILL_WRITE",
    );
  });

  it("bare `npm install` reads the manifest, may write lockfile/tree", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("solo"),
      "package-lock.json": JSON.stringify({ lockfileVersion: 3 }),
    });
    const report = analyzeCommand({ cwd: root, command: "npm install" });
    expectDeterminate(report);
    expect(effectOf(report, path.join(root, "package.json"))).toBe(
      "READ_ONLY",
    );
    expect(effectOf(report, path.join(root, "package-lock.json"))).toBe(
      "MAY_WRITE",
    );
    expect(effectOf(report, path.join(root, "node_modules"))).toBe(
      "MAY_WRITE",
    );
  });

  it("`npm ci` with a lockfile deletes/recreates the tree, reads manifest+lockfile", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("solo"),
      "package-lock.json": JSON.stringify({ lockfileVersion: 3 }),
    });
    const report = analyzeCommand({ cwd: root, command: "npm ci" });
    expectDeterminate(report);
    expect(effectOf(report, path.join(root, "node_modules"))).toBe(
      "DELETE_RECREATE",
    );
    expect(effectOf(report, path.join(root, "package.json"))).toBe(
      "READ_ONLY",
    );
    expect(effectOf(report, path.join(root, "package-lock.json"))).toBe(
      "READ_ONLY",
    );
    expect(reasonRuleIds(report)).toContain("npm.ci-rebuild");
  });

  it("explicit `--workspace` maps to the named member", () => {
    const root = tempDir();
    writeTree(root, npmWorkspace());
    const report = analyzeCommand({
      cwd: root,
      command: "npm install eslint --workspace @repo/api",
      // P044-FIX-R2 (P1-R2-02): the --workspace flag requires npm 7+.
      managerVersion: "11.0.0",
    });
    expectDeterminate(report);
    expect(report.targetKind).toBe("WORKSPACE");
    expect(report.targetPath).toBe(path.join(root, "node_modules"));
    expect(report.packageRoot).toBe(path.join(root, "packages", "api"));
  });

  it("global install with NPM_CONFIG_PREFIX targets <prefix>/lib/node_modules", () => {
    const root = tempDir();
    writeTree(root, { "package.json": packageJson("solo") });
    const prefix = path.join(root, "global-prefix");
    const report = analyzeCommand({
      cwd: root,
      command: "npm install -g @google/gemini-cli",
      environment: { NPM_CONFIG_PREFIX: prefix },
    });
    expectDeterminate(report);
    expect(report.targetKind).toBe("NPM_GLOBAL");
    expect(report.targetPath).toBe(
      path.join(prefix, "lib", "node_modules"),
    );
    expect(effectOf(report, path.join(prefix, "lib", "node_modules"))).toBe(
      "WILL_WRITE",
    );
    expect(effectOf(report, path.join(prefix, "bin"))).toBe("MAY_WRITE");
  });
});

// ---------------------------------------------------------------------------
// npm: UNKNOWN paths
// ---------------------------------------------------------------------------

describe("buildReport: npm UNKNOWN", () => {
  it("global install with no provable prefix is UNKNOWN, never a guessed path", () => {
    const root = tempDir();
    writeTree(root, { "package.json": packageJson("solo") });
    const report = analyzeCommand({
      cwd: root,
      command: "npm install -g eslint",
    });
    expectUnknownNoTarget(report);
    expect(report.manager).toBe("npm");
    expect(report.unknownReasons.join(" ")).toMatch(/prefix/i);
    // Known facts may stay in `paths`, but the verdict stays UNKNOWN.
    expect(pathOf(report, "package-root")).toBe(root);
  });

  it("`npm ci` without a lockfile is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, { "package.json": packageJson("solo") });
    const report = analyzeCommand({ cwd: root, command: "npm ci" });
    expectUnknownNoTarget(report);
    expect(report.unknownReasons.join(" ")).toMatch(/lockfile/i);
  });

  it("no package.json on the ancestor chain is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, { "some-dir": null });
    const report = analyzeCommand({
      cwd: path.join(root, "some-dir"),
      command: "npm install eslint",
    });
    expectUnknownNoTarget(report);
  });
});

// ---------------------------------------------------------------------------
// pnpm: DETERMINATE paths
// ---------------------------------------------------------------------------

describe("buildReport: pnpm DETERMINATE", () => {
  it("workspace member `pnpm add <pkg>` targets the root virtual store (BOOK §12.1 shape)", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyzeCommand({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    expectDeterminate(report);
    expect(report.manager).toBe("pnpm");
    expect(report.targetKind).toBe("WORKSPACE");
    expect(report.targetPath).toBe(
      path.join(root, "node_modules", ".pnpm"),
    );
    expect(report.workspaceRoot).toBe(root);
    expect(report.packageRoot).toBe(path.join(root, "packages", "api"));
    expect(effectOf(
      report,
      path.join(root, "packages", "api", "package.json"),
    )).toBe("WILL_WRITE");
    expect(effectOf(report, path.join(root, "pnpm-lock.yaml"))).toBe(
      "MAY_WRITE",
    );
    expect(effectOf(report, path.join(root, "node_modules", ".pnpm"))).toBe(
      "WILL_WRITE",
    );
  });

  it("`pnpm add -w <pkg>` writes the workspace root manifest", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyzeCommand({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add -w zod",
    });
    expectDeterminate(report);
    expect(effectOf(report, path.join(root, "package.json"))).toBe(
      "WILL_WRITE",
    );
    // The member manifest is not listed at all for `pnpm add -w`:
    // the resolver only lists files the command touches, and the
    // member manifest is neither written nor read as an input here.
    expect(
      effectOf(report, path.join(root, "packages", "api", "package.json")),
    ).toBeUndefined();
  });

  it("`pnpm install --lockfile-only` does not write the tree", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyzeCommand({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm install --lockfile-only",
    });
    expectDeterminate(report);
    expect(effectOf(report, path.join(root, "node_modules", ".pnpm"))).toBe(
      "READ_ONLY",
    );
    expect(effectOf(report, path.join(root, "pnpm-lock.yaml"))).toBe(
      "MAY_WRITE",
    );
  });

  it("global install with PNPM_HOME targets the global package dir", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const home = path.join(root, "pnpm-home");
    const report = analyzeCommand({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add -g typescript",
      environment: { PNPM_HOME: home },
      // P044-FIX-R1 (P1-R1-02): the bin directory branches on the
      // pnpm major version, so a global install needs a version.
      managerVersion: "11.0.0",
    });
    expectDeterminate(report);
    expect(report.targetKind).toBe("PNPM_GLOBAL");
    // PNPM_HOME holds the global package dir under `global/`; with
    // pnpm 11 the bin dir is under `bin/` (pnpm 10 and earlier keep
    // executables directly under PNPM_HOME) and the package store
    // root is `global/v11` (FIX-R2, P1-R2-01: each install in its
    // own {hash} subdirectory there).
    expect(report.targetPath).toBe(path.join(home, "global", "v11"));
    expect(effectOf(report, path.join(home, "global", "v11"))).toBe("WILL_WRITE");
    expect(effectOf(report, path.join(home, "bin"))).toBe("MAY_WRITE");
  });
});

// ---------------------------------------------------------------------------
// pnpm: UNKNOWN paths
// ---------------------------------------------------------------------------

describe("buildReport: pnpm UNKNOWN", () => {
  it("sharedWorkspaceLockfile: false is UNKNOWN with UNKNOWN file effects", () => {
    const root = tempDir();
    writeTree(
      root,
      pnpmWorkspace({
        "pnpm-workspace.yaml": pnpmWorkspaceYaml(["apps/*", "packages/*"], "sharedWorkspaceLockfile: false"),
      }),
    );
    const report = analyzeCommand({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    expectUnknownNoTarget(report);
    expect(report.manager).toBe("pnpm");
    expect(report.unknownReasons.join(" ")).toMatch(
      /sharedWorkspaceLockfile/i,
    );
    expect(effectOf(
      report,
      path.join(root, "packages", "api", "package.json"),
    )).toBe("UNKNOWN");
    expect(effectOf(report, path.join(root, "pnpm-lock.yaml"))).toBe(
      "UNKNOWN",
    );
  });

  it("pnpm Python integration (pyproject.toml at the root) is UNKNOWN", () => {
    const root = tempDir();
    writeTree(
      root,
      pnpmWorkspace({
        "pyproject.toml":
          '[project]\nname = "repo-py"\nversion = "0.1.0"\n',
      }),
    );
    const report = analyzeCommand({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    expectUnknownNoTarget(report);
    expect(reasonRuleIds(report)).toContain("pnpm.python-integration");
    expect(report.unknownReasons.join(" ")).toMatch(/Python/i);
  });

  it("global install with no PNPM_HOME / home is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyzeCommand({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add -g typescript",
    });
    expectUnknownNoTarget(report);
    expect(report.unknownReasons.join(" ")).toMatch(/PNPM_HOME|global/i);
  });
});

// ---------------------------------------------------------------------------
// uv: DETERMINATE paths
// ---------------------------------------------------------------------------

describe("buildReport: uv DETERMINATE", () => {
  it("`uv add <pkg>` targets <project>/.venv, writes pyproject, may write uv.lock (C005 shape)", () => {
    const root = tempDir();
    writeTree(root, uvProject());
    const report = analyzeCommand({ cwd: root, command: "uv add ruff" });
    expectDeterminate(report);
    expect(report.manager).toBe("uv");
    expect(report.targetKind).toBe("PYTHON_PROJECT_ENV");
    expect(report.targetPath).toBe(path.join(root, ".venv"));
    expect(report.packageRoot).toBe(root);
    expect(effectOf(report, path.join(root, "pyproject.toml"))).toBe(
      "WILL_WRITE",
    );
    expect(effectOf(report, path.join(root, "uv.lock"))).toBe("MAY_WRITE");
    expect(reasonRuleIds(report)).toEqual([
      "uv.project-add",
      "uv.project-environment",
    ]);
  });

  it("`uv add` works from a subdirectory of the project", () => {
    const root = tempDir();
    writeTree(root, { ...uvProject(), "src/app": null });
    const report = analyzeCommand({
      cwd: path.join(root, "src", "app"),
      command: "uv add ruff",
    });
    expectDeterminate(report);
    expect(report.targetPath).toBe(path.join(root, ".venv"));
  });

  it("`uv sync` reads the manifest and targets the project environment", () => {
    const root = tempDir();
    writeTree(root, uvProject());
    const report = analyzeCommand({ cwd: root, command: "uv sync" });
    expectDeterminate(report);
    expect(report.targetKind).toBe("PYTHON_PROJECT_ENV");
    expect(effectOf(report, path.join(root, "pyproject.toml"))).toBe(
      "READ_ONLY",
    );
  });

  it("`uv lock` targets uv.lock itself and never touches an environment", () => {
    const root = tempDir();
    writeTree(root, uvProject());
    const report = analyzeCommand({ cwd: root, command: "uv lock" });
    expectDeterminate(report);
    // R03 (T012 review P2-1): the target is the lockfile, not an
    // environment — targetKind LOCKFILE, never PYTHON_PROJECT_ENV.
    expect(report.targetKind).toBe("LOCKFILE");
    expect(report.targetPath).toBe(path.join(root, "uv.lock"));
    expect(effectOf(report, path.join(root, "pyproject.toml"))).toBe(
      "READ_ONLY",
    );
    expect(effectOf(report, path.join(root, "uv.lock"))).toBe("WILL_WRITE");
  });

  it("`uv add --no-sync` targets the project metadata through buildReport (FIX-R1, P2-R1-01)", () => {
    // Regression: the report schema's TARGET_KINDS list initially
    // lacked PROJECT_METADATA, so buildReport salvaged the
    // resolver's DETERMINATE report to UNKNOWN. The schema must
    // accept every target kind the resolvers can emit.
    const root = tempDir();
    writeTree(root, uvProject());
    const report = analyzeCommand({
      cwd: root,
      command: "uv add --no-sync ruff",
    });
    expectDeterminate(report);
    expect(report.targetKind).toBe("PROJECT_METADATA");
    expect(report.targetPath).toBe(path.join(root, "pyproject.toml"));
    expect(
      report.paths.map((p) => p.kind),
    ).not.toContain("project-environment");
  });

  it("`uv pip install --target` targets the directory through buildReport (FIX-R1, P2-R1-01)", () => {
    const root = tempDir();
    writeTree(root, uvProject());
    const target = path.join(root, "target-dir");
    const report = analyzeCommand({
      cwd: root,
      command: `uv pip install --target ${target} ruff`,
    });
    expectDeterminate(report);
    expect(report.targetKind).toBe("PIP_TARGET_DIR");
    expect(report.targetPath).toBe(target);
    expect(effectOf(report, target)).toBe("WILL_WRITE");
  });

  it("a non-semver managerVersion fails validation and yields an UNKNOWN report naming it (R03, T012 review P2-2)", () => {
    // buildReport never throws: an invalid input degrades to a
    // well-formed UNKNOWN report (rule `report.invalid-input`) whose
    // unknownReasons carry the validator's error — the bad version is
    // never silently accepted as a DETERMINATE analysis.
    const root = tempDir();
    writeTree(root, uvProject());
    const report = analyzeCommand({
      cwd: root,
      command: "uv lock",
      managerVersion: "banana",
    });
    expectUnknownNoTarget(report);
    expect(report.unknownReasons.join(" ")).toContain("managerVersion");
    expect(report.reasons.map((r) => r.ruleId)).toContain(
      "report.invalid-input",
    );
  });

  it("a supported managerVersion does not change the target; an unsupported one is UNKNOWN (FIX-R1, P1-R1-02)", () => {
    // P044-FIX-R1 (P1-R1-02) reverses the R03 premise: version
    // profiles are now pinned (docs/API_CONTRACT.md §1), so a
    // supported version keeps the target and an unsupported version
    // fails closed to UNKNOWN instead of being ignored.
    const root = tempDir();
    writeTree(root, uvProject());
    const supported = analyzeCommand({
      cwd: root,
      command: "uv lock",
      managerVersion: "0.8.0",
    });
    expectDeterminate(supported);
    expect(supported.targetKind).toBe("LOCKFILE");
    expect(supported.targetPath).toBe(path.join(root, "uv.lock"));

    const unsupported = analyzeCommand({
      cwd: root,
      command: "uv lock",
      managerVersion: "99.99.99",
    });
    expect(unsupported.verdict).toBe("UNKNOWN");
    expect(unsupported.targetPath).toBeUndefined();
    expect(reasonRuleIds(unsupported)).toContain("uv.version-unsupported");
  });

  it("`uv pip install` with VIRTUAL_ENV targets the active environment", () => {
    const root = tempDir();
    writeTree(root, { "some-dir": null });
    const venv = path.join(root, "venv");
    writeTree(root, { venv: null });
    const report = analyzeCommand({
      cwd: path.join(root, "some-dir"),
      command: "uv pip install ruff",
      environment: { VIRTUAL_ENV: venv },
    });
    expectDeterminate(report);
    expect(report.targetKind).toBe("PYTHON_PIP_ENV");
    expect(report.targetPath).toBe(venv);
    expect(reasonRuleIds(report)).toContain("uv.pip-virtual-env");
  });

  it("`uv tool install` with explicit tool dirs targets <tool-dir>/<tool> (C004 shape)", () => {
    const root = tempDir();
    writeTree(root, { "some-dir": null });
    const toolDir = path.join(root, "tools");
    const binDir = path.join(root, "bin");
    const report = analyzeCommand({
      cwd: path.join(root, "some-dir"),
      command: "uv tool install ruff",
      environment: { UV_TOOL_DIR: toolDir, UV_TOOL_BIN_DIR: binDir },
    });
    expectDeterminate(report);
    expect(report.targetKind).toBe("UV_TOOL_ENV");
    expect(report.targetPath).toBe(path.join(toolDir, "ruff"));
    expect(reasonRuleIds(report)).toEqual(["uv.tool-install", "uv.tool-dir"]);
    expect(pathOf(report, "tool-bin-dir")).toBe(binDir);
  });
});

// ---------------------------------------------------------------------------
// uv: UNKNOWN paths
// ---------------------------------------------------------------------------

describe("buildReport: uv UNKNOWN", () => {
  it("`uv pip install` with no environment candidate is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, { "some-dir": null });
    const report = analyzeCommand({
      cwd: path.join(root, "some-dir"),
      command: "uv pip install ruff",
    });
    expectUnknownNoTarget(report);
    expect(report.manager).toBe("uv");
    expect(report.unknownReasons.join(" ")).toMatch(
      /VIRTUAL_ENV|CONDA_PREFIX|\.venv/i,
    );
  });

  it("`uv pip install --system` never infers a system Python path", () => {
    const root = tempDir();
    writeTree(root, uvProject());
    const report = analyzeCommand({
      cwd: root,
      command: "uv pip install ruff --system",
    });
    expectUnknownNoTarget(report);
    expect(report.unknownReasons.join(" ")).toMatch(/system/i);
  });

  it("`uv add` with no project is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, { "some-dir": null });
    const report = analyzeCommand({
      cwd: path.join(root, "some-dir"),
      command: "uv add ruff",
    });
    expectUnknownNoTarget(report);
  });

  it("`uv tool install` with no tool dirs and no home is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, { "some-dir": null });
    const report = analyzeCommand({
      cwd: path.join(root, "some-dir"),
      command: "uv tool install ruff",
    });
    expectUnknownNoTarget(report);
    expect(report.unknownReasons.join(" ")).toMatch(/UV_TOOL_DIR/);
  });
});

// ---------------------------------------------------------------------------
// Parse failures and malformed input: UNKNOWN, never a throw
// ---------------------------------------------------------------------------

describe("buildReport: parse failures and malformed input", () => {
  it("compound shell command (BOOK §12.2) is UNKNOWN with no target", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyzeCommand({
      cwd: path.join(root, "packages", "api"),
      command: "cd packages/api && pnpm add zod",
    });
    expectUnknownNoTarget(report);
    expect(report.manager).toBe("unknown");
    expect(report.unknownReasons.join(" ")).toMatch(/compound|&&/i);
  });

  it("unsupported manager is UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, { "package.json": packageJson("solo") });
    const report = analyzeCommand({ cwd: root, command: "yarn add eslint" });
    expectUnknownNoTarget(report);
    expect(report.manager).toBe("unknown");
    expect(report.unknownReasons.join(" ")).toMatch(/yarn|unsupported/i);
  });

  it("unknown flag fails closed as UNKNOWN, naming the manager", () => {
    const root = tempDir();
    writeTree(root, { "package.json": packageJson("solo") });
    const report = analyzeCommand({
      cwd: root,
      command: "npm install --save-dev eslint",
    });
    expectUnknownNoTarget(report);
    expect(report.manager).toBe("npm");
    expect(report.unknownReasons.join(" ")).toMatch(/--save-dev|unknown flag/i);
  });

  it("powershell-simple dialect parses the same command", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyzeCommand({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
      shellDialect: "powershell-simple",
    });
    expectDeterminate(report);
    expect(report.targetKind).toBe("WORKSPACE");
  });

  it("argv dialect reads argv, ignoring the command string", () => {
    const root = tempDir();
    writeTree(root, { "package.json": packageJson("solo") });
    const report = analyzeCommand({
      cwd: root,
      command: "this string is ignored in argv mode",
      shellDialect: "argv",
      argv: ["npm", "install", "eslint"],
    });
    expectDeterminate(report);
    expect(report.manager).toBe("npm");
    expect(report.targetKind).toBe("PROJECT_LOCAL");
  });

  it("an empty command is UNKNOWN, never a throw", () => {
    const root = tempDir();
    writeTree(root, { "package.json": packageJson("solo") });
    const report = analyze({
      schemaVersion: "installscope.input/v1",
      cwd: root,
      command: "",
      shellDialect: "posix-simple",
      platform: "linux",
      environment: {},
    });
    expectUnknownNoTarget(report);
  });

  it("a wrong schemaVersion is UNKNOWN, never a throw", () => {
    const root = tempDir();
    writeTree(root, { "package.json": packageJson("solo") });
    const bad = {
      schemaVersion: "installscope.input/v2",
      cwd: root,
      command: "npm install eslint",
      shellDialect: "posix-simple",
      platform: "linux",
      environment: {},
    } as unknown as InstallScopeInputV1;
    const report = buildReport(bad);
    expect(validateInstallScopeReport(report).ok).toBe(true);
    expectUnknownNoTarget(report);
    expect(report.unknownReasons.join(" ")).toMatch(/schemaVersion/i);
  });

  it("a non-whitelisted environment key is UNKNOWN, never a throw", () => {
    const root = tempDir();
    writeTree(root, { "package.json": packageJson("solo") });
    const bad = {
      schemaVersion: "installscope.input/v1",
      cwd: root,
      command: "npm install eslint",
      shellDialect: "posix-simple",
      platform: "linux",
      environment: { PATH: "/usr/bin:/bin" },
    } as unknown as InstallScopeInputV1;
    const report = buildReport(bad);
    expect(validateInstallScopeReport(report).ok).toBe(true);
    expectUnknownNoTarget(report);
    expect(report.unknownReasons.join(" ")).toMatch(/PATH|whitelist/i);
  });

  it("a completely malformed input value is UNKNOWN, never a throw", () => {
    const report = buildReport(
      "not an input at all" as unknown as InstallScopeInputV1,
    );
    expect(validateInstallScopeReport(report).ok).toBe(true);
    expectUnknownNoTarget(report);
    expect(report.manager).toBe("unknown");
  });
});

// ---------------------------------------------------------------------------
// Cross-cutting guarantees: determinism, schema, read-only analysis
// ---------------------------------------------------------------------------

describe("buildReport: cross-cutting guarantees", () => {
  it("the same input twice produces identical JSON", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const input: InstallScopeInputV1 = {
      schemaVersion: "installscope.input/v1",
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
      shellDialect: "posix-simple",
      platform: "linux",
      environment: {},
    };
    expect(buildReport(input)).toEqual(buildReport(input));
    expect(JSON.stringify(buildReport(input))).toBe(
      JSON.stringify(buildReport(input)),
    );
  });

  it("every produced report passes JSON schema validation", () => {
    const root = tempDir();
    writeTree(root, {
      ...pnpmWorkspace(),
      ...uvProject(),
    });
    const cases: Array<{ cwd: string; command: string }> = [
      { cwd: path.join(root, "packages", "api"), command: "pnpm add zod" },
      { cwd: path.join(root, "packages", "api"), command: "npm install eslint" },
      { cwd: root, command: "uv add ruff" },
      { cwd: root, command: "uv tool install ruff" },
      { cwd: root, command: "npm install -g eslint" },
      { cwd: root, command: "pnpm add -g typescript" },
      { cwd: root, command: "uv pip install ruff" },
      { cwd: root, command: "cd . && pnpm add zod" },
      { cwd: root, command: "yarn add x" },
      { cwd: root, command: "npm install --bogus-flag x" },
    ];
    for (const c of cases) {
      const report = buildReport({
        schemaVersion: "installscope.input/v1",
        cwd: c.cwd,
        command: c.command,
        shellDialect: "posix-simple",
        platform: "linux",
        environment: {},
      });
      const validated = validateInstallScopeReport(report);
      expect(
        validated.ok,
        `${c.command}: ${validated.ok ? "" : validated.errors.join("; ")}`,
      ).toBe(true);
      // The hard rule, checked on the live report, not just the schema:
      if (report.verdict === "UNKNOWN") {
        expect(report.targetPath).toBeUndefined();
        expect(report.targetKind).toBe("UNKNOWN");
      } else {
        expect(report.targetPath).toBeDefined();
        expect(report.reasons.length).toBeGreaterThan(0);
      }
    }
  });

  it("analysis does not modify the layout (0 file changes)", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const before = snapshotTree(root);
    analyzeCommand({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add zod",
    });
    analyzeCommand({
      cwd: path.join(root, "packages", "api"),
      command: "cd packages/api && pnpm add zod",
    });
    analyzeCommand({ cwd: root, command: "npm install -g eslint" });
    expect(snapshotTree(root)).toEqual(before);
  });

  it("an UNKNOWN report keeps known facts in `paths` but stays UNKNOWN", () => {
    const root = tempDir();
    writeTree(root, pnpmWorkspace());
    const report = analyzeCommand({
      cwd: path.join(root, "packages", "api"),
      command: "pnpm add -g typescript",
    });
    expect(report.verdict).toBe("UNKNOWN");
    // Workspace + package roots are proven facts, kept as such.
    expect(pathOf(report, "workspace-root")).toBe(root);
    expect(pathOf(report, "package-root")).toBe(
      path.join(root, "packages", "api"),
    );
    expect(report.targetPath).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Defensive branches: normalizeReport / salvageFallback (P2-4)
//
// These branches are reachable only via an inconsistent resolver
// output — which the frozen resolvers never produce — so the tests
// construct such outputs directly through the test-only `__test__`
// exports. Every case asserts the downgraded / salvaged result is a
// well-formed UNKNOWN report (schema-valid, no targetPath, non-empty
// unknownReasons).
// ---------------------------------------------------------------------------

describe("buildReport: defensive branches (P2-4)", () => {
  const { normalizeReport, salvageFallback, minimalUnknownReport } = __test__;

  /** A well-formed DETERMINATE report, mutated per case. */
  function validDeterminateReport(): InstallScopeReportV1 {
    return {
      schemaVersion: REPORT_SCHEMA_VERSION,
      verdict: "DETERMINATE",
      manager: "pnpm",
      action: "add dependency",
      cwd: "/work/repo/packages/api",
      workspaceRoot: "/work/repo",
      packageRoot: "/work/repo/packages/api",
      targetKind: "WORKSPACE",
      targetPath: "/work/repo/node_modules/.pnpm",
      paths: [
        {
          kind: "workspace-root",
          path: "/work/repo",
          status: "DETERMINATE",
        },
        {
          kind: "package-root",
          path: "/work/repo/packages/api",
          status: "DETERMINATE",
        },
        {
          kind: "install-target",
          path: "/work/repo/node_modules/.pnpm",
          status: "DETERMINATE",
        },
      ],
      fileEffects: [
        {
          path: "/work/repo/packages/api/package.json",
          effect: "WILL_WRITE",
          reason: "pnpm add writes the dependency",
        },
      ],
      reasons: [
        {
          ruleId: "pnpm.workspace-member",
          message: "member",
          evidencePaths: [],
        },
      ],
      unknownReasons: [],
      assumptions: [],
      analyzerVersion: ANALYZER_VERSION,
    };
  }

  /** The downgraded / salvaged shape every defensive branch must produce. */
  function expectWellFormedUnknown(
    report: InstallScopeReportV1,
  ): void {
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetKind).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(report.unknownReasons.length).toBeGreaterThan(0);
    for (const entry of report.paths) {
      if (entry.kind === "target" || entry.kind === "install-target") {
        expect(entry.path).toBeUndefined();
        expect(entry.status).toBe("UNKNOWN");
      }
    }
    const validated = validateInstallScopeReport(report);
    expect(
      validated.ok,
      validated.ok ? "" : validated.errors.join("; "),
    ).toBe(true);
  }

  it("a valid DETERMINATE report passes through unchanged", () => {
    const input = validDeterminateReport();
    const normalized = normalizeReport(input);
    expect(normalized).toEqual(input);
    expect(validateInstallScopeReport(normalized).ok).toBe(true);
  });

  it("UNKNOWN carrying a targetPath has the path stripped and the removal recorded", () => {
    const input = validDeterminateReport();
    input.verdict = "UNKNOWN";
    input.targetKind = "WORKSPACE";
    input.unknownReasons = ["the layout key is non-default"];
    // A resolver bug: an UNKNOWN verdict that still claims a path.
    const normalized = normalizeReport(input);
    expectWellFormedUnknown(normalized);
    expect(reasonRuleIds(normalized)).toContain(
      "report.unknown-target-removed",
    );
    expect(normalized.unknownReasons).toContain(
      "the resolver returned an UNKNOWN verdict with a target path; the path was discarded and no determinate target is claimed",
    );
    // The original unknown reason survives alongside the removal note.
    expect(normalized.unknownReasons).toContain(
      "the layout key is non-default",
    );
    // Known facts (workspace/package roots) are kept, not discarded.
    expect(pathOf(normalized, "workspace-root")).toBe("/work/repo");
  });

  it("UNKNOWN carrying a determinate targetKind is forced to UNKNOWN", () => {
    const input = validDeterminateReport();
    input.verdict = "UNKNOWN";
    input.targetKind = "WORKSPACE";
    input.targetPath = undefined;
    input.unknownReasons = ["no layout can be proven"];
    const normalized = normalizeReport(input);
    expectWellFormedUnknown(normalized);
    expect(reasonRuleIds(normalized)).toContain(
      "report.unknown-target-kind-forced",
    );
  });

  it("UNKNOWN with empty unknownReasons gains the default reason", () => {
    const input = validDeterminateReport();
    input.verdict = "UNKNOWN";
    input.targetKind = "UNKNOWN";
    input.targetPath = undefined;
    input.unknownReasons = [];
    const normalized = normalizeReport(input);
    expectWellFormedUnknown(normalized);
    expect(normalized.unknownReasons).toContain(
      "the install target could not be determined (no reason was recorded)",
    );
  });

  it("DETERMINATE with empty reasons is downgraded to UNKNOWN, never presented as determinate", () => {
    const input = validDeterminateReport();
    input.reasons = [];
    const normalized = normalizeReport(input);
    expectWellFormedUnknown(normalized);
    expect(reasonRuleIds(normalized)).toContain(
      "report.inconsistent-determinate",
    );
    expect(normalized.unknownReasons.join(" ")).toMatch(
      /no derivation reasons were recorded/,
    );
  });

  it("DETERMINATE with no targetPath is downgraded to UNKNOWN", () => {
    const input = validDeterminateReport();
    input.targetPath = undefined;
    const normalized = normalizeReport(input);
    expectWellFormedUnknown(normalized);
    expect(reasonRuleIds(normalized)).toContain(
      "report.inconsistent-determinate",
    );
    expect(normalized.unknownReasons.join(" ")).toMatch(
      /no targetPath was proven/,
    );
  });

  it("DETERMINATE with targetKind UNKNOWN is downgraded to UNKNOWN", () => {
    const input = validDeterminateReport();
    input.targetKind = "UNKNOWN";
    const normalized = normalizeReport(input);
    expectWellFormedUnknown(normalized);
    expect(reasonRuleIds(normalized)).toContain(
      "report.inconsistent-determinate",
    );
    expect(normalized.unknownReasons.join(" ")).toMatch(
      /targetKind is "UNKNOWN"/,
    );
  });

  it("DETERMINATE with non-empty unknownReasons is downgraded to UNKNOWN", () => {
    const input = validDeterminateReport();
    input.unknownReasons = ["something was left unexplained"];
    const normalized = normalizeReport(input);
    expectWellFormedUnknown(normalized);
    expect(reasonRuleIds(normalized)).toContain(
      "report.inconsistent-determinate",
    );
    expect(normalized.unknownReasons).toContain(
      "something was left unexplained",
    );
  });

  it("DETERMINATE violating several hard rules at once lists every problem in one downgrade", () => {
    const input = validDeterminateReport();
    input.targetPath = undefined;
    input.targetKind = "UNKNOWN";
    input.reasons = [];
    const normalized = normalizeReport(input);
    expectWellFormedUnknown(normalized);
    const joined = normalized.unknownReasons.join(" ");
    expect(joined).toMatch(/no targetPath was proven/);
    expect(joined).toMatch(/targetKind is "UNKNOWN"/);
    expect(joined).toMatch(/no derivation reasons were recorded/);
  });

  it("salvageFallback turns a schema-invalid report into a well-formed UNKNOWN report", () => {
    const input = validDeterminateReport();
    // Schema-invalid: an unknown verdict and a bogus file effect.
    const broken = {
      ...input,
      verdict: "MAYBE",
      fileEffects: [
        {
          path: "/work/repo/packages/api/package.json",
          effect: "BOGUS",
          reason: "not a real effect",
        },
      ],
    } as unknown as InstallScopeReportV1;
    const salvaged = salvageFallback(broken, [
      'verdict must be "DETERMINATE" or "UNKNOWN"',
    ]);
    expectWellFormedUnknown(salvaged);
    expect(reasonRuleIds(salvaged)).toContain("report.validation-failed");
    expect(salvaged.unknownReasons.join(" ")).toMatch(
      /failed schema validation/,
    );
    // The bogus effect is dropped, not carried into the salvage.
    expect(salvaged.fileEffects).toEqual([]);
    // The install-target path entry is stripped of its path.
    expect(
      salvaged.paths.find((p) => p.kind === "install-target")?.path,
    ).toBeUndefined();
  });

  it("salvageFallback keeps valid manifest/lockfile facts and drops invalid path entries", () => {
    const input = validDeterminateReport();
    const broken = {
      ...input,
      paths: [
        { kind: "manifest", path: "/work/repo/package.json", status: "DETERMINATE" },
        { kind: "lockfile", path: "/work/repo/pnpm-lock.yaml", status: "DETERMINATE" },
        { kind: "", path: "/work/repo/nowhere", status: "DETERMINATE" },
        { kind: "weird", status: "SIDEWAYS" },
      ],
    } as unknown as InstallScopeReportV1;
    const salvaged = salvageFallback(broken, ["paths[2] is invalid"]);
    expectWellFormedUnknown(salvaged);
    expect(
      salvaged.paths.find((p) => p.kind === "manifest")?.path,
    ).toBe("/work/repo/package.json");
    expect(
      salvaged.paths.find((p) => p.kind === "lockfile")?.path,
    ).toBe("/work/repo/pnpm-lock.yaml");
    expect(salvaged.paths.some((p) => p.kind === "")).toBe(false);
    expect(salvaged.paths.some((p) => p.kind === "weird")).toBe(false);
  });

  it("minimalUnknownReport is a schema-valid UNKNOWN report with no target", () => {
    const report = minimalUnknownReport("pnpm", "add dependency", "/work/repo", [
      "the install target could not be determined",
    ], [
      { ruleId: "report.internal-error", message: "boom", evidencePaths: [] },
    ]);
    expectWellFormedUnknown(report);
    expect(report.manager).toBe("pnpm");
    expect(report.action).toBe("add dependency");
    expect(report.cwd).toBe("/work/repo");
    expect(report.paths).toEqual([{ kind: "install-target", status: "UNKNOWN" }]);
    expect(report.fileEffects).toEqual([]);
  });

  it("minimalUnknownReport supplies a default unknown reason when none is given", () => {
    const report = minimalUnknownReport("uv", "add dependency", "/work/pyproj", [], []);
    expectWellFormedUnknown(report);
    expect(report.unknownReasons).toEqual([
      "the install target could not be determined",
    ]);
  });
});
