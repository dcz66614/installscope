// P044-T002: schema tests for the frozen domain contracts.
// Proves: a valid report validates; an invalid report is rejected; an
// UNKNOWN report validates without a fake targetPath; sensitive fields
// (and invented "confidence"/score fields) are rejected, not stripped.
import { describe, expect, it } from "vitest";
import {
  isInstallScopeInput,
  isInstallScopeReport,
  validateInstallScopeInput,
  validateInstallScopeReport,
} from "../../src/domain/schema.js";
import {
  ANALYZER_VERSION,
  INPUT_SCHEMA_VERSION,
  REPORT_SCHEMA_VERSION,
  type InstallScopeInputV1,
  type InstallScopeReportV1,
} from "../../src/domain/types.js";

function validInput(overrides: Partial<InstallScopeInputV1> = {}): unknown {
  return {
    schemaVersion: INPUT_SCHEMA_VERSION,
    cwd: "/work/repo/packages/api",
    command: "pnpm add zod",
    shellDialect: "posix-simple",
    platform: "linux",
    managerVersion: "10.0.0",
    environment: {},
    ...overrides,
  };
}

function validReport(
  overrides: Partial<InstallScopeReportV1> = {},
): unknown {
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
        kind: "install-tree",
        path: "/work/repo/node_modules/.pnpm",
        status: "DETERMINATE",
      },
    ],
    fileEffects: [
      {
        path: "/work/repo/packages/api/package.json",
        effect: "WILL_WRITE",
        reason: "pnpm add writes the member manifest",
      },
      {
        path: "/work/repo/pnpm-lock.yaml",
        effect: "MAY_WRITE",
        reason: "shared workspace lockfile may be updated",
      },
    ],
    reasons: [
      {
        ruleId: "pnpm.workspace-member-add",
        message: "cwd is a workspace member; pnpm shared lockfile enabled",
        evidencePaths: ["/work/repo/pnpm-workspace.yaml"],
      },
    ],
    unknownReasons: [],
    assumptions: [],
    analyzerVersion: ANALYZER_VERSION,
    ...overrides,
  };
}

function validUnknownReport(
  overrides: Partial<InstallScopeReportV1> = {},
): unknown {
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    verdict: "UNKNOWN",
    manager: "pnpm",
    action: "add dependency",
    cwd: "/work/repo",
    targetKind: "UNKNOWN",
    paths: [],
    fileEffects: [],
    reasons: [],
    unknownReasons: ["compound shell command is outside the supported grammar"],
    assumptions: [],
    analyzerVersion: ANALYZER_VERSION,
    ...overrides,
  };
}

describe("validateInstallScopeReport", () => {
  it("accepts a valid DETERMINATE report", () => {
    const result = validateInstallScopeReport(validReport());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.verdict).toBe("DETERMINATE");
      expect(result.value.targetKind).toBe("WORKSPACE");
    }
  });

  it("accepts a DETERMINATE report with targetKind LOCKFILE", () => {
    // R03 (T012 review P2-1): `uv lock` targets the lockfile itself;
    // LOCKFILE is a valid determinate kind under the UNKNOWN /
    // DETERMINATE hard rules (targetPath present, kind not UNKNOWN).
    const result = validateInstallScopeReport(
      validReport({
        manager: "uv",
        action: "update lockfile",
        targetKind: "LOCKFILE",
        targetPath: "/work/pyproj/uv.lock",
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.targetKind).toBe("LOCKFILE");
    }
  });

  it("rejects an unknown targetKind value", () => {
    const result = validateInstallScopeReport(
      validReport({ targetKind: "LOCKFILE2" as never }),
    );
    expect(result.ok).toBe(false);
  });

  it("accepts a valid UNKNOWN report without a targetPath", () => {
    const result = validateInstallScopeReport(validUnknownReport());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.verdict).toBe("UNKNOWN");
      expect(result.value.targetPath).toBeUndefined();
      expect(result.value.unknownReasons).toHaveLength(1);
    }
  });

  it("accepts UNKNOWN verdict with a known targetKind but no targetPath", () => {
    // Kind may be known while the exact path is unproven; the verdict is
    // what must stay UNKNOWN.
    const result = validateInstallScopeReport(
      validUnknownReport({ targetKind: "WORKSPACE" }),
    );
    expect(result.ok).toBe(true);
  });

  it("rejects a wrong schemaVersion", () => {
    const result = validateInstallScopeReport(
      validReport({ schemaVersion: "installscope.report/v2" as never }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("schemaVersion");
    }
  });

  it("rejects an unknown verdict value", () => {
    const result = validateInstallScopeReport(
      validReport({ verdict: "MAYBE" as never }),
    );
    expect(result.ok).toBe(false);
  });

  it("rejects an UNKNOWN report that carries a targetPath", () => {
    const result = validateInstallScopeReport(
      validUnknownReport({ targetPath: "/work/repo/node_modules/.pnpm" }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("targetPath");
    }
  });

  it("rejects an UNKNOWN report with no unknownReasons", () => {
    const result = validateInstallScopeReport(
      validUnknownReport({ unknownReasons: [] }),
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a DETERMINATE report without a targetPath", () => {
    const { targetPath: _dropped, ...withoutPath } = validReport() as Record<
      string,
      unknown
    >;
    void _dropped;
    const result = validateInstallScopeReport(withoutPath);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("targetPath");
    }
  });

  it("rejects a DETERMINATE report with targetKind UNKNOWN", () => {
    const result = validateInstallScopeReport(
      validReport({ targetKind: "UNKNOWN" }),
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a DETERMINATE report with non-empty unknownReasons", () => {
    const result = validateInstallScopeReport(
      validReport({ unknownReasons: ["stale reason"] }),
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a report with an unknown top-level field", () => {
    const result = validateInstallScopeReport({
      ...(validReport() as Record<string, unknown>),
      extraField: "smuggled",
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a report carrying an environment snapshot", () => {
    const result = validateInstallScopeReport({
      ...(validReport() as Record<string, unknown>),
      environment: { PATH: "/usr/bin", HOME: "/home/user" },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("environment");
    }
  });

  it("rejects a report carrying an auth token at the top level", () => {
    const result = validateInstallScopeReport({
      ...(validReport() as Record<string, unknown>),
      npmAuthToken: "secret-value",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("npmAuthToken");
    }
  });

  it("rejects a report carrying a password nested inside a reason", () => {
    const report = validReport() as Record<string, unknown>;
    const result = validateInstallScopeReport({
      ...report,
      reasons: [
        {
          ruleId: "x",
          message: "leaked",
          evidencePaths: [],
          password: "hunter2",
        },
      ],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("password");
    }
  });

  it("rejects a report with an invented confidence field", () => {
    const result = validateInstallScopeReport({
      ...(validReport() as Record<string, unknown>),
      confidence: 0.97,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("confidence");
    }
  });

  it("rejects a report with an invented score field nested in a path entry", () => {
    const result = validateInstallScopeReport(
      validReport({
        paths: [
          {
            kind: "install-tree",
            path: "/work/repo/node_modules/.pnpm",
            status: "DETERMINATE",
            score: 0.5,
          } as never,
        ],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("score");
    }
  });

  it("rejects a bad fileEffect value", () => {
    const result = validateInstallScopeReport(
      validReport({
        fileEffects: [
          {
            path: "/work/repo/package.json",
            effect: "WILL_MAYBE_WRITE" as never,
            reason: "bad enum",
          },
        ],
      }),
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a bad paths status value", () => {
    const result = validateInstallScopeReport(
      validReport({
        paths: [{ kind: "x", status: "MAYBE" as never }],
      }),
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a non-object report", () => {
    expect(validateInstallScopeReport("not a report").ok).toBe(false);
    expect(validateInstallScopeReport(null).ok).toBe(false);
    expect(validateInstallScopeReport([]).ok).toBe(false);
  });

  it("isInstallScopeReport agrees with the validator", () => {
    expect(isInstallScopeReport(validReport())).toBe(true);
    expect(isInstallScopeReport(validUnknownReport())).toBe(true);
    expect(isInstallScopeReport(validReport({ verdict: "MAYBE" as never }))).toBe(
      false,
    );
  });
});

describe("validateInstallScopeInput", () => {
  it("accepts a valid input", () => {
    const result = validateInstallScopeInput(validInput());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.command).toBe("pnpm add zod");
    }
  });

  it("accepts whitelisted environment keys", () => {
    const result = validateInstallScopeInput(
      validInput({
        environment: {
          VIRTUAL_ENV: "/work/pyproj/.venv",
          UV_TOOL_DIR: "/work/home/.local/share/uv/tools",
          NPM_CONFIG_PREFIX: "/work/npm-global",
          HOME: "/work/home",
        },
      }),
    );
    expect(result.ok).toBe(true);
  });

  it("rejects PATH in the environment map", () => {
    const result = validateInstallScopeInput(
      validInput({ environment: { PATH: "/usr/bin:/bin" } }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("PATH");
    }
  });

  it("rejects a token key in the environment map", () => {
    const result = validateInstallScopeInput(
      validInput({ environment: { NPM_TOKEN: "secret" } }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("NPM_TOKEN");
    }
  });

  it("rejects a non-whitelisted environment key", () => {
    const result = validateInstallScopeInput(
      validInput({ environment: { MY_CUSTOM_VAR: "x" } }),
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a non-string environment value", () => {
    const result = validateInstallScopeInput(
      validInput({ environment: { HOME: 42 as never } }),
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a wrong input schemaVersion", () => {
    const result = validateInstallScopeInput(
      validInput({ schemaVersion: "installscope.input/v2" as never }),
    );
    expect(result.ok).toBe(false);
  });

  it("rejects an unknown shellDialect", () => {
    const result = validateInstallScopeInput(
      validInput({ shellDialect: "bash-full" as never }),
    );
    expect(result.ok).toBe(false);
  });

  it("rejects an empty command", () => {
    const result = validateInstallScopeInput(validInput({ command: "" }));
    expect(result.ok).toBe(false);
  });

  it("rejects a non-semver managerVersion", () => {
    // R03 (T012 review P2-2): a version that is not a plausible version
    // string must fail validation, never be silently accepted.
    const result = validateInstallScopeInput(validInput({ managerVersion: "banana" }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("managerVersion");
    }
  });

  it("rejects a partial managerVersion (not X.Y.Z)", () => {
    const result = validateInstallScopeInput(validInput({ managerVersion: "1.0" }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("managerVersion");
    }
  });

  it("accepts a well-formed but unlisted managerVersion (accepted-but-ignored)", () => {
    // R03 (T012 review P2-2): "99.99.99" is well-formed, so it passes
    // validation; the frozen spec pins no version profiles, so no
    // resolver varies any path by version — it is accepted and ignored,
    // documented as a spec limitation in docs/API_CONTRACT.md §1.
    const result = validateInstallScopeInput(
      validInput({ managerVersion: "99.99.99" }),
    );
    expect(result.ok).toBe(true);
  });

  it("accepts a semver prerelease managerVersion", () => {
    expect(
      validateInstallScopeInput(validInput({ managerVersion: "1.2.3-rc.1" })).ok,
    ).toBe(true);
  });

  it("rejects a missing environment map", () => {
    const input = validInput() as Record<string, unknown>;
    delete input.environment;
    expect(validateInstallScopeInput(input).ok).toBe(false);
  });

  it("isInstallScopeInput agrees with the validator", () => {
    expect(isInstallScopeInput(validInput())).toBe(true);
    expect(isInstallScopeInput(validInput({ command: "" }))).toBe(false);
  });
});
