// P044-T011: full-corpus fixture tests.
//
// tests/domain/fixtures.test.ts imports the six T002 example fixtures
// explicitly, so new fixtures are NOT validated by the unit suite unless
// they are listed there. This test reads every fixture file from disk and
// validates the whole 45-layout / 137-command corpus, the 93/44 split,
// the npm 32 / pnpm 31 / uv 30 manager split, and the S0 pilot subset
// (15 supported + 5 ambiguous over 12 layouts).
//
// These are structural checks only: whether the implementation agrees
// with the golden truth is measured by scripts/verify-fixtures.mjs
// (`npm run verify:fixtures`), not here.
//
// P044-T012 FIX-R01/R02 counts (was 40 / 100 / 80 / 20, npm 30 / pnpm 25 /
// uv 25): R02 added C101 (uv sync from a workspace member, 1 DETERMINATE);
// P1-1 added L41–L45 + C102–C105 + C109 (4 UNKNOWN + 1 DETERMINATE; the
// pnpm virtual-store-dir case was C101 in R01 and was renumbered C109 on
// merge because R02 already owned C101); P2-3 added C106–C108 on L32/L36
// (3 UNKNOWN).
//
// P044-FIX-R1 added C110–C119 (119 commands, 88/31, npm 30 / pnpm 28 /
// uv 30). P044-FIX-R2 added C120–C126 (126 commands, 92/34, npm 32 /
// pnpm 30 / uv 30): C120–C121 pnpm global store root (v11 / v9, XDG),
// C122–C123 npm 6 standalone / npm 7 workspace hoisting, C124–C126 npm
// workspace version fail-closed (missing / --workspace on npm 6 /
// unsupported); C114–C115 retargeted to the v11 store root.
// P044-FIX-R3 added C127–C128 (128 commands, 93/35, npm 32 / pnpm 31 /
// uv 30): C127 pnpm 10 global store root (XDG), C128 npm --prefix member
// missing version; C051–C054/C058/C121 retargeted to the global/5 store
// root; C124/C126 retain the member manifest WILL_WRITE under UNKNOWN.
// P044-FIX-R4 added C129–C137 (137 commands, 93/44): C129–C134 npm ci /
// update / bare install in a workspace member (missing + unsupported
// version) and C135–C137 the same three commands via --prefix — all
// UNKNOWN with the member manifest retained as READ_ONLY, not
// WILL_WRITE (the retained effect is decided by the command).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  validateCommandFixture,
  validateLayoutFixture,
} from "../fixtures/schema/fixture.js";

const FIXTURES = fileURLToPath(new URL("../fixtures", import.meta.url));

function readJsonDir<T>(subdir: string): T[] {
  const dir = join(FIXTURES, subdir);
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")) as T);
}

type LayoutFixture = { layoutId: string };
type CommandFixture = {
  fixtureId: string;
  layoutId: string;
  input: { command: string };
  expected: { verdict: string };
};

const layouts = readJsonDir<LayoutFixture>("layouts");
const commands = readJsonDir<CommandFixture>("commands");
const pilot = JSON.parse(
  readFileSync(join(FIXTURES, "golden", "pilot.json"), "utf8"),
) as { supported: string[]; ambiguous: string[]; layouts: string[] };

function managerOf(command: string): string {
  return command.trim().split(/\s+/)[0];
}

describe("golden corpus counts", () => {
  it("has 45 layouts and 137 commands", () => {
    expect(layouts).toHaveLength(45);
    expect(commands).toHaveLength(137);
  });

  it("has 93 supported (DETERMINATE) and 44 ambiguous (UNKNOWN) commands", () => {
    const supported = commands.filter((c) => c.expected.verdict === "DETERMINATE");
    const ambiguous = commands.filter((c) => c.expected.verdict === "UNKNOWN");
    expect(supported).toHaveLength(93);
    expect(ambiguous).toHaveLength(44);
  });

  it("splits the 93 supported commands npm 32 / pnpm 31 / uv 30", () => {
    const supported = commands.filter((c) => c.expected.verdict === "DETERMINATE");
    const byManager = new Map<string, number>();
    for (const c of supported) {
      const m = managerOf(c.input.command);
      byManager.set(m, (byManager.get(m) ?? 0) + 1);
    }
    expect(byManager.get("npm")).toBe(32);
    expect(byManager.get("pnpm")).toBe(31);
    expect(byManager.get("uv")).toBe(30);
  });

  it("has unique fixture ids and layout ids", () => {
    expect(new Set(commands.map((c) => c.fixtureId)).size).toBe(commands.length);
    expect(new Set(layouts.map((l) => l.layoutId)).size).toBe(layouts.length);
  });

  it("every command references an existing layout", () => {
    const layoutIds = new Set(layouts.map((l) => l.layoutId));
    for (const c of commands) {
      expect(layoutIds.has(c.layoutId), `${c.fixtureId} -> ${c.layoutId}`).toBe(true);
    }
  });

  it("every layout is referenced by at least one command (converse; P2-3)", () => {
    // P044-T012 review P2-3: L32 + L36 existed with zero command
    // fixtures, and only the one-directional check above existed, so
    // the gap slipped through. This converse assertion fails the
    // suite the moment a layout is added without a command.
    const referenced = new Set(commands.map((c) => c.layoutId));
    const unreferenced = layouts
      .map((l) => l.layoutId)
      .filter((id) => !referenced.has(id));
    expect(unreferenced, `layouts with no command fixture: ${unreferenced.join(", ")}`).toEqual([]);
  });
});

describe("golden corpus fixtures validate", () => {
  it.each(layouts.map((l) => [l.layoutId, l]))(
    "layout %s validates",
    (_layoutId, fixture) => {
      const result = validateLayoutFixture(fixture);
      expect(result.ok, result.ok ? "" : result.errors.join("; ")).toBe(true);
    },
  );

  it.each(commands.map((c) => [c.fixtureId, c]))(
    "command fixture %s validates",
    (_fixtureId, fixture) => {
      const result = validateCommandFixture(fixture);
      expect(result.ok, result.ok ? "" : result.errors.join("; ")).toBe(true);
    },
  );
});

describe("S0 pilot subset (PROJECT_BOOK §13.2)", () => {
  const byId = new Map(commands.map((c) => [c.fixtureId, c]));

  it("is 15 supported + 5 ambiguous over 12 layouts", () => {
    expect(pilot.supported).toHaveLength(15);
    expect(pilot.ambiguous).toHaveLength(5);
    expect(pilot.layouts).toHaveLength(12);
  });

  it("pilot supported ids are DETERMINATE and pilot ambiguous ids are UNKNOWN", () => {
    for (const id of pilot.supported) {
      expect(byId.get(id)?.expected.verdict, id).toBe("DETERMINATE");
    }
    for (const id of pilot.ambiguous) {
      expect(byId.get(id)?.expected.verdict, id).toBe("UNKNOWN");
    }
  });

  it("pilot commands cover exactly the 12 pilot layouts", () => {
    const covered = new Set(
      [...pilot.supported, ...pilot.ambiguous].map((id) => byId.get(id)?.layoutId),
    );
    expect([...covered].sort()).toEqual([...pilot.layouts].sort());
  });
});
