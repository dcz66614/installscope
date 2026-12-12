// P044-T008: effects golden tests (PROJECT_BOOK.md §10.4).
//
// The merge contract under test (see src/resolver/effects.ts):
//   DELETE_RECREATE > WILL_WRITE > MAY_WRITE > UNKNOWN > READ_ONLY
// - a WILL_WRITE is never downgraded to MAY_WRITE / READ_ONLY / UNKNOWN;
// - an UNKNOWN alone is never promoted to a definite effect;
// - UNKNOWN beats READ_ONLY (an unprovable outcome is not a proven read);
// - a proven MAY_WRITE / WILL_WRITE from one source survives an
//   UNKNOWN from another (the UNKNOWN contributes no proof either way).

import { describe, expect, it } from "vitest";
import type { FileEffectEntry } from "../../src/domain/types.js";
import {
  EFFECT_PRIORITY,
  normalizeFileEffects,
  strongerEffect,
  unknownEffectsForKnownPaths,
} from "../../src/resolver/effects.js";

function entry(
  path: string,
  effect: FileEffectEntry["effect"],
  reason: string,
): FileEffectEntry {
  return { path, effect, reason };
}

describe("strongerEffect", () => {
  it("orders DELETE_RECREATE above WILL_WRITE above MAY_WRITE above UNKNOWN above READ_ONLY", () => {
    expect(EFFECT_PRIORITY.DELETE_RECREATE).toBeGreaterThan(
      EFFECT_PRIORITY.WILL_WRITE,
    );
    expect(EFFECT_PRIORITY.WILL_WRITE).toBeGreaterThan(
      EFFECT_PRIORITY.MAY_WRITE,
    );
    expect(EFFECT_PRIORITY.MAY_WRITE).toBeGreaterThan(
      EFFECT_PRIORITY.UNKNOWN,
    );
    expect(EFFECT_PRIORITY.UNKNOWN).toBeGreaterThan(
      EFFECT_PRIORITY.READ_ONLY,
    );
    expect(strongerEffect("WILL_WRITE", "MAY_WRITE")).toBe("WILL_WRITE");
    expect(strongerEffect("MAY_WRITE", "WILL_WRITE")).toBe("WILL_WRITE");
    expect(strongerEffect("DELETE_RECREATE", "WILL_WRITE")).toBe(
      "DELETE_RECREATE",
    );
    expect(strongerEffect("UNKNOWN", "READ_ONLY")).toBe("UNKNOWN");
    expect(strongerEffect("READ_ONLY", "READ_ONLY")).toBe("READ_ONLY");
  });
});

describe("normalizeFileEffects: de-duplication", () => {
  it("collapses identical entries on the same path to one", () => {
    const out = normalizeFileEffects([
      entry("/x/package.json", "WILL_WRITE", "adds the dependency"),
      entry("/x/package.json", "WILL_WRITE", "adds the dependency"),
    ]);
    expect(out).toEqual([
      {
        path: "/x/package.json",
        effect: "WILL_WRITE",
        reason: "adds the dependency",
      },
    ]);
  });

  it("keeps distinct paths separate, in first-seen order", () => {
    const out = normalizeFileEffects([
      entry("/x/a.json", "WILL_WRITE", "a"),
      entry("/x/b.json", "READ_ONLY", "b"),
      entry("/x/c", "MAY_WRITE", "c"),
    ]);
    expect(out.map((e) => e.path)).toEqual([
      "/x/a.json",
      "/x/b.json",
      "/x/c",
    ]);
  });

  it("collapses two spellings of the same path after normalization", () => {
    const out = normalizeFileEffects([
      entry("/x/pkg/../package.json", "MAY_WRITE", "may write"),
      entry("/x/package.json", "WILL_WRITE", "will write"),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]?.effect).toBe("WILL_WRITE");
  });

  it("returns [] for an empty list", () => {
    expect(normalizeFileEffects([])).toEqual([]);
  });
});

describe("normalizeFileEffects: priority (never downgrade, never promote)", () => {
  it("WILL_WRITE + MAY_WRITE stays WILL_WRITE (never downgraded)", () => {
    const out = normalizeFileEffects([
      entry("/x/package.json", "MAY_WRITE", "may update the lockfile"),
      entry("/x/package.json", "WILL_WRITE", "records the added package"),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]?.effect).toBe("WILL_WRITE");
    expect(out[0]?.reason).toBe("records the added package");
  });

  it("WILL_WRITE + READ_ONLY stays WILL_WRITE", () => {
    const out = normalizeFileEffects([
      entry("/x/package.json", "READ_ONLY", "only read"),
      entry("/x/package.json", "WILL_WRITE", "adds the dependency"),
    ]);
    expect(out[0]?.effect).toBe("WILL_WRITE");
  });

  it("DELETE_RECREATE + WILL_WRITE stays DELETE_RECREATE", () => {
    const out = normalizeFileEffects([
      entry("/x/node_modules", "WILL_WRITE", "installs the tree"),
      entry("/x/node_modules", "DELETE_RECREATE", "ci deletes and rebuilds"),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]?.effect).toBe("DELETE_RECREATE");
    expect(out[0]?.reason).toBe("ci deletes and rebuilds");
  });

  it("UNKNOWN alone is never promoted to a definite effect", () => {
    const out = normalizeFileEffects([
      entry("/x/package.json", "UNKNOWN", "target undetermined"),
    ]);
    expect(out).toEqual([
      {
        path: "/x/package.json",
        effect: "UNKNOWN",
        reason: "target undetermined",
      },
    ]);
  });

  it("UNKNOWN + READ_ONLY stays UNKNOWN (read-only is unproven)", () => {
    const out = normalizeFileEffects([
      entry("/x/package.json", "READ_ONLY", "only read"),
      entry("/x/package.json", "UNKNOWN", "cannot be proven"),
    ]);
    expect(out[0]?.effect).toBe("UNKNOWN");
    expect(out[0]?.reason).toBe("cannot be proven");
  });

  it("MAY_WRITE + READ_ONLY stays MAY_WRITE", () => {
    const out = normalizeFileEffects([
      entry("/x/pnpm-lock.yaml", "READ_ONLY", "only read"),
      entry("/x/pnpm-lock.yaml", "MAY_WRITE", "updated if the set changes"),
    ]);
    expect(out[0]?.effect).toBe("MAY_WRITE");
  });

  it("a proven MAY_WRITE survives an UNKNOWN from another source", () => {
    const out = normalizeFileEffects([
      entry("/x/uv.lock", "UNKNOWN", "cannot be proven"),
      entry("/x/uv.lock", "MAY_WRITE", "updated when out of date"),
    ]);
    expect(out[0]?.effect).toBe("MAY_WRITE");
    expect(out[0]?.reason).toBe("updated when out of date");
  });

  it("a proven WILL_WRITE survives an UNKNOWN from another source", () => {
    const out = normalizeFileEffects([
      entry("/x/pyproject.toml", "UNKNOWN", "cannot be proven"),
      entry("/x/pyproject.toml", "WILL_WRITE", "records the dependency"),
    ]);
    expect(out[0]?.effect).toBe("WILL_WRITE");
  });

  it("same winning effect from two sources joins both reasons", () => {
    const out = normalizeFileEffects([
      entry("/x/package.json", "WILL_WRITE", "adds the dependency"),
      entry("/x/package.json", "WILL_WRITE", "records the new range"),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]?.effect).toBe("WILL_WRITE");
    expect(out[0]?.reason).toBe(
      "adds the dependency; records the new range",
    );
  });

  it("losing reasons are dropped when a stronger effect wins", () => {
    const out = normalizeFileEffects([
      entry("/x/package.json", "MAY_WRITE", "may update if out of sync"),
      entry("/x/package.json", "WILL_WRITE", "records the added package"),
    ]);
    expect(out[0]?.reason).toBe("records the added package");
    expect(out[0]?.reason).not.toContain("may update");
  });

  it("drops entries with an empty path or an unknown effect value", () => {
    const out = normalizeFileEffects([
      entry("", "WILL_WRITE", "no path"),
      entry("/x/a.json", "WILL_WRITE", "kept"),
      // Deliberately malformed at runtime (not expressible in the type).
      { path: "/x/b.json", effect: "DEFINITELY" as never, reason: "bogus" },
    ]);
    expect(out).toEqual([
      { path: "/x/a.json", effect: "WILL_WRITE", reason: "kept" },
    ]);
  });
});

describe("unknownEffectsForKnownPaths", () => {
  it("adds UNKNOWN effects for known manifest/lockfile facts without one", () => {
    const added = unknownEffectsForKnownPaths(
      [
        { kind: "workspace-root", path: "/x", status: "DETERMINATE" },
        { kind: "manifest", path: "/x/package.json", status: "DETERMINATE" },
        { kind: "lockfile", path: "/x/pnpm-lock.yaml", status: "DETERMINATE" },
        { kind: "install-target", status: "UNKNOWN" },
      ],
      [],
    );
    expect(added.map((e) => [e.path, e.effect])).toEqual([
      ["/x/package.json", "UNKNOWN"],
      ["/x/pnpm-lock.yaml", "UNKNOWN"],
    ]);
    expect(added[0]?.reason).toMatch(/cannot be determined/);
  });

  it("does not duplicate an effect that already exists", () => {
    const added = unknownEffectsForKnownPaths(
      [
        { kind: "manifest", path: "/x/package.json", status: "DETERMINATE" },
      ],
      [entry("/x/package.json", "UNKNOWN", "already unknown")],
    );
    expect(added).toEqual([]);
  });

  it("ignores non-determinate path entries", () => {
    const added = unknownEffectsForKnownPaths(
      [{ kind: "manifest", status: "UNKNOWN" }],
      [],
    );
    expect(added).toEqual([]);
  });
});
