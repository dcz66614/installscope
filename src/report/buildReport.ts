// P044-T008: report builder — the single entry point that turns an
// InstallScopeInputV1 into a validated InstallScopeReportV1
// (PROJECT_BOOK.md §11.2; IMPLEMENTATION_PLAN.md §5 "P044-T008").
//
// Pipeline (pure, read-only, deterministic):
//   1. validate the input with the frozen validator;
//   2. parse the command with the frozen T003 parser;
//   3. run Node workspace discovery (T004) and dispatch to the right
//      manager resolver (T005 npm / T006 pnpm / T007 uv);
//   4. unify the resolver's file effects (./effects.ts) and enforce
//      the hard report rules (§11.2 + task brief);
//   5. validate the finished report with validateInstallScopeReport
//      before returning it.
//
// Hard rules enforced here, whatever a resolver returned:
// - An UNKNOWN report NEVER carries a targetPath that looks
//   determinate: targetPath is dropped, targetKind is forced to
//   "UNKNOWN", unknownReasons is non-empty, and any "target" /
//   "install-target" entry in `paths` is stripped of its path and
//   marked UNKNOWN. Known facts (workspace-root, package-root,
//   manifest, lockfile, ...) MAY stay in `paths` on an UNKNOWN
//   report — the verdict stays UNKNOWN.
// - A DETERMINATE report MUST have targetPath + a non-"UNKNOWN"
//   targetKind + non-empty reasons + empty unknownReasons. Any
//   violation is an internal inconsistency: the report is downgraded
//   to a well-formed UNKNOWN report (never thrown, never patched
//   into a fake determinate path).
// - A report that still fails schema validation after normalization
//   is replaced by a salvaged UNKNOWN fallback; if even that cannot
//   be built, a minimal hardcoded UNKNOWN report is returned.
//
// This module never throws for any input, never spawns a subprocess,
// never touches the network, never writes a file, and never reads a
// file outside the discovery snapshot: all filesystem reads happen
// inside the frozen discovery / resolver APIs it calls. It does NOT
// modify any manager resolver's internal rules.

import { parseCommand } from "../command/index.js";
import { discoverNodeWorkspace } from "../discovery/index.js";
import {
  ANALYZER_VERSION,
  REPORT_SCHEMA_VERSION,
  type InstallScopeInputV1,
  type InstallScopeReportV1,
  type Manager,
  type ReasonEntry,
  type ReportPath,
  type Verdict,
} from "../domain/types.js";
import {
  validateInstallScopeInput,
  validateInstallScopeReport,
} from "../domain/schema.js";
import { resolveNpm } from "../resolver/npmResolver.js";
import { resolvePnpm } from "../resolver/pnpmResolver.js";
import { resolveUv, uvResolutionToReport } from "../resolver/uvResolver.js";
import {
  normalizeFileEffects,
  unknownEffectsForKnownPaths,
} from "../resolver/effects.js";

// ---------------------------------------------------------------------------
// Small builders (all produce schema-valid UNKNOWN reports by
// construction; see the tests in tests/report/buildReport.test.ts).
// ---------------------------------------------------------------------------

function unknownTargetPath(): ReportPath {
  return { kind: "install-target", status: "UNKNOWN" };
}

function reason(
  ruleId: string,
  message: string,
  evidencePaths: string[] = [],
): ReasonEntry {
  return { ruleId, message, evidencePaths };
}

/** Minimal well-formed UNKNOWN report. Used as the last-resort
 *  fallback: it carries no optional fields and no resolver-derived
 *  content, so it validates by construction. */
function minimalUnknownReport(
  manager: Manager,
  action: string,
  cwd: string,
  unknownReasons: string[],
  reasons: ReasonEntry[],
): InstallScopeReportV1 {
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    verdict: "UNKNOWN",
    manager,
    action,
    cwd,
    targetKind: "UNKNOWN",
    paths: [unknownTargetPath()],
    fileEffects: [],
    reasons,
    unknownReasons:
      unknownReasons.length > 0
        ? unknownReasons
        : ["the install target could not be determined"],
    assumptions: [],
    analyzerVersion: ANALYZER_VERSION,
  };
}

/** Salvage a usable cwd from an arbitrary (possibly malformed) input
 *  value: the input's own cwd when it is a non-empty string, else the
 *  analyzer process cwd. The cwd is where the analysis was run, never
 *  a guessed install target. */
function salvageCwd(input: unknown): string {
  if (
    typeof input === "object" &&
    input !== null &&
    "cwd" in input &&
    typeof (input as Record<string, unknown>).cwd === "string" &&
    ((input as Record<string, unknown>).cwd as string).length > 0
  ) {
    return (input as Record<string, unknown>).cwd as string;
  }
  return process.cwd();
}

function salvageManager(input: unknown): Manager {
  if (
    typeof input === "object" &&
    input !== null &&
    "manager" in input &&
    typeof (input as Record<string, unknown>).manager === "string" &&
    ["npm", "pnpm", "uv", "unknown"].includes(
      (input as Record<string, unknown>).manager as string,
    )
  ) {
    return (input as Record<string, unknown>).manager as Manager;
  }
  return "unknown";
}

// ---------------------------------------------------------------------------
// Normalization: enforce the hard UNKNOWN / DETERMINATE rules on a
// resolver-produced report. Returns a report that (barring a bug in
// the frozen validator itself) passes validateInstallScopeReport.
// ---------------------------------------------------------------------------

/** On an UNKNOWN report, a "target" / "install-target" path entry
 *  must not look determinate: strip its path and mark it UNKNOWN. */
function stripDeterminateTargetPaths(
  paths: ReportPath[],
): ReportPath[] {
  return paths.map((entry) => {
    if (entry.kind === "target" || entry.kind === "install-target") {
      return { kind: entry.kind, status: "UNKNOWN" as Verdict };
    }
    return entry;
  });
}

function normalizeReport(
  report: InstallScopeReportV1,
): InstallScopeReportV1 {
  // File effects first: de-duplicate / merge, then (UNKNOWN only)
  // add UNKNOWN effects for known manifest/lockfile facts.
  let fileEffects = normalizeFileEffects(report.fileEffects);
  if (report.verdict === "UNKNOWN") {
    const added = unknownEffectsForKnownPaths(report.paths, fileEffects);
    if (added.length > 0) {
      fileEffects = normalizeFileEffects([...fileEffects, ...added]);
    }
  }

  if (report.verdict === "UNKNOWN") {
    const unknownReasons = [...report.unknownReasons];
    const reasons = [...report.reasons];
    let targetKind = report.targetKind;
    if (report.targetPath !== undefined) {
      reasons.push(
        reason(
          "report.unknown-target-removed",
          "internal inconsistency: an UNKNOWN report carried a targetPath, so the path was removed rather than presented as determinate",
        ),
      );
      unknownReasons.push(
        "the resolver returned an UNKNOWN verdict with a target path; the path was discarded and no determinate target is claimed",
      );
    }
    if (targetKind !== "UNKNOWN") {
      reasons.push(
        reason(
          "report.unknown-target-kind-forced",
          "internal inconsistency: an UNKNOWN report carried a determinate targetKind, so it was reset to UNKNOWN",
        ),
      );
      targetKind = "UNKNOWN";
    }
    if (unknownReasons.length === 0) {
      unknownReasons.push(
        "the install target could not be determined (no reason was recorded)",
      );
    }
    const normalized: InstallScopeReportV1 = {
      ...report,
      targetKind,
      paths: stripDeterminateTargetPaths(report.paths),
      fileEffects,
      reasons,
      unknownReasons,
    };
    delete normalized.targetPath;
    return normalized;
  }

  // DETERMINATE: every hard requirement must hold, or the report is
  // downgraded to UNKNOWN (never patched into a fake determinate
  // path, never thrown).
  const problems: string[] = [];
  if (report.targetPath === undefined || report.targetPath.length === 0) {
    problems.push("no targetPath was proven");
  }
  if (report.targetKind === "UNKNOWN") {
    problems.push('targetKind is "UNKNOWN"');
  }
  if (report.reasons.length === 0) {
    problems.push("no derivation reasons were recorded");
  }
  if (report.unknownReasons.length > 0) {
    problems.push("unknownReasons is non-empty on a determinate result");
  }
  if (problems.length === 0) {
    return { ...report, fileEffects };
  }
  const message =
    `internal inconsistency: a DETERMINATE result could not be trusted (${problems.join("; ")}); ` +
    "the report was downgraded to UNKNOWN rather than presenting an unproven target";
  const downgraded: InstallScopeReportV1 = {
    ...report,
    verdict: "UNKNOWN",
    targetKind: "UNKNOWN",
    paths: stripDeterminateTargetPaths(report.paths),
    fileEffects,
    reasons: [
      ...report.reasons,
      reason("report.inconsistent-determinate", message),
    ],
    unknownReasons: [...report.unknownReasons, message],
  };
  // The downgrade must not keep the unproven target path.
  delete downgraded.targetPath;
  return downgraded;
}

// ---------------------------------------------------------------------------
// Validation-failure fallback: salvage every well-formed piece of the
// normalized report into an UNKNOWN report, and validate that too.
// ---------------------------------------------------------------------------

const VALID_VERDICTS: readonly string[] = ["DETERMINATE", "UNKNOWN"];
const VALID_EFFECTS: readonly string[] = [
  "WILL_WRITE",
  "MAY_WRITE",
  "READ_ONLY",
  "DELETE_RECREATE",
  "UNKNOWN",
];

function salvageFallback(
  report: InstallScopeReportV1,
  validationErrors: string[],
): InstallScopeReportV1 {
  const manager = salvageManager(report);
  const action =
    typeof report.action === "string" && report.action.length > 0
      ? report.action
      : "parse";
  const cwd =
    typeof report.cwd === "string" && report.cwd.length > 0
      ? report.cwd
      : process.cwd();
  const message =
    "internal inconsistency: the assembled report failed schema validation " +
    `(${validationErrors.join("; ")}); no determinate target is claimed`;
  const paths: ReportPath[] = [];
  if (Array.isArray(report.paths)) {
    for (const entry of report.paths) {
      if (
        typeof entry !== "object" ||
        entry === null ||
        typeof entry.kind !== "string" ||
        entry.kind.length === 0 ||
        !VALID_VERDICTS.includes(entry.status)
      ) {
        continue;
      }
      if (entry.kind === "target" || entry.kind === "install-target") {
        paths.push({ kind: entry.kind, status: "UNKNOWN" });
      } else if (
        entry.path === undefined ||
        (typeof entry.path === "string" && entry.path.length > 0)
      ) {
        paths.push(
          entry.path !== undefined
            ? { kind: entry.kind, path: entry.path, status: entry.status }
            : { kind: entry.kind, status: entry.status },
        );
      }
    }
  }
  if (!paths.some((p) => p.kind === "install-target")) {
    paths.push(unknownTargetPath());
  }
  const fileEffects = Array.isArray(report.fileEffects)
    ? normalizeFileEffects(
        report.fileEffects.filter(
          (e) =>
            typeof e === "object" &&
            e !== null &&
            typeof e.path === "string" &&
            e.path.length > 0 &&
            VALID_EFFECTS.includes(e.effect) &&
            typeof e.reason === "string" &&
            e.reason.length > 0,
        ),
      )
    : [];
  const unknownReasons = [
    message,
    ...(Array.isArray(report.unknownReasons)
      ? report.unknownReasons.filter(
          (r) => typeof r === "string" && r.length > 0,
        )
      : []),
  ];
  const fallback: InstallScopeReportV1 = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    verdict: "UNKNOWN",
    manager,
    action,
    cwd,
    targetKind: "UNKNOWN",
    paths,
    fileEffects,
    reasons: [reason("report.validation-failed", message)],
    unknownReasons,
    assumptions: [],
    analyzerVersion: ANALYZER_VERSION,
  };
  // The fallback is built only from validated pieces, so it should
  // pass; if it somehow does not, the minimal report is the floor.
  return validateInstallScopeReport(fallback).ok
    ? fallback
    : minimalUnknownReport(manager, action, cwd, [message], [
        reason("report.validation-failed", message),
      ]);
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Build the InstallScope report for one input.
 *
 * Never throws: every failure mode — invalid input, unparseable
 * command, unresolvable target, resolver inconsistency, schema
 * validation failure, unexpected internal error — degrades to a
 * well-formed UNKNOWN report (validated before return).
 */
export function buildReport(
  input: InstallScopeInputV1,
): InstallScopeReportV1 {
  try {
    return buildReportInner(input);
  } catch (error) {
    const message =
      "internal error while building the report; no install target could be determined" +
      (error instanceof Error && error.message.length > 0
        ? `: ${error.message}`
        : "");
    return minimalUnknownReport("unknown", "analyze", salvageCwd(input), [message], [
      reason("report.internal-error", message),
    ]);
  }
}

function buildReportInner(input: InstallScopeInputV1): InstallScopeReportV1 {
  // 1. Input validation (frozen T002 validator). An invalid input is
  //    an UNKNOWN report, not an exception.
  const validatedInput = validateInstallScopeInput(input);
  if (!validatedInput.ok) {
    const detail = validatedInput.errors.join("; ");
    const message = `the input could not be validated (${detail}); no install target could be determined`;
    return minimalUnknownReport("unknown", "analyze", salvageCwd(input), [message], [
      reason("report.invalid-input", message),
    ]);
  }
  const valid = validatedInput.value;

  // 2. Command parsing (frozen T003 parser). A parse failure is an
  //    UNKNOWN report carrying the parser's rule and reason.
  const parsed = parseCommand(valid);
  if (!parsed.ok) {
    return minimalUnknownReport(
      parsed.manager ?? "unknown",
      "parse",
      valid.cwd,
      [parsed.reason],
      [reason(parsed.ruleId, parsed.reason)],
    );
  }
  const ast = parsed.ast;
  const platform = valid.platform;
  const environment = valid.environment;

  // 3. Dispatch to the manager resolver. Discovery runs through the
  //    frozen T004 APIs; the resolvers run no subprocess and read no
  //    file outside the discovery snapshot.
  let report: InstallScopeReportV1;
  if (ast.manager === "npm") {
    const discovery = discoverNodeWorkspace(valid.cwd, { platform });
    report = resolveNpm({
      ast,
      discovery,
      environment,
      platform,
      cwd: valid.cwd,
      explicitConfigFiles: valid.explicitConfigFiles,
      managerVersion: valid.managerVersion,
    });
  } else if (ast.manager === "pnpm") {
    const discovery = discoverNodeWorkspace(valid.cwd, { platform });
    report = resolvePnpm({
      ast,
      discovery,
      environment,
      platform,
      managerVersion: valid.managerVersion,
      explicitConfigFiles: valid.explicitConfigFiles,
    });
  } else {
    const resolution = resolveUv(ast, {
      cwd: valid.cwd,
      platform,
      environment,
      managerVersion: valid.managerVersion,
    });
    report = uvResolutionToReport(resolution, {
      cwd: valid.cwd,
      platform,
      environment,
    });
  }

  // 4. Normalize (hard UNKNOWN / DETERMINATE rules + effect merge).
  const normalized = normalizeReport(report);

  // 5. Validate the finished report before returning it.
  const validatedReport = validateInstallScopeReport(normalized);
  if (validatedReport.ok) {
    return validatedReport.value;
  }
  return salvageFallback(normalized, validatedReport.errors);
}

// ---------------------------------------------------------------------------
// Test-only exports (no behavior change): the defensive branches in
// normalizeReport / salvageFallback are reachable only via an
// inconsistent resolver output, which the frozen resolvers never
// produce; tests construct such outputs directly through these.
// ---------------------------------------------------------------------------

export const __test__ = {
  normalizeReport,
  salvageFallback,
  minimalUnknownReport,
};
