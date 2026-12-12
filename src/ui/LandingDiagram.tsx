// P044-T010: central landing-path diagram (PROJECT_BOOK.md §8.1, §8.3).
//
// Main line: command -> manager action -> project / workspace ->
// target environment / directory. The target node shows the target
// kind and the absolute path — ONLY when the verdict is DETERMINATE.
//
// UNKNOWN rule (hard): the target is an explicit unresolved node and
// the edge into it is drawn as blocked ("cannot resolve"), never as
// a determinate arrow into a path. There is no element with
// data-testid="landing-target-path" on an UNKNOWN render, and no
// determinate edge class leads into the target node.

import type { ReactElement, ReactNode } from "react";
import type { InstallScopeReportV1 } from "../domain/types.js";

const TARGET_KIND_LABELS: Record<string, string> = {
  PROJECT_LOCAL: "Project-local install",
  WORKSPACE: "Workspace install",
  NPM_GLOBAL: "npm global install",
  PNPM_GLOBAL: "pnpm global install",
  PYTHON_PROJECT_ENV: "Python project environment",
  PYTHON_PIP_ENV: "Python pip environment",
  UV_TOOL_ENV: "uv tool environment",
  SYSTEM_PYTHON: "System Python",
  // R03 amendment (T012 review P2-1): `uv lock` targets the lockfile.
  LOCKFILE: "Lockfile",
  // R04 amendment (P044-FIX-R1, GPT final review R1, P2-R1-01):
  // `uv add --no-sync` targets the project metadata; `uv pip
  // install --target` targets a plain directory, not a venv.
  PROJECT_METADATA: "Project metadata (manifest + lockfile)",
  PIP_TARGET_DIR: "pip target directory",
  UNKNOWN: "Unknown target",
};

export function targetKindLabel(kind: string): string {
  return TARGET_KIND_LABELS[kind] ?? kind;
}

function Step(props: {
  title: string;
  children: ReactNode;
  testId?: string;
  tone: "plain" | "resolved" | "unresolved";
}): ReactElement {
  return (
    <li className={`diagram-step diagram-step--${props.tone}`} data-testid={props.testId}>
      <span className="diagram-step-title">{props.title}</span>
      {props.children}
    </li>
  );
}

function Edge(props: { blocked: boolean }): ReactElement {
  return (
    <li
      aria-hidden="true"
      className={props.blocked ? "diagram-edge diagram-edge--blocked" : "diagram-edge diagram-edge--determinate"}
    >
      {props.blocked ? "✕ cannot resolve" : "→"}
    </li>
  );
}

export function LandingDiagram(props: {
  report: InstallScopeReportV1;
  commandText: string;
}): ReactElement {
  const { report, commandText } = props;
  const determinate = report.verdict === "DETERMINATE";
  const scopeNode =
    report.workspaceRoot ?? report.packageRoot ?? report.cwd;

  return (
    <section aria-labelledby="landing-heading" className="panel landing">
      <h2 id="landing-heading">Landing path</h2>
      <ol className="diagram" aria-label="Install landing path">
        <Step title="Command" tone="plain">
          <code>{commandText}</code>
        </Step>
        <Edge blocked={false} />
        <Step title="Manager action" tone="plain">
          <span>
            {report.manager} — {report.action}
          </span>
        </Step>
        <Edge blocked={false} />
        <Step title="Project / workspace" tone="plain">
          <span>{scopeNode}</span>
        </Step>
        <Edge blocked={!determinate} />
        {determinate ? (
          <Step title="Target" tone="resolved" testId="landing-target">
            <span className="status-label status-label--determinate">
              ✓ {targetKindLabel(report.targetKind)}
            </span>
            <span data-testid="landing-target-path">{report.targetPath}</span>
          </Step>
        ) : (
          <Step title="Target" tone="unresolved" testId="landing-target-unresolved">
            <span className="status-label status-label--unknown">
              ? Unresolved target — UNKNOWN
            </span>
            <span>
              No determinate install path. See the unknown causes below for
              what is missing.
            </span>
          </Step>
        )}
      </ol>
      <p className="diagram-note">
        Scope explainer, not a safety guarantee: this shows where the
        command would land, not whether the package is safe to install.
      </p>
    </section>
  );
}
