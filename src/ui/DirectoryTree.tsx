// P044-T010: directory tree (PROJECT_BOOK.md §8.1).
//
// Shows only nodes present in the report (repo/workspace root, current
// package, install tree, .venv, global dirs, user tool dirs). Only the
// nodes the command touches carry the "in scope" badge; the rest are
// labelled "not involved". Clicking a node shows which derivation rules
// cite it as evidence — a node no rule cites says so explicitly.

import { useState, type ReactElement } from "react";
import type { InstallScopeReportV1 } from "../domain/types.js";
import { deriveTreeNodes, type TreeNode } from "./tree.js";

export function DirectoryTree(props: {
  report: InstallScopeReportV1;
}): ReactElement {
  const { report } = props;
  const nodes = deriveTreeNodes(report);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected: TreeNode | undefined = nodes.find((n) => n.id === selectedId);

  const citingRules = (node: TreeNode): string[] => {
    if (node.path === undefined) return [];
    return report.reasons
      .filter((r) => r.evidencePaths.includes(node.path as string))
      .map((r) => r.ruleId);
  };

  return (
    <section aria-labelledby="tree-heading" className="panel tree">
      <h2 id="tree-heading">Directory tree</h2>
      <p className="panel-hint">
        Only nodes from this report are shown. “In scope” marks the nodes
        this command touches.
      </p>
      <ul className="tree-list">
        {nodes.map((node) => (
          <li key={node.id} className="tree-item">
            <button
              type="button"
              className={
                node.touched
                  ? "tree-node tree-node--touched"
                  : "tree-node tree-node--plain"
              }
              aria-pressed={selectedId === node.id}
              onClick={() =>
                setSelectedId(selectedId === node.id ? null : node.id)
              }
            >
              <span className="tree-node-label">{node.label}</span>
              {node.path !== undefined ? (
                <span className="tree-node-path">{node.path}</span>
              ) : (
                <span className="tree-node-path tree-node-path--unresolved">
                  unresolved — no path determined
                </span>
              )}
              <span
                className={
                  node.touched
                    ? "status-label status-label--touched"
                    : "status-label status-label--plain"
                }
              >
                {node.touched ? "● in scope" : "○ not involved"}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {selected !== undefined && (
        <div className="tree-detail" role="status">
          <h3>Node detail — {selected.label}</h3>
          <p>
            Path:{" "}
            {selected.path !== undefined
              ? selected.path
              : "unresolved (no path determined)"}
          </p>
          <p>
            Derived from:{" "}
            {citingRules(selected).length > 0
              ? citingRules(selected).join(", ")
              : "no rule cites this path as evidence directly; it is a resolution anchor or a known path from the report"}
          </p>
        </div>
      )}
    </section>
  );
}
