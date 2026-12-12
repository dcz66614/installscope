// P044-FIX-R1: manager version profiles (GPT final review R1,
// P1-R1-02). The modeled ranges are the versions the resolvers were
// built and tested against; anything outside them is unmodeled and
// fails closed where the version could change the target.

import { describe, expect, it } from "vitest";
import {
  parseVersionParts,
  pnpmGlobalBinDirLeaf,
  pnpmGlobalStoreRootLeaf,
  resolveVersionProfile,
} from "../../src/domain/versionProfiles.js";

describe("resolveVersionProfile", () => {
  it("a missing version is 'missing' for every manager", () => {
    expect(resolveVersionProfile("npm", undefined)).toEqual({
      status: "missing",
    });
    expect(resolveVersionProfile("pnpm", undefined)).toEqual({
      status: "missing",
    });
    expect(resolveVersionProfile("uv", undefined)).toEqual({
      status: "missing",
    });
  });

  it("npm accepts 6–11 and rejects outside", () => {
    expect(resolveVersionProfile("npm", "6.0.0").status).toBe("supported");
    expect(resolveVersionProfile("npm", "11.0.0").status).toBe("supported");
    expect(resolveVersionProfile("npm", "5.9.9").status).toBe("unsupported");
    expect(resolveVersionProfile("npm", "12.0.0").status).toBe("unsupported");
    expect(resolveVersionProfile("npm", "99.99.99").status).toBe(
      "unsupported",
    );
  });

  it("pnpm accepts 9–12 and rejects outside", () => {
    expect(resolveVersionProfile("pnpm", "9.0.0").status).toBe("supported");
    expect(resolveVersionProfile("pnpm", "10.0.0").status).toBe("supported");
    expect(resolveVersionProfile("pnpm", "11.0.0").status).toBe("supported");
    expect(resolveVersionProfile("pnpm", "12.5.0").status).toBe("supported");
    expect(resolveVersionProfile("pnpm", "8.15.0").status).toBe("unsupported");
    expect(resolveVersionProfile("pnpm", "13.0.0").status).toBe(
      "unsupported",
    );
  });

  it("uv accepts 0.5.0–0.9.x and rejects outside", () => {
    expect(resolveVersionProfile("uv", "0.5.0").status).toBe("supported");
    expect(resolveVersionProfile("uv", "0.8.0").status).toBe("supported");
    expect(resolveVersionProfile("uv", "0.9.99").status).toBe("supported");
    expect(resolveVersionProfile("uv", "0.4.0").status).toBe("unsupported");
    expect(resolveVersionProfile("uv", "1.0.0").status).toBe("unsupported");
    expect(resolveVersionProfile("uv", "99.99.99").status).toBe(
      "unsupported",
    );
  });

  it("prerelease/build suffixes do not change the range check", () => {
    expect(resolveVersionProfile("pnpm", "11.0.0-rc.1").status).toBe(
      "supported",
    );
    expect(resolveVersionProfile("uv", "0.8.0+build.1").status).toBe(
      "supported",
    );
  });

  it("a non-semver string is unsupported, and 'unknown' has no profile", () => {
    expect(resolveVersionProfile("npm", "banana").status).toBe("unsupported");
    expect(resolveVersionProfile("uv", "1.0").status).toBe("unsupported");
    expect(resolveVersionProfile("unknown", "11.0.0").status).toBe(
      "unsupported",
    );
  });
});

describe("pnpmGlobalBinDirLeaf", () => {
  it("pnpm 11+ appends 'bin'; pnpm 10 and earlier do not", () => {
    expect(pnpmGlobalBinDirLeaf(11)).toBe("bin");
    expect(pnpmGlobalBinDirLeaf(12)).toBe("bin");
    expect(pnpmGlobalBinDirLeaf(10)).toBe("");
    expect(pnpmGlobalBinDirLeaf(9)).toBe("");
  });
});

// P044-FIX-R2 (P1-R2-01): the global package store root branches on
// the pnpm major version too — v11 for pnpm 11+, the global directory
// itself for pnpm 10 and earlier (pnpm docs, "Global packages").
// P044-FIX-R3 (P1-R3-01): the ≤10 branch was wrong — pnpm 9/10 install
// global packages under a `5` subdirectory of the global directory
// (pnpm 12.8 release notes: pnpm 10 used `<global-dir>/5`).
describe("pnpmGlobalStoreRootLeaf", () => {
  it("pnpm 11+ appends 'v11'; pnpm 9/10 append '5'", () => {
    expect(pnpmGlobalStoreRootLeaf(11)).toBe("v11");
    expect(pnpmGlobalStoreRootLeaf(12)).toBe("v11");
    expect(pnpmGlobalStoreRootLeaf(10)).toBe("5");
    expect(pnpmGlobalStoreRootLeaf(9)).toBe("5");
  });
});

describe("parseVersionParts", () => {
  it("parses X.Y.Z with optional suffixes", () => {
    expect(parseVersionParts("10.0.0")).toEqual({
      major: 10,
      minor: 0,
      patch: 0,
    });
    expect(parseVersionParts("0.8.0-rc.1")).toEqual({
      major: 0,
      minor: 8,
      patch: 0,
    });
    expect(parseVersionParts("banana")).toBeUndefined();
    expect(parseVersionParts("1.0")).toBeUndefined();
  });
});
