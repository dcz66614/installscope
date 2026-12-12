// P044-T004: whitelisted configuration reading tests.
//
// Synthetic temp trees and snapshots only. In particular these tests
// prove the negative: auth tokens, passwords and other credential
// values placed in a `.npmrc` are never returned, and `.env` files are
// never read at all (PROJECT_BOOK.md §10.3, §14).

import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  readNpmrcChain,
  resolvePnpmGlobalDirs,
  resolveUvEnvironment,
} from "../../src/discovery/config.js";
import {
  cleanupTempDirs,
  tempDir,
  unknownRuleIds,
  writeTree,
} from "./helpers.js";

afterEach(() => {
  cleanupTempDirs();
});

describe("readNpmrcChain", () => {
  it("reads prefix from the nearest .npmrc on the ancestor chain", () => {
    const root = tempDir();
    const home = tempDir();
    writeTree(root, {
      ".npmrc": "prefix=/proj/global\n",
      "packages/api/.npmrc": "prefix=/api/global\n",
      "packages/api/src": null,
    });
    writeTree(home, { ".npmrc": "prefix=/home/global\n" });
    const result = readNpmrcChain({
      cwd: path.join(root, "packages", "api", "src"),
      platform: "linux",
      environment: { HOME: home },
    });
    expect(result.prefix).toBe("/api/global");
    expect(result.prefixSource).toBe(
      path.join(root, "packages", "api", ".npmrc"),
    );
  });

  it("falls back to the user ~/.npmrc when no project .npmrc states a prefix", () => {
    const root = tempDir();
    const home = tempDir();
    writeTree(home, { ".npmrc": "prefix=/home/global\n" });
    const result = readNpmrcChain({
      cwd: root,
      platform: "linux",
      environment: { HOME: home },
    });
    expect(result.prefix).toBe("/home/global");
    expect(result.prefixSource).toBe(path.join(home, ".npmrc"));
  });

  it("never returns auth tokens, passwords or other credential values", () => {
    const root = tempDir();
    writeTree(root, {
      ".npmrc":
        "//registry.npmjs.org/:_authToken=SECRET-TOKEN-123\n" +
        "password=hunter2\n" +
        "certfile=/etc/ssl/cert.pem\n" +
        "prefix=/proj/global\n",
    });
    const result = readNpmrcChain({
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.prefix).toBe("/proj/global");
    expect(JSON.stringify(result)).not.toContain("SECRET-TOKEN-123");
    expect(JSON.stringify(result)).not.toContain("hunter2");
    expect(JSON.stringify(result)).not.toContain("cert.pem");
  });

  it("expands ${VAR} only from the whitelisted snapshot", () => {
    const root = tempDir();
    const home = tempDir();
    writeTree(root, { ".npmrc": "prefix=${HOME}/.npm-global\n" });
    const result = readNpmrcChain({
      cwd: root,
      platform: "linux",
      environment: { HOME: home },
    });
    expect(result.prefix).toBe(path.join(home, ".npm-global"));
  });

  it("an unresolvable ${VAR} makes the key UNKNOWN, never guessed", () => {
    const root = tempDir();
    writeTree(root, { ".npmrc": "prefix=${DOES_NOT_EXIST}/x\n" });
    const result = readNpmrcChain({
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.prefix).toBeUndefined();
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.npmrc-unresolved-env-var",
    );
  });

  it("follows globalconfig one level to the global npmrc", () => {
    const root = tempDir();
    const globalNpmrc = path.join(root, "global-npmrc");
    writeTree(root, {
      ".npmrc": `globalconfig=${globalNpmrc}\n`,
      "global-npmrc": "prefix=/global/prefix\n",
    });
    const result = readNpmrcChain({
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.globalconfig).toBe(globalNpmrc);
    expect(result.prefix).toBe("/global/prefix");
    expect(result.prefixSource).toBe(globalNpmrc);
  });

  it("resolves a relative prefix against its .npmrc directory (assumption recorded)", () => {
    const root = tempDir();
    writeTree(root, {
      "packages/api/.npmrc": "prefix=./.npm-global\n",
    });
    const result = readNpmrcChain({
      cwd: path.join(root, "packages", "api"),
      platform: "linux",
      environment: {},
    });
    expect(result.prefix).toBe(path.join(root, "packages", "api", ".npm-global"));
    expect(result.assumptions.length).toBeGreaterThan(0);
  });

  it("never reads .env files", () => {
    const root = tempDir();
    writeTree(root, { ".env": "prefix=/evil\nNPM_CONFIG_PREFIX=/evil\n" });
    const result = readNpmrcChain({
      cwd: root,
      platform: "linux",
      environment: {},
    });
    expect(result.prefix).toBeUndefined();
    expect(result.sources).toEqual([]);
  });

  it("an explicitly provided config file wins over the chain", () => {
    const root = tempDir();
    const explicit = path.join(root, "explicit-npmrc");
    writeTree(root, {
      ".npmrc": "prefix=/proj/global\n",
      "explicit-npmrc": "prefix=/explicit/global\n",
    });
    const result = readNpmrcChain({
      cwd: root,
      platform: "linux",
      environment: {},
      explicitConfigFiles: [explicit],
    });
    expect(result.prefix).toBe("/explicit/global");
    expect(result.prefixSource).toBe(explicit);
  });
});

describe("resolvePnpmGlobalDirs", () => {
  it("PNPM_HOME wins: <home>/global and <home>/bin (pnpm 11)", () => {
    const result = resolvePnpmGlobalDirs({ PNPM_HOME: "/opt/pnpm-home" }, "linux", {
      managerVersion: "11.0.0",
    });
    expect(result.source).toBe("pnpm-home");
    expect(result.globalDir).toBe("/opt/pnpm-home/global");
    expect(result.globalBinDir).toBe("/opt/pnpm-home/bin");
    // FIX-R2 (P1-R2-01): pnpm 11 stores each global install under
    // global/v11/{hash}; the store root is global/v11.
    expect(result.globalStoreRoot).toBe("/opt/pnpm-home/global/v11");
    expect(result.unknown).toEqual([]);
  });

  it("XDG_DATA_HOME is used when PNPM_HOME is absent (pnpm 11)", () => {
    const result = resolvePnpmGlobalDirs(
      { XDG_DATA_HOME: "/xdg/data" },
      "linux",
      { managerVersion: "11.0.0" },
    );
    expect(result.source).toBe("xdg-data-home");
    expect(result.globalDir).toBe("/xdg/data/pnpm/global");
    expect(result.globalBinDir).toBe("/xdg/data/pnpm/bin");
    expect(result.globalStoreRoot).toBe("/xdg/data/pnpm/global/v11");
  });

  it("Linux home default is ~/.local/share/pnpm (pnpm 11)", () => {
    const result = resolvePnpmGlobalDirs({ HOME: "/home/sam" }, "linux", {
      managerVersion: "11.0.0",
    });
    expect(result.source).toBe("home-default");
    expect(result.globalDir).toBe("/home/sam/.local/share/pnpm/global");
    expect(result.globalBinDir).toBe("/home/sam/.local/share/pnpm/bin");
    expect(result.globalStoreRoot).toBe(
      "/home/sam/.local/share/pnpm/global/v11",
    );
  });

  it("macOS home default is ~/Library/pnpm (pnpm 11)", () => {
    const result = resolvePnpmGlobalDirs({ HOME: "/Users/sam" }, "darwin", {
      managerVersion: "11.0.0",
    });
    expect(result.globalDir).toBe("/Users/sam/Library/pnpm/global");
    expect(result.globalBinDir).toBe("/Users/sam/Library/pnpm/bin");
    expect(result.globalStoreRoot).toBe("/Users/sam/Library/pnpm/global/v11");
  });

  it("Windows home default is %USERPROFILE%\\AppData\\Local\\pnpm (pnpm 11)", () => {
    const result = resolvePnpmGlobalDirs(
      { USERPROFILE: "C:\\Users\\sam" },
      "win32",
      { managerVersion: "11.0.0" },
    );
    expect(result.globalDir).toBe(
      path.join("C:\\Users\\sam", "AppData", "Local", "pnpm", "global"),
    );
    expect(result.globalBinDir).toBe(
      path.join("C:\\Users\\sam", "AppData", "Local", "pnpm", "bin"),
    );
    expect(result.globalStoreRoot).toBe(
      path.join("C:\\Users\\sam", "AppData", "Local", "pnpm", "global", "v11"),
    );
  });

  // P044-FIX-R1 (P1-R1-02): pnpm 10 and earlier keep global
  // executables directly under PNPM_HOME — no `bin` leaf (pnpm
  // 11.0 release notes). P044-FIX-R3 (P1-R3-01): pnpm 9/10 global
  // packages live under `globalDir/5`, not the global directory
  // itself (pnpm 12.8 release notes).
  it("pnpm 10 keeps executables directly under PNPM_HOME (no bin leaf)", () => {
    const result = resolvePnpmGlobalDirs({ PNPM_HOME: "/opt/pnpm-home" }, "linux", {
      managerVersion: "10.0.0",
    });
    expect(result.source).toBe("pnpm-home");
    expect(result.globalDir).toBe("/opt/pnpm-home/global");
    expect(result.globalBinDir).toBe("/opt/pnpm-home");
    // FIX-R3 (P1-R3-01): pnpm 10 installs global packages under
    // the `5` subdirectory of the global directory.
    expect(result.globalStoreRoot).toBe("/opt/pnpm-home/global/5");
  });

  it("pnpm 10 home defaults have no bin leaf either", () => {
    const result = resolvePnpmGlobalDirs({ HOME: "/home/sam" }, "linux", {
      managerVersion: "10.9.1",
    });
    expect(result.globalDir).toBe("/home/sam/.local/share/pnpm/global");
    expect(result.globalBinDir).toBe("/home/sam/.local/share/pnpm");
    expect(result.globalStoreRoot).toBe("/home/sam/.local/share/pnpm/global/5");
    const xdg = resolvePnpmGlobalDirs({ XDG_DATA_HOME: "/xdg/data" }, "linux", {
      managerVersion: "10.0.0",
    });
    expect(xdg.globalBinDir).toBe("/xdg/data/pnpm");
    expect(xdg.globalStoreRoot).toBe("/xdg/data/pnpm/global/5");
  });

  it("a missing version makes a derived bin directory UNKNOWN (pnpm 11 vs 10 cannot be told apart)", () => {
    const result = resolvePnpmGlobalDirs({ PNPM_HOME: "/opt/pnpm-home" }, "linux");
    expect(result.globalDir).toBe("/opt/pnpm-home/global");
    expect(result.globalBinDir).toBeUndefined();
    // FIX-R2: the store root is version-dependent too, so it is
    // withheld as well.
    expect(result.globalStoreRoot).toBeUndefined();
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-version-missing",
    );
  });

  it("an unsupported version makes a derived bin directory UNKNOWN", () => {
    const result = resolvePnpmGlobalDirs({ PNPM_HOME: "/opt/pnpm-home" }, "linux", {
      managerVersion: "99.99.99",
    });
    expect(result.globalBinDir).toBeUndefined();
    expect(result.globalStoreRoot).toBeUndefined();
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-version-unsupported",
    );
    const tooOld = resolvePnpmGlobalDirs({ PNPM_HOME: "/opt/pnpm-home" }, "linux", {
      managerVersion: "8.15.0",
    });
    expect(tooOld.globalBinDir).toBeUndefined();
    expect(tooOld.globalStoreRoot).toBeUndefined();
    expect(unknownRuleIds(tooOld.unknown)).toContain(
      "discovery.pnpm-version-unsupported",
    );
  });

  it("no PNPM_HOME, XDG_DATA_HOME or home is UNKNOWN (with a version given)", () => {
    const result = resolvePnpmGlobalDirs({}, "linux", {
      managerVersion: "11.0.0",
    });
    expect(result.globalDir).toBeUndefined();
    expect(result.globalBinDir).toBeUndefined();
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-global-home-missing",
    );
  });

  it("an explicit global config.yaml wins over environment defaults", () => {
    const root = tempDir();
    const configFile = path.join(root, "config.yaml");
    writeTree(root, {
      "config.yaml": "global-dir: /custom/pnpm-global\nglobal-bin-dir: /custom/pnpm-bin\n",
    });
    const result = resolvePnpmGlobalDirs({ HOME: "/home/sam" }, "linux", {
      explicitConfigFiles: [configFile],
    });
    expect(result.source).toBe("config-file");
    expect(result.globalDir).toBe("/custom/pnpm-global");
    expect(result.globalBinDir).toBe("/custom/pnpm-bin");
    expect(result.sources).toContain(configFile);
  });

  it("an explicit global config.yaml without a version leaves the store root UNKNOWN (FIX-R2, P1-R2-01)", () => {
    // No config key names the store root: it is globalDir/5 for
    // pnpm 9/10 and globalDir/v11 for pnpm 11+ (FIX-R3, P1-R3-01),
    // so without a version it cannot be derived even when both
    // directories came from the config file. The globalDir itself
    // is still derived.
    const root = tempDir();
    const configFile = path.join(root, "config.yaml");
    writeTree(root, {
      "config.yaml": "global-dir: /custom/pnpm-global\nglobal-bin-dir: /custom/pnpm-bin\n",
    });
    const result = resolvePnpmGlobalDirs({ HOME: "/home/sam" }, "linux", {
      explicitConfigFiles: [configFile],
    });
    expect(result.source).toBe("config-file");
    expect(result.globalDir).toBe("/custom/pnpm-global");
    expect(result.globalBinDir).toBe("/custom/pnpm-bin");
    expect(result.globalStoreRoot).toBeUndefined();
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.pnpm-version-missing",
    );
    const versioned = resolvePnpmGlobalDirs({ HOME: "/home/sam" }, "linux", {
      explicitConfigFiles: [configFile],
      managerVersion: "11.0.0",
    });
    expect(versioned.globalStoreRoot).toBe("/custom/pnpm-global/v11");
    expect(versioned.unknown).toEqual([]);
  });

  it("an unparseable explicit config.yaml is UNKNOWN", () => {
    const root = tempDir();
    const configFile = path.join(root, "config.yaml");
    writeTree(root, { "config.yaml": "global-dir: [unclosed\n" });
    const result = resolvePnpmGlobalDirs({ HOME: "/home/sam" }, "linux", {
      explicitConfigFiles: [configFile],
    });
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.unparseable-pnpm-config",
    );
  });
});

describe("resolveUvEnvironment", () => {
  it("explicit UV_TOOL_DIR / UV_TOOL_BIN_DIR win", () => {
    const result = resolveUvEnvironment(
      { UV_TOOL_DIR: "/opt/uv/tools", UV_TOOL_BIN_DIR: "/opt/uv/bin" },
      "linux",
    );
    expect(result.toolDir).toBe("/opt/uv/tools");
    expect(result.toolBinDir).toBe("/opt/uv/bin");
    expect(result.unknown).toEqual([]);
  });

  it("Linux/macOS defaults derive from XDG_DATA_HOME or HOME", () => {
    const fromXdg = resolveUvEnvironment(
      { XDG_DATA_HOME: "/xdg/data", HOME: "/home/sam" },
      "linux",
    );
    expect(fromXdg.toolDir).toBe("/xdg/data/uv/tools");
    expect(fromXdg.toolBinDir).toBe("/home/sam/.local/bin");
    const fromHome = resolveUvEnvironment({ HOME: "/home/sam" }, "darwin");
    expect(fromHome.toolDir).toBe("/home/sam/.local/share/uv/tools");
    expect(fromHome.toolBinDir).toBe("/home/sam/.local/bin");
  });

  it("Windows tool dirs are UNKNOWN without explicit variables", () => {
    const result = resolveUvEnvironment(
      { USERPROFILE: "C:\\Users\\sam" },
      "win32",
    );
    expect(result.toolDir).toBeUndefined();
    expect(result.toolBinDir).toBeUndefined();
    expect(unknownRuleIds(result.unknown)).toContain(
      "discovery.uv-tool-dirs-unknown",
    );
  });

  it("VIRTUAL_ENV and CONDA_PREFIX resolve relative values against the cwd", () => {
    const root = tempDir();
    const result = resolveUvEnvironment(
      { VIRTUAL_ENV: "my-venv", CONDA_PREFIX: "/opt/conda/envs/base" },
      "linux",
      { cwd: root },
    );
    expect(result.virtualEnv).toBe(path.join(root, "my-venv"));
    expect(result.condaPrefix).toBe("/opt/conda/envs/base");
    expect(result.assumptions.length).toBeGreaterThan(0);
  });

  it("UV_PYTHON passes a version spec through and resolves a path", () => {
    const spec = resolveUvEnvironment({ UV_PYTHON: "3.12" }, "linux");
    expect(spec.uvPython).toBe("3.12");
    const root = tempDir();
    const byPath = resolveUvEnvironment(
      { UV_PYTHON: "./python3.12" },
      "linux",
      { cwd: root },
    );
    expect(byPath.uvPython).toBe(path.join(root, "python3.12"));
  });

  it("includeToolDirs: false skips tool-dir derivation entirely", () => {
    // Project discovery uses this: a missing UV_TOOL_DIR must not fail
    // a `uv add` / `uv sync` discovery.
    const result = resolveUvEnvironment({}, "linux", {
      includeToolDirs: false,
    });
    expect(result.toolDir).toBeUndefined();
    expect(result.toolBinDir).toBeUndefined();
    expect(result.unknown).toEqual([]);
  });
});
