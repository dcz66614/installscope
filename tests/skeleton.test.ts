// P044-T001 skeleton smoke test. Proves the Vitest runner works; real
// suites (domain/command/discovery/resolver/report/cli/ui) are owned by
// T002 and later tasks.
import { describe, expect, it } from "vitest";

describe("skeleton", () => {
  it("test runner executes", () => {
    expect(1 + 1).toBe(2);
  });
});
