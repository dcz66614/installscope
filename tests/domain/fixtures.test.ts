// P044-T002: fixture-contract tests. Every example fixture shipped with
// the frozen format must validate; a fixture that breaks the fail-closed
// rules (e.g. UNKNOWN carrying a targetPath, or a confidence score in the
// golden label) must be rejected.
import { describe, expect, it } from "vitest";
import {
  validateCommandFixture,
  validateLayoutFixture,
} from "../fixtures/schema/fixture.js";
import c001 from "../fixtures/commands/C001-pnpm-add-member.json";
import c002 from "../fixtures/commands/C002-npm-install-global.json";
import c003 from "../fixtures/commands/C003-compound-shell-unknown.json";
import c004 from "../fixtures/commands/C004-uv-tool-install.json";
import c005 from "../fixtures/commands/C005-uv-add-project.json";
import c006 from "../fixtures/commands/C006-pnpm-python-integration-unknown.json";
import l17 from "../fixtures/layouts/L17-pnpm-workspace.json";
import l25 from "../fixtures/layouts/L25-uv-project.json";
import l37 from "../fixtures/layouts/L37-pnpm-python-integration.json";

const commandFixtures = [c001, c002, c003, c004, c005, c006];
const layoutFixtures = [l17, l25, l37];

describe("example layout fixtures", () => {
  it.each(layoutFixtures.map((f) => [f.layoutId, f]))(
    "layout %s validates",
    (_layoutId, fixture) => {
      const result = validateLayoutFixture(fixture);
      expect(result.ok).toBe(true);
      if (!result.ok) {
        throw new Error(result.errors.join("; "));
      }
    },
  );

  it("rejects a layout fixture with an empty files map", () => {
    const result = validateLayoutFixture({
      schemaVersion: "installscope.fixture-layout/v1",
      layoutId: "L99",
      description: "empty",
      files: {},
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a layout fixture with a credential-shaped path", () => {
    const result = validateLayoutFixture({
      schemaVersion: "installscope.fixture-layout/v1",
      layoutId: "L99",
      description: "bad path",
      files: { "config/_authToken.txt": "secret-value" },
    });
    // "_authToken" in a file *path* is credential-shaped and forbidden.
    expect(result.ok).toBe(false);
  });
});

describe("example command fixtures", () => {
  it.each(commandFixtures.map((f) => [f.fixtureId, f]))(
    "command fixture %s validates",
    (_fixtureId, fixture) => {
      const result = validateCommandFixture(fixture);
      expect(result.ok).toBe(true);
      if (!result.ok) {
        throw new Error(result.errors.join("; "));
      }
    },
  );

  it("C001 is a DETERMINATE workspace add with manifest + lockfile effects", () => {
    const result = validateCommandFixture(c001);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.expected.verdict).toBe("DETERMINATE");
      expect(result.value.expected.targetKind).toBe("WORKSPACE");
      expect(result.value.expected.targetPath).toBe(
        "/work/repo/node_modules/.pnpm",
      );
      expect(result.value.expected.manifestEffects).toEqual([
        {
          path: "/work/repo/packages/api/package.json",
          effect: "WILL_WRITE",
        },
      ]);
      expect(result.value.expected.lockfileEffects).toEqual([
        { path: "/work/repo/pnpm-lock.yaml", effect: "MAY_WRITE" },
      ]);
    }
  });

  it("C003 and C006 are UNKNOWN with no targetPath", () => {
    for (const fixture of [c003, c006]) {
      const result = validateCommandFixture(fixture);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.expected.verdict).toBe("UNKNOWN");
        expect(result.value.expected.targetPath).toBeUndefined();
      }
    }
  });

  it("every command fixture references a shipped layout", () => {
    const layoutIds = new Set(layoutFixtures.map((f) => f.layoutId));
    for (const fixture of commandFixtures) {
      expect(layoutIds.has(fixture.layoutId)).toBe(true);
    }
  });

  it("rejects an UNKNOWN fixture that carries a targetPath", () => {
    const bad = JSON.parse(JSON.stringify(c003)) as Record<string, unknown>;
    (bad.expected as Record<string, unknown>).targetPath =
      "/work/repo/node_modules/.pnpm";
    const result = validateCommandFixture(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("targetPath");
    }
  });

  it("rejects a DETERMINATE fixture without a targetPath", () => {
    const bad = JSON.parse(JSON.stringify(c001)) as Record<string, unknown>;
    delete (bad.expected as Record<string, unknown>).targetPath;
    expect(validateCommandFixture(bad).ok).toBe(false);
  });

  it("rejects a fixture whose golden label carries a confidence score", () => {
    const bad = JSON.parse(JSON.stringify(c001)) as Record<string, unknown>;
    (bad.expected as Record<string, unknown>).confidence = 0.9;
    const result = validateCommandFixture(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("confidence");
    }
  });

  it("rejects a fixture whose environment is not whitelisted", () => {
    const bad = JSON.parse(JSON.stringify(c002)) as Record<string, unknown>;
    (bad.input as Record<string, unknown>).environment = {
      PATH: "/usr/bin",
    };
    expect(validateCommandFixture(bad).ok).toBe(false);
  });

  it("rejects a fixture with an empty ruleIds list", () => {
    const bad = JSON.parse(JSON.stringify(c001)) as Record<string, unknown>;
    (bad.expected as Record<string, unknown>).ruleIds = [];
    expect(validateCommandFixture(bad).ok).toBe(false);
  });
});
