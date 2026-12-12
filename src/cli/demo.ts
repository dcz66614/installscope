// P044-T009: `installscope demo` — run the analysis over the built-in
// synthetic layouts from tests/fixtures and print a text summary
// (PROJECT_BOOK.md §11.3, §12.1).
//
// Each demo case names a layout fixture file (validated with the frozen
// fixture validator before use) plus the command to explain. The layout
// is materialized into a fresh temp directory, analyzed with buildReport
// (the same entry point as `analyze`), and the temp directory is removed
// afterwards — the demo never touches a real repository and never writes
// anywhere except its own temp dirs. UNKNOWN results are expected for
// the deliberately unsupported cases (C003, C006) and do not fail the
// demo; only a fixture that cannot be read/validated, or a report that
// fails schema validation, exits non-zero.

import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateLayoutFixture } from "../../tests/fixtures/schema/fixture.js";
import { validateInstallScopeReport } from "../domain/schema.js";
import type { Platform, ShellDialect } from "../domain/types.js";
import { buildReport } from "../report/buildReport.js";
import { CliError, type CliIo } from "./errors.js";

/** One demo case: a layout fixture + the command to explain in it. */
export interface DemoCase {
  /** Fixture id of the command case this mirrors (C001–C006). */
  fixtureId: string;
  /** Layout fixture file under tests/fixtures/layouts/. */
  layoutFile: string;
  /** cwd inside the materialized layout ("" = layout root). */
  cwdRel: string;
  command: string;
  managerVersion?: string;
  shellDialect?: ShellDialect;
  /** Environment snapshot, as a function of the temp layout root. */
  environment?: (layoutRoot: string) => Record<string, string>;
}

/**
 * The demo corpus: the six command fixtures shipped with the frozen
 * fixture contract (tests/fixtures/commands/C001–C006), re-run against
 * their layouts with temp-dir paths. Four cases resolve DETERMINATE;
 * two (compound shell, pnpm Python integration) are unsupported by
 * design and resolve UNKNOWN.
 */
export const DEMO_CASES: readonly DemoCase[] = [
  {
    fixtureId: "C001",
    layoutFile: "L17-pnpm-workspace.json",
    cwdRel: "packages/api",
    command: "pnpm add zod",
    managerVersion: "10.0.0",
  },
  {
    fixtureId: "C002",
    layoutFile: "L17-pnpm-workspace.json",
    cwdRel: "packages/api",
    command: "npm install -g @google/gemini-cli",
    managerVersion: "11.0.0",
    environment: (root) => ({
      NPM_CONFIG_PREFIX: path.join(root, "npm-global"),
    }),
  },
  {
    fixtureId: "C003",
    layoutFile: "L17-pnpm-workspace.json",
    cwdRel: "",
    command: "cd packages/api && pnpm add zod",
    managerVersion: "10.0.0",
  },
  {
    fixtureId: "C005",
    layoutFile: "L25-uv-project.json",
    cwdRel: "",
    command: "uv add ruff",
    managerVersion: "0.8.0",
  },
  {
    fixtureId: "C004",
    layoutFile: "L25-uv-project.json",
    cwdRel: "",
    command: "uv tool install ruff",
    managerVersion: "0.8.0",
    environment: (root) => ({
      HOME: path.join(root, "home"),
      UV_TOOL_DIR: path.join(root, "home", ".local", "share", "uv", "tools"),
    }),
  },
  {
    fixtureId: "C006",
    layoutFile: "L37-pnpm-python-integration.json",
    cwdRel: "",
    command: "pnpm install",
    managerVersion: "10.0.0",
  },
];

/** Project root (the directory holding src/, tests/, bin/). */
export function projectRoot(): string {
  return path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../..",
  );
}

function writeTree(
  root: string,
  files: Record<string, string | null>,
): void {
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, ...rel.split("/"));
    if (content === null) {
      mkdirSync(target, { recursive: true });
    } else {
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content, "utf8");
    }
  }
}

function currentPlatform(): Platform {
  if (process.platform === "win32") return "win32";
  if (process.platform === "darwin") return "darwin";
  return "linux";
}

function loadLayoutFixture(layoutFile: string) {
  const fixturePath = path.join(
    projectRoot(),
    "tests",
    "fixtures",
    "layouts",
    layoutFile,
  );
  let raw: string;
  try {
    raw = readFileSync(fixturePath, "utf8");
  } catch (error) {
    const detail =
      error instanceof Error && error.message.length > 0
        ? `: ${error.message}`
        : "";
    throw new CliError(
      1,
      `demo: cannot read layout fixture "${layoutFile}"${detail}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    const detail =
      error instanceof Error && error.message.length > 0
        ? `: ${error.message}`
        : "";
    throw new CliError(
      1,
      `demo: layout fixture "${layoutFile}" is not valid JSON${detail}`,
    );
  }
  const validated = validateLayoutFixture(parsed);
  if (!validated.ok) {
    throw new CliError(
      1,
      `demo: layout fixture "${layoutFile}" failed validation (${validated.errors.join("; ")})`,
    );
  }
  return validated.value;
}

/**
 * Run every demo case and print a text summary. Returns 0 when all
 * cases ran (UNKNOWN verdicts included); throws CliError (exit 1) when
 * a fixture or a produced report is invalid.
 */
export function runDemo(io: CliIo): number {
  const lines: string[] = [];
  lines.push(
    "InstallScope demo — synthetic layouts from tests/fixtures (nothing is installed or executed)",
  );
  let determinate = 0;
  let unknown = 0;

  for (const demoCase of DEMO_CASES) {
    const layout = loadLayoutFixture(demoCase.layoutFile);
    const layoutRoot = mkdtempSync(
      path.join(tmpdir(), "installscope-demo-"),
    );
    try {
      writeTree(layoutRoot, layout.files);
      const cwd =
        demoCase.cwdRel.length > 0
          ? path.join(layoutRoot, ...demoCase.cwdRel.split("/"))
          : layoutRoot;
      const report = buildReport({
        schemaVersion: "installscope.input/v1",
        cwd,
        command: demoCase.command,
        shellDialect: demoCase.shellDialect ?? "posix-simple",
        platform: currentPlatform(),
        ...(demoCase.managerVersion !== undefined
          ? { managerVersion: demoCase.managerVersion }
          : {}),
        environment:
          demoCase.environment !== undefined
            ? demoCase.environment(layoutRoot)
            : {},
      });
      const validated = validateInstallScopeReport(report);
      if (!validated.ok) {
        throw new CliError(
          1,
          `demo: case ${demoCase.fixtureId} produced an invalid report (${validated.errors.join("; ")})`,
        );
      }
      lines.push("");
      lines.push(
        `[${demoCase.fixtureId}] ${layout.layoutId} — ${layout.description}`,
      );
      lines.push(`  $ ${demoCase.command}`);
      lines.push(`  cwd: ${cwd}`);
      if (report.verdict === "DETERMINATE") {
        determinate += 1;
        lines.push(
          `  VERDICT: DETERMINATE — TARGET: ${report.targetKind} ${report.targetPath as string}`,
        );
      } else {
        unknown += 1;
        lines.push(
          `  VERDICT: UNKNOWN — ${report.unknownReasons[0] as string}`,
        );
      }
    } finally {
      rmSync(layoutRoot, { recursive: true, force: true });
    }
  }

  lines.push("");
  lines.push(
    `demo: ${DEMO_CASES.length}/${DEMO_CASES.length} cases ran (${determinate} DETERMINATE, ${unknown} UNKNOWN). ` +
      "UNKNOWN is an expected result for the unsupported cases, not an error.",
  );
  io.stdout(`${lines.join("\n")}\n`);
  return 0;
}
