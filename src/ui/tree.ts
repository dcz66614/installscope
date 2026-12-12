// P044-T010: directory-tree derivation from a report
// (PROJECT_BOOK.md §8.1).
//
// The tree shows repo root, workspace root, current package / project,
// install tree, virtual environment, global dirs and user tool dirs —
// but ONLY nodes that appear in the report. A node is "touched" when
// the analyzed command involves it:
//
//   touched = the node is the install target, OR it appears in
//   fileEffects, OR it is a resolution anchor (workspace root,
//   package/project root, cwd).
//
// Every other node is shown as "not involved". On an UNKNOWN report
// the install-target entry carries no path, so the tree shows an
// explicit unresolved node and never a fake determinate path.

import type { InstallScopeReportV1 } from "../domain/types.js";

export interface TreeNode {
  id: string;
  label: string;
  kind: string;
  path?: string;
  touched: boolean;
  status: "DETERMINATE" | "UNKNOWN";
}

const KIND_LABELS: Record<string, string> = {
  "workspace-root": "Workspace root",
  "package-root": "Current package",
  "project-root": "Project root",
  manifest: "Manifest",
  lockfile: "Lockfile",
  "install-tree": "Install tree",
  "install-target": "Install target",
  target: "Install target",
  "global-prefix": "Global prefix",
  "global-package-dir": "Global package directory",
  "global-bin-dir": "Global bin directory",
  "bin-dir": "Bin directory",
  "project-environment": "Project environment",
  "pip-environment": "Pip environment",
  "pip-target": "Pip target",
  "tool-dir": "Tool directory",
  "tool-bin-dir": "Tool bin directory",
  "tool-environment": "Tool environment",
  "system-python": "System Python",
  cwd: "Current directory",
  evidence: "Evidence",
};

function labelFor(kind: string): string {
  return KIND_LABELS[kind] ?? kind;
}

export function deriveTreeNodes(
  report: InstallScopeReportV1,
): TreeNode[] {
  const effectPaths = new Set(report.fileEffects.map((e) => e.path));
  const anchorPaths = new Set<string>();
  if (report.workspaceRoot !== undefined) anchorPaths.add(report.workspaceRoot);
  if (report.packageRoot !== undefined) anchorPaths.add(report.packageRoot);
  anchorPaths.add(report.cwd);

  const nodes: TreeNode[] = [];
  const seen = new Set<string>();

  const push = (
    id: string,
    kind: string,
    path: string | undefined,
    status: "DETERMINATE" | "UNKNOWN",
  ): void => {
    const key = `${kind}::${path ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    const touched =
      (path !== undefined && path === report.targetPath) ||
      (path !== undefined && effectPaths.has(path)) ||
      (path !== undefined && anchorPaths.has(path));
    nodes.push({ id, label: labelFor(kind), kind, path, touched, status });
  };

  // Resolution anchors first (cwd, workspace root, package/project root),
  // then the report's own path entries in report order.
  push("node-cwd", "cwd", report.cwd, "DETERMINATE");
  if (report.workspaceRoot !== undefined) {
    push("node-workspace-root", "workspace-root", report.workspaceRoot, "DETERMINATE");
  }
  if (report.packageRoot !== undefined) {
    // packageRoot is a package when the report also has a workspace
    // root, otherwise it is the project root of a standalone project.
    const kind = report.workspaceRoot !== undefined ? "package-root" : "project-root";
    push("node-package-root", kind, report.packageRoot, "DETERMINATE");
  }
  for (const entry of report.paths) {
    if (entry.kind === "install-target" || entry.kind === "target") {
      // The target node is rendered by the landing diagram; in the
      // tree an UNKNOWN target is an explicit unresolved node with
      // no path, never a guessed directory.
      if (entry.status === "UNKNOWN" || entry.path === undefined) {
        push("node-target-unresolved", entry.kind, undefined, "UNKNOWN");
      } else {
        push("node-target", entry.kind, entry.path, "DETERMINATE");
      }
      continue;
    }
    push(
      `node-${entry.kind}-${nodes.length}`,
      entry.kind,
      entry.path,
      entry.status,
    );
  }

  return nodes;
}
