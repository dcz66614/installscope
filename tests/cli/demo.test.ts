// P044-T009: demo smoke tests (src/cli/demo.ts).
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { DEMO_CASES, runDemo } from "../../src/cli/demo.js";
import { captureIo } from "./helpers.js";

function leftoverDemoDirs(): string[] {
  return readdirSync(tmpdir())
    .filter((entry) => entry.startsWith("installscope-demo-"))
    .sort();
}

describe("installscope demo", () => {
  it("declares six cases mirroring fixtures C001–C006", () => {
    expect(DEMO_CASES.map((c) => c.fixtureId)).toEqual([
      "C001",
      "C002",
      "C003",
      "C005",
      "C004",
      "C006",
    ]);
    expect(new Set(DEMO_CASES.map((c) => c.layoutFile)).size).toBe(3);
  });

  it("exits 0, prints every case, and cleans up its temp dirs", () => {
    const before = leftoverDemoDirs();
    const { io, stdout } = captureIo();
    expect(runDemo(io)).toBe(0);
    const out = stdout.join("");
    for (const fixtureId of ["C001", "C002", "C003", "C005", "C004", "C006"]) {
      expect(out).toContain(`[${fixtureId}]`);
    }
    expect(out).toContain("pnpm add zod");
    expect(out).toContain("npm install -g @google/gemini-cli");
    expect(out).toContain("uv add ruff");
    expect(out).toContain("uv tool install ruff");
    expect(out).toContain("VERDICT: DETERMINATE");
    expect(out).toContain("VERDICT: UNKNOWN");
    expect(out).toContain("6/6 cases ran (4 DETERMINATE, 2 UNKNOWN)");
    expect(out).toContain("nothing is installed or executed");
    // P044-FIX-R1: runDemo cleans up its own dirs in a finally, but
    // tests/cli/bin.test.ts runs the real-binary `demo` in a
    // parallel worker, which creates `installscope-demo-*` dirs in
    // the same shared tmpdir while it runs. Poll briefly so a
    // concurrent run finishing (and cleaning up) does not look like
    // a leak from this run; a dir that survives the wait is a real
    // leak and still fails the test.
    const deadline = Date.now() + 5000;
    let after = leftoverDemoDirs();
    while (
      JSON.stringify(after) !== JSON.stringify(before) &&
      Date.now() < deadline
    ) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      after = leftoverDemoDirs();
    }
    expect(after).toEqual(before);
  });
});
