// P044-T005: npm resolver tests.
//
// Synthetic directory fixtures only (PROJECT_BOOK.md §13.2). Golden
// cases cover local / global / --prefix / --workspace / ci / update,
// and the fail-closed UNKNOWN cases (missing global prefix, ambiguous
// or unmatched workspace selection, unprovable membership, missing
// lockfile for ci, unproven --prefix target).
//
// Expectations were written from PROJECT_BOOK.md §6.1 / §10.3 / §10.4
// and the npm docs (R2–R4), not generated from the implementation.

import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupTempDirs,
  effectOf,
  npmRepo,
  packageJson,
  resolve,
  ruleIds,
  soloRepo,
  tempDir,
  writeTree,
} from "./helpers.js";

afterEach(() => {
  cleanupTempDirs();
});

describe("npm resolver: local install in a standalone package", () => {
  it("bare install from a deep cwd targets the package tree; manifest read-only, lockfile/tree may-write", () => {
    const root = soloRepo();
    const report = resolve(path.join(root, "src", "deep"), "npm install");
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.manager).toBe("npm");
    expect(report.action).toBe("install");
    expect(report.targetKind).toBe("PROJECT_LOCAL");
    expect(report.targetPath).toBe(path.join(root, "node_modules"));
    expect(report.packageRoot).toBe(root);
    expect(report.workspaceRoot).toBeUndefined();
    expect(effectOf(report, path.join(root, "package.json"))).toBe("READ_ONLY");
    expect(effectOf(report, path.join(root, "package-lock.json"))).toBe("MAY_WRITE");
    expect(effectOf(report, path.join(root, "node_modules"))).toBe("MAY_WRITE");
    expect(ruleIds(report)).toContain("npm.standalone-package");
  });

  it("install <pkg> writes the manifest, lockfile and tree", () => {
    const root = soloRepo();
    const report = resolve(root, "npm install eslint");
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PROJECT_LOCAL");
    expect(report.targetPath).toBe(path.join(root, "node_modules"));
    expect(effectOf(report, path.join(root, "package.json"))).toBe("WILL_WRITE");
    expect(effectOf(report, path.join(root, "package-lock.json"))).toBe("WILL_WRITE");
    expect(effectOf(report, path.join(root, "node_modules"))).toBe("WILL_WRITE");
  });

  it("`npm i` and `npm add` are the same install action", () => {
    const root = soloRepo();
    for (const command of ["npm i eslint", "npm add eslint"]) {
      const report = resolve(root, command);
      expect(report.verdict).toBe("DETERMINATE");
      expect(report.action).toBe("install");
      expect(effectOf(report, path.join(root, "package.json"))).toBe("WILL_WRITE");
    }
  });

  it("local install with no package.json anywhere is UNKNOWN", () => {
    const root = tempDir();
    const report = resolve(root, "npm install eslint");
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetKind).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(report.unknownReasons.length).toBeGreaterThan(0);
    expect(report.unknownReasons.join(" ")).toMatch(/no package\.json/);
  });

  it("an unparseable package.json is UNKNOWN, not a guessed target", () => {
    const root = tempDir();
    writeTree(root, { "package.json": "{ not json" });
    const report = resolve(root, "npm install eslint");
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
  });
});

describe("npm resolver: npm workspace member / root", () => {
  it("install from a member src dir hoists the tree to the workspace root", () => {
    const root = npmRepo();
    const member = path.join(root, "packages", "api");
    // FIX-R2 (P1-R2-02): workspace hoisting requires npm 7+; the
    // version is given explicitly here (the gate itself is covered
    // by the FIX-R2 describe block below).
    const report = resolve(path.join(member, "src"), "npm install zod", {}, {
      managerVersion: "11.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("WORKSPACE");
    expect(report.workspaceRoot).toBe(root);
    expect(report.packageRoot).toBe(member);
    expect(report.targetPath).toBe(path.join(root, "node_modules"));
    // Manifest is the member's; lockfile is the workspace root's.
    expect(effectOf(report, path.join(member, "package.json"))).toBe("WILL_WRITE");
    expect(effectOf(report, path.join(root, "package-lock.json"))).toBe("WILL_WRITE");
    expect(effectOf(report, path.join(root, "node_modules"))).toBe("WILL_WRITE");
    expect(ruleIds(report)).toContain("npm.workspace-member");
    expect(ruleIds(report)).toContain("npm.install-tree-hoisted");
  });

  it("install from the workspace root itself is WORKSPACE", () => {
    const root = npmRepo();
    const report = resolve(root, "npm install zod", {}, {
      managerVersion: "11.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("WORKSPACE");
    expect(report.workspaceRoot).toBe(root);
    expect(report.packageRoot).toBe(root);
    expect(report.targetPath).toBe(path.join(root, "node_modules"));
    expect(effectOf(report, path.join(root, "package.json"))).toBe("WILL_WRITE");
  });

  it("a package inside the repo but outside the globs is standalone", () => {
    const root = npmRepo();
    writeTree(root, { "other/tool/package.json": packageJson("tool") });
    const tool = path.join(root, "other", "tool");
    const report = resolve(tool, "npm install eslint");
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PROJECT_LOCAL");
    expect(report.packageRoot).toBe(tool);
    expect(report.targetPath).toBe(path.join(tool, "node_modules"));
    expect(effectOf(report, path.join(tool, "package-lock.json"))).toBe("WILL_WRITE");
    // The workspace root lockfile is NOT this package's lockfile.
    expect(
      report.fileEffects.find((e) => e.path === path.join(root, "package-lock.json")),
    ).toBeUndefined();
  });

  it("unsupported workspace glob makes member install UNKNOWN (fail-closed)", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", {
        private: true,
        workspaces: ["packages/{api,web}"],
      }),
      "package-lock.json": JSON.stringify({ lockfileVersion: 3 }),
      "packages/api/package.json": packageJson("@repo/api"),
    });
    const report = resolve(path.join(root, "packages", "api"), "npm install zod");
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(report.unknownReasons.join(" ")).toMatch(/cannot be evaluated|unsupported/i);
  });

  it("a pnpm-only workspace is PROJECT_LOCAL for npm (npm ignores pnpm-workspace.yaml)", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", { private: true }),
      "pnpm-workspace.yaml": "packages:\n  - 'apps/*'\n  - 'packages/*'\n",
      "apps/web/package.json": packageJson("@repo/web"),
    });
    const report = resolve(path.join(root, "apps", "web"), "npm install zod");
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PROJECT_LOCAL");
    expect(report.workspaceRoot).toBeUndefined();
    expect(report.packageRoot).toBe(path.join(root, "apps", "web"));
    expect(report.targetPath).toBe(path.join(root, "apps", "web", "node_modules"));
  });
});

// P044-FIX-R2 (GPT final review R2, P1-R2-02): npm Workspaces arrived
// in npm 7.0.0 (2020-10-13); npm 6 has no workspace behaviour and
// ignores the `workspaces` field. The gate lives in
// localTargetForPackage (plain / --prefix branches) and in the
// explicit --workspace branch.
describe("npm resolver: workspace version gate (FIX-R2, P1-R2-02)", () => {
  it("npm 6 in a workspace member is STANDALONE (the declaration is ignored, not hoisted)", () => {
    const root = npmRepo();
    const member = path.join(root, "packages", "api");
    const report = resolve(member, "npm install zod", {}, {
      managerVersion: "6.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PROJECT_LOCAL");
    expect(report.packageRoot).toBe(member);
    expect(report.targetPath).toBe(path.join(member, "node_modules"));
    expect(effectOf(report, path.join(member, "package.json"))).toBe("WILL_WRITE");
    expect(effectOf(report, path.join(member, "package-lock.json"))).toBe("WILL_WRITE");
    // The workspace root lockfile is NOT this package's lockfile.
    expect(
      report.fileEffects.find((e) => e.path === path.join(root, "package-lock.json")),
    ).toBeUndefined();
    expect(ruleIds(report)).toContain("npm.standalone-package");
    expect(ruleIds(report)).toContain("npm.workspace-ignored-npm6");
    expect(report.unknownReasons).toEqual([]);
  });

  it("npm 7 in a workspace member hoists (the Workspaces boundary)", () => {
    const root = npmRepo();
    const member = path.join(root, "packages", "api");
    const report = resolve(member, "npm install zod", {}, {
      managerVersion: "7.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("WORKSPACE");
    expect(report.targetPath).toBe(path.join(root, "node_modules"));
    expect(ruleIds(report)).toContain("npm.workspace-member");
  });

  it("a missing version makes a workspace-member install UNKNOWN", () => {
    const root = npmRepo();
    const member = path.join(root, "packages", "api");
    const report = resolve(member, "npm install zod");
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetKind).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(report.unknownReasons.join(" ")).toMatch(/manager-version/);
    expect(ruleIds(report)).toContain("npm.local-member-unknown");
    // FIX-R3 (P2-R3-01): the member manifest write is determined even
    // though the tree target is UNKNOWN — it must be retained, not
    // dropped with the rest of the file effects.
    expect(effectOf(report, path.join(member, "package.json"))).toBe("WILL_WRITE");
    expect(
      report.paths.find((p) => p.kind === "manifest"),
    ).toEqual({
      kind: "manifest",
      path: path.join(member, "package.json"),
      status: "DETERMINATE",
    });
  });

  it("an unsupported version makes a workspace-member install UNKNOWN", () => {
    const root = npmRepo();
    const member = path.join(root, "packages", "api");
    const report = resolve(member, "npm install zod", {}, {
      managerVersion: "99.99.99",
    });
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(ruleIds(report)).toContain("npm.local-member-unknown");
  });

  it("npm 6 with an explicit --workspace flag is UNKNOWN (the flag needs npm 7+)", () => {
    const root = npmRepo();
    const report = resolve(root, "npm install zod --workspace @repo/api", {}, {
      managerVersion: "6.0.0",
    });
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(ruleIds(report)).toContain("npm.workspace-version-too-old");
  });

  it("--workspace with a missing version is UNKNOWN", () => {
    const root = npmRepo();
    const report = resolve(root, "npm install zod --workspace @repo/api");
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(ruleIds(report)).toContain("npm.workspace-version-missing");
    // FIX-R3 (P2-R3-01): unlike a plain local install, an explicit
    // --workspace flag under a missing version has NO determined
    // manifest write (the flag itself is what the version gates), so
    // the UNKNOWN report correctly carries no file effects.
    expect(report.fileEffects).toEqual([]);
  });

  it("--prefix to a member with a missing version is UNKNOWN but retains the member manifest write (FIX-R3, P2-R3-01)", () => {
    const root = npmRepo();
    const member = path.join(root, "packages", "api");
    const report = resolve(root, `npm install zod --prefix ${member}`);
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(ruleIds(report)).toContain("npm.prefix-member-unknown");
    expect(effectOf(report, path.join(member, "package.json"))).toBe("WILL_WRITE");
    expect(
      report.paths.find((p) => p.kind === "manifest"),
    ).toEqual({
      kind: "manifest",
      path: path.join(member, "package.json"),
      status: "DETERMINATE",
    });
  });

  // FIX-R4 (GPT R4 P1-R4-01): FIX-R3 retained the member manifest
  // effect in UNKNOWN reports but stamped WILL_WRITE unconditionally.
  // Only a package-naming install writes the manifest — `npm ci`,
  // `npm update`, and a bare `npm install` only READ it, so their
  // UNKNOWN reports must retain READ_ONLY, not WILL_WRITE. The
  // manifest path itself stays DETERMINATE in all cases.
  it.each([
    ["npm ci", "missing version"],
    ["npm update zod", "missing version"],
    ["npm install", "missing version"],
  ])(
    "%s in a workspace member with a %s is UNKNOWN and retains the member manifest as READ_ONLY",
    (command, _label) => {
      const root = npmRepo();
      const member = path.join(root, "packages", "api");
      const report = resolve(member, command);
      expect(report.verdict).toBe("UNKNOWN");
      expect(report.targetPath).toBeUndefined();
      expect(ruleIds(report)).toContain("npm.local-member-unknown");
      expect(effectOf(report, path.join(member, "package.json"))).toBe("READ_ONLY");
      expect(
        report.paths.find((p) => p.kind === "manifest"),
      ).toEqual({
        kind: "manifest",
        path: path.join(member, "package.json"),
        status: "DETERMINATE",
      });
      // No other file effect is retained: the lockfile position
      // (member vs workspace root) itself depends on the version.
      expect(report.fileEffects).toHaveLength(1);
    },
  );

  it.each([
    ["npm ci", { managerVersion: "99.99.99" }],
    ["npm update zod", { managerVersion: "99.99.99" }],
    ["npm install", { managerVersion: "99.99.99" }],
  ])(
    "%s in a workspace member with an unsupported version is UNKNOWN and retains the member manifest as READ_ONLY",
    (command, opts) => {
      const root = npmRepo();
      const member = path.join(root, "packages", "api");
      const report = resolve(member, command, {}, opts);
      expect(report.verdict).toBe("UNKNOWN");
      expect(report.targetPath).toBeUndefined();
      expect(ruleIds(report)).toContain("npm.local-member-unknown");
      expect(effectOf(report, path.join(member, "package.json"))).toBe("READ_ONLY");
      expect(report.fileEffects).toHaveLength(1);
    },
  );

  it.each([
    ["npm ci", "npm.prefix-member-unknown"],
    ["npm update zod", "npm.prefix-member-unknown"],
    ["npm install", "npm.prefix-member-unknown"],
  ])(
    "--prefix to a member with a missing version: %s is UNKNOWN and retains the member manifest as READ_ONLY",
    (command, ruleId) => {
      const root = npmRepo();
      const member = path.join(root, "packages", "api");
      const report = resolve(root, `${command} --prefix ${member}`);
      expect(report.verdict).toBe("UNKNOWN");
      expect(report.targetPath).toBeUndefined();
      expect(ruleIds(report)).toContain(ruleId);
      expect(effectOf(report, path.join(member, "package.json"))).toBe("READ_ONLY");
      expect(
        report.paths.find((p) => p.kind === "manifest"),
      ).toEqual({
        kind: "manifest",
        path: path.join(member, "package.json"),
        status: "DETERMINATE",
      });
      expect(report.fileEffects).toHaveLength(1);
    },
  );

  it("npm 6 with --prefix to a member is STANDALONE (same ignore rule)", () => {
    const root = npmRepo();
    const member = path.join(root, "packages", "api");
    const report = resolve(root, `npm install zod --prefix ${member}`, {}, {
      managerVersion: "6.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PROJECT_LOCAL");
    expect(report.targetPath).toBe(path.join(member, "node_modules"));
    expect(ruleIds(report)).toContain("npm.workspace-ignored-npm6");
  });

  it("a standalone package does not fail closed on a missing version (no workspace declared)", () => {
    const root = soloRepo();
    const report = resolve(root, "npm install eslint");
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PROJECT_LOCAL");
  });
});

describe("npm resolver: explicit --workspace / -w", () => {
  it("maps --workspace by exact member name", () => {
    const root = npmRepo();
    const report = resolve(root, "npm install zod --workspace @repo/api", {}, {
      managerVersion: "11.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("WORKSPACE");
    expect(report.packageRoot).toBe(path.join(root, "packages", "api"));
    expect(report.targetPath).toBe(path.join(root, "node_modules"));
    expect(effectOf(report, path.join(root, "packages", "api", "package.json"))).toBe("WILL_WRITE");
    expect(ruleIds(report)).toContain("npm.explicit-workspace");
  });

  it("maps -w by path relative to the workspace root and by absolute path", () => {
    const root = npmRepo();
    const byRelative = resolve(root, "npm install zod -w packages/api", {}, {
      managerVersion: "11.0.0",
    });
    expect(byRelative.verdict).toBe("DETERMINATE");
    expect(byRelative.packageRoot).toBe(path.join(root, "packages", "api"));

    const byAbsolute = resolve(
      root,
      `npm install zod --workspace ${path.join(root, "apps", "web")}`,
      {},
      { managerVersion: "11.0.0" },
    );
    expect(byAbsolute.verdict).toBe("DETERMINATE");
    expect(byAbsolute.packageRoot).toBe(path.join(root, "apps", "web"));
  });

  it("maps --workspace to the root package by its name", () => {
    const root = npmRepo();
    const report = resolve(root, "npm install zod --workspace repo", {}, {
      managerVersion: "11.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.packageRoot).toBe(root);
    expect(report.targetKind).toBe("WORKSPACE");
  });

  it("unmatched --workspace value is UNKNOWN", () => {
    const root = npmRepo();
    const report = resolve(root, "npm install zod --workspace @repo/nope");
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(report.unknownReasons.join(" ")).toMatch(/no workspace member matches/);
  });

  it("multiple -w values selecting different members are UNKNOWN", () => {
    const root = npmRepo();
    const report = resolve(
      root,
      "npm install zod -w @repo/api -w @repo/web",
    );
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(report.unknownReasons.join(" ")).toMatch(/different members/);
  });

  it("repeated -w values for the same member are DETERMINATE", () => {
    const root = npmRepo();
    const report = resolve(
      root,
      "npm install zod -w @repo/api --workspace packages/api",
      {},
      { managerVersion: "11.0.0" },
    );
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.packageRoot).toBe(path.join(root, "packages", "api"));
  });

  it("duplicate member names make --workspace ambiguous (UNKNOWN)", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("repo", {
        private: true,
        workspaces: ["apps/*", "packages/*"],
      }),
      "package-lock.json": JSON.stringify({ lockfileVersion: 3 }),
      "apps/dup/package.json": packageJson("dup"),
      "packages/dup/package.json": packageJson("dup"),
    });
    const report = resolve(root, "npm install zod --workspace dup");
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(report.unknownReasons.join(" ")).toMatch(/more than one/);
  });

  it("--workspace with no npm workspace declared is UNKNOWN", () => {
    const root = soloRepo();
    const report = resolve(root, "npm install zod --workspace solo");
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
  });
});

describe("npm resolver: global install", () => {
  it("global install uses NPM_CONFIG_PREFIX (env beats .npmrc, no flag)", () => {
    const root = soloRepo();
    const prefix = path.join(root, "global-prefix");
    const report = resolve(root, "npm install -g eslint", {
      NPM_CONFIG_PREFIX: prefix,
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("NPM_GLOBAL");
    expect(report.targetPath).toBe(path.join(prefix, "lib", "node_modules"));
    expect(effectOf(report, path.join(prefix, "lib", "node_modules"))).toBe("WILL_WRITE");
    expect(effectOf(report, path.join(prefix, "bin"))).toBe("MAY_WRITE");
    expect(report.packageRoot).toBeUndefined();
    expect(ruleIds(report)).toContain("npm.global-prefix-env");
    expect(ruleIds(report)).toContain("npm.global-target");
  });

  it("global install uses the .npmrc prefix when no flag or env is set", () => {
    const root = tempDir();
    const prefix = path.join(root, "npm-global");
    writeTree(root, {
      "package.json": packageJson("solo"),
      ".npmrc": `prefix=${prefix}\n`,
    });
    const report = resolve(root, "npm install -g eslint");
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("NPM_GLOBAL");
    expect(report.targetPath).toBe(path.join(prefix, "lib", "node_modules"));
    expect(ruleIds(report)).toContain("npm.global-prefix-npmrc");
  });

  it("--prefix flag beats NPM_CONFIG_PREFIX for a global install", () => {
    const root = soloRepo();
    const flagPrefix = path.join(root, "flag-prefix");
    const envPrefix = path.join(root, "env-prefix");
    const report = resolve(
      root,
      `npm install -g eslint --prefix ${flagPrefix}`,
      { NPM_CONFIG_PREFIX: envPrefix },
    );
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetPath).toBe(path.join(flagPrefix, "lib", "node_modules"));
    expect(ruleIds(report)).toContain("npm.global-prefix-flag");
  });

  it("global install with no provable prefix is UNKNOWN, never guessed", () => {
    const root = soloRepo();
    const report = resolve(root, "npm install -g eslint");
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetKind).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(report.unknownReasons.join(" ")).toMatch(/no global prefix can be proven/);
  });

  it("global update targets the global tree; no manifest or lockfile effects", () => {
    const root = soloRepo();
    const prefix = path.join(root, "global-prefix");
    const report = resolve(root, "npm update -g", {
      NPM_CONFIG_PREFIX: prefix,
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.action).toBe("update");
    expect(report.targetKind).toBe("NPM_GLOBAL");
    expect(report.targetPath).toBe(path.join(prefix, "lib", "node_modules"));
    expect(
      report.fileEffects.some((e) => e.path.endsWith("package.json")),
    ).toBe(false);
  });

  it("bare `npm install -g` (no package) is UNKNOWN", () => {
    const root = soloRepo();
    const prefix = path.join(root, "global-prefix");
    const report = resolve(root, "npm install -g", {
      NPM_CONFIG_PREFIX: prefix,
    });
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
  });

  it("global install is determinate even with no package.json in the cwd", () => {
    const root = tempDir();
    const prefix = path.join(root, "global-prefix");
    const report = resolve(root, "npm install -g eslint", {
      NPM_CONFIG_PREFIX: prefix,
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("NPM_GLOBAL");
  });
});

describe("npm resolver: npm ci", () => {
  it("ci deletes and recreates the tree; manifest and lockfile are read-only", () => {
    const root = soloRepo(true);
    const report = resolve(root, "npm ci");
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.action).toBe("ci");
    expect(report.targetKind).toBe("PROJECT_LOCAL");
    expect(report.targetPath).toBe(path.join(root, "node_modules"));
    expect(effectOf(report, path.join(root, "package.json"))).toBe("READ_ONLY");
    expect(effectOf(report, path.join(root, "package-lock.json"))).toBe("READ_ONLY");
    expect(effectOf(report, path.join(root, "node_modules"))).toBe("DELETE_RECREATE");
    expect(ruleIds(report)).toContain("npm.ci-rebuild");
  });

  it("ci in a workspace member rebuilds the root tree from the root lockfile", () => {
    const root = npmRepo();
    const member = path.join(root, "packages", "api");
    const report = resolve(member, "npm ci", {}, {
      managerVersion: "11.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("WORKSPACE");
    expect(report.targetPath).toBe(path.join(root, "node_modules"));
    expect(effectOf(report, path.join(root, "package-lock.json"))).toBe("READ_ONLY");
    expect(effectOf(report, path.join(root, "node_modules"))).toBe("DELETE_RECREATE");
  });

  it("ci without a lockfile is UNKNOWN", () => {
    const root = soloRepo(false);
    const report = resolve(root, "npm ci");
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(report.unknownReasons.join(" ")).toMatch(/requires a lockfile/);
  });

  it("ci honours npm-shrinkwrap.json as the lockfile", () => {
    const root = tempDir();
    writeTree(root, {
      "package.json": packageJson("solo"),
      "npm-shrinkwrap.json": JSON.stringify({ lockfileVersion: 3 }),
    });
    const report = resolve(root, "npm ci");
    expect(report.verdict).toBe("DETERMINATE");
    expect(effectOf(report, path.join(root, "npm-shrinkwrap.json"))).toBe("READ_ONLY");
  });

  it("ci --workspace is UNKNOWN (scope not provable from the frozen contract)", () => {
    const root = npmRepo();
    const report = resolve(root, "npm ci --workspace @repo/api");
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
  });
});

describe("npm resolver: npm update", () => {
  it("local update writes lockfile and tree but not the manifest ranges", () => {
    const root = soloRepo(true);
    const report = resolve(root, "npm update");
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.action).toBe("update");
    expect(report.targetKind).toBe("PROJECT_LOCAL");
    expect(effectOf(report, path.join(root, "package.json"))).toBe("READ_ONLY");
    expect(effectOf(report, path.join(root, "package-lock.json"))).toBe("WILL_WRITE");
    expect(effectOf(report, path.join(root, "node_modules"))).toBe("WILL_WRITE");
  });

  it("update of named packages in a workspace member targets the member manifest and root tree", () => {
    const root = npmRepo();
    const member = path.join(root, "packages", "api");
    const report = resolve(member, "npm update zod", {}, {
      managerVersion: "11.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("WORKSPACE");
    expect(effectOf(report, path.join(member, "package.json"))).toBe("READ_ONLY");
    expect(effectOf(report, path.join(root, "package-lock.json"))).toBe("WILL_WRITE");
  });
});

describe("npm resolver: --prefix for local installs", () => {
  it("--prefix to the workspace root targets the root as a workspace install", () => {
    const root = npmRepo();
    const report = resolve(
      path.join(root, "packages", "api"),
      `npm install zod --prefix ${root}`,
      {},
      { managerVersion: "11.0.0" },
    );
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("WORKSPACE");
    expect(report.packageRoot).toBe(root);
    expect(report.targetPath).toBe(path.join(root, "node_modules"));
    expect(ruleIds(report)).toContain("npm.prefix-flag-local");
  });

  it("--prefix to a member directory targets that member (tree still hoisted to root)", () => {
    const root = npmRepo();
    const member = path.join(root, "packages", "api");
    const report = resolve(root, `npm install zod --prefix ${member}`, {}, {
      managerVersion: "11.0.0",
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("WORKSPACE");
    expect(report.packageRoot).toBe(member);
    expect(report.targetPath).toBe(path.join(root, "node_modules"));
    expect(effectOf(report, path.join(member, "package.json"))).toBe("WILL_WRITE");
  });

  it("a relative --prefix resolves against the cwd", () => {
    const root = npmRepo();
    const report = resolve(
      path.join(root, "packages"),
      "npm install zod --prefix ../packages/api",
      {},
      { managerVersion: "11.0.0" },
    );
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.packageRoot).toBe(path.join(root, "packages", "api"));
    expect(report.assumptions.join(" ")).toMatch(/resolved against the cwd/);
  });

  it("--prefix to a directory the snapshot does not prove is a package is UNKNOWN", () => {
    const root = npmRepo();
    const report = resolve(
      root,
      `npm install zod --prefix ${path.join(root, "nowhere")}`,
    );
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.targetPath).toBeUndefined();
    expect(report.unknownReasons.join(" ")).toMatch(/does not prove to hold a package\.json/);
  });

  it("--prefix does not redirect a local install via env/.npmrc prefix (global-only)", () => {
    // NPM_CONFIG_PREFIX alone must not move a local install away from
    // the cwd package: only the CLI flag forces a non-global command
    // into another directory (npm `prefix` docs).
    const root = soloRepo();
    const prefix = path.join(root, "elsewhere");
    const report = resolve(root, "npm install eslint", {
      NPM_CONFIG_PREFIX: prefix,
    });
    expect(report.verdict).toBe("DETERMINATE");
    expect(report.targetKind).toBe("PROJECT_LOCAL");
    expect(report.targetPath).toBe(path.join(root, "node_modules"));
  });

  it("ci --prefix rebuilds that prefix target when its lockfile is proven", () => {
    const root = soloRepo(true);
    const report = resolve(root, `npm ci --prefix ${root}`);
    expect(report.verdict).toBe("DETERMINATE");
    expect(effectOf(report, path.join(root, "node_modules"))).toBe("DELETE_RECREATE");
    expect(effectOf(report, path.join(root, "package-lock.json"))).toBe("READ_ONLY");
  });
});
